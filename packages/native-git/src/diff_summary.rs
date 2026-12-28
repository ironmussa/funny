use std::collections::{HashMap, HashSet};
use std::path::Path;

use gix::bstr::{BString, ByteSlice};
use gix::worktree::stack::state::attributes::Source as AttrSource;

use crate::blob_diff::count_diff_lines;
use crate::commit_info::count_lines;
use crate::head_index::diff_head_index;
use crate::repo_cache::with_repo;

/// Skip line-counting for untracked files larger than this. Mirrors
/// `MAX_UNTRACKED_NUMSTAT_BYTES` on the TS side.
const MAX_UNTRACKED_FILE_SIZE: u64 = 512 * 1024;

/// True if the nested git repo at `nested_path` has any uncommitted changes.
/// Used to surface dirtiness for gitlinks that aren't registered in `.gitmodules`
/// (gix's own submodule status only inspects entries listed there, so stranded
/// gitlinks are otherwise invisible to `getDiffSummary`).
fn is_nested_repo_dirty(nested_path: &Path) -> bool {
  std::process::Command::new("git")
    .args(["status", "--porcelain"])
    .current_dir(nested_path)
    .output()
    .ok()
    .map(|o| o.status.success() && !o.stdout.is_empty())
    .unwrap_or(false)
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct FileDiffSummaryItem {
  pub path: String,
  pub status: String,
  pub staged: bool,
  pub additions: u32,
  pub deletions: u32,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct DiffSummaryResult {
  pub files: Vec<FileDiffSummaryItem>,
  pub total: u32,
  pub truncated: bool,
  /// Lines against HEAD of every changed file, like `git diff HEAD --numstat`
  /// plus the untracked files. Not the sum of `files`: a file with staged and
  /// unstaged changes is listed once, with its staged lines alone.
  pub lines_added: u32,
  pub lines_deleted: u32,
}

/// Check if a path matches any of the exclude patterns (simple suffix/contains matching).
fn matches_any_pattern(path: &str, patterns: &[String]) -> bool {
  for pat in patterns {
    if path.contains(pat.as_str()) {
      return true;
    }
  }
  false
}

/// Read a blob's bytes by ObjectId, returning empty on error.
fn read_blob(repo: &gix::Repository, oid: gix::ObjectId) -> Vec<u8> {
  repo
    .find_object(oid)
    .ok()
    .map(|obj| obj.detach().data)
    .unwrap_or_default()
}

/// Read an untracked file; `None` when it is missing or larger than
/// `MAX_UNTRACKED_FILE_SIZE`.
fn read_untracked_file(worktree_path: &Path, rel_path: &str) -> Option<Vec<u8>> {
  let disk_path = worktree_path.join(rel_path);
  let meta = std::fs::metadata(&disk_path).ok()?;
  if meta.len() > MAX_UNTRACKED_FILE_SIZE {
    return None;
  }
  std::fs::read(&disk_path).ok()
}

/// Which files `.gitattributes` says have no lines to count, as git does.
struct BinaryAttributes<'repo> {
  repo: &'repo gix::Repository,
  matcher: Option<(gix::worktree::Stack, gix::attrs::search::Outcome)>,
}

impl<'repo> BinaryAttributes<'repo> {
  fn new(repo: &'repo gix::Repository, index: &gix::index::State) -> Self {
    let matcher = repo
      .attributes_only(index, AttrSource::WorktreeThenIdMapping)
      .ok()
      .map(|attributes| {
        let outcome = attributes.selected_attribute_matches(["binary", "diff"]);
        (attributes.detach(), outcome)
      });
    Self { repo, matcher }
  }

  fn is_binary(&mut self, rel_path: &str) -> bool {
    self
      .matcher
      .as_mut()
      .is_some_and(|(stack, outcome)| is_binary_by_attr(stack, outcome, rel_path, &self.repo.objects))
  }
}

/// Check `.gitattributes` to determine if a file should be treated as binary.
/// Returns true if `binary` is Set or `diff` is Unset (i.e. `-diff`).
fn is_binary_by_attr(
  attr_stack: &mut gix::worktree::Stack,
  outcome: &mut gix::attrs::search::Outcome,
  rel_path: &str,
  objects: &dyn gix::objs::Find,
) -> bool {
  let platform = match attr_stack.at_entry(rel_path.as_bytes().as_bstr(), None, objects) {
    Ok(p) => p,
    Err(_) => return false,
  };

  if !platform.matching_attributes(outcome) {
    return false;
  }

  for m in outcome.iter() {
    match m.assignment.name.as_str() {
      "binary" => {
        if matches!(m.assignment.state, gix::attrs::StateRef::Set) {
          return true;
        }
      }
      "diff" => {
        if matches!(m.assignment.state, gix::attrs::StateRef::Unset) {
          return true;
        }
      }
      _ => {}
    }
  }

  false
}

#[napi]
pub async fn get_diff_summary(
  cwd: String,
  exclude_patterns: Option<Vec<String>>,
  max_files: Option<u32>,
) -> napi::Result<DiffSummaryResult> {
  with_repo(&cwd, |repo| {
    let exclude = exclude_patterns.unwrap_or_default();
    let max = max_files.unwrap_or(0) as usize;
    let cwd_path = Path::new(&cwd);

    let index = repo
      .open_index()
      .map_err(|e| napi::Error::from_reason(format!("Failed to open index: {e}")))?;
    // The staged content of a tracked file, empty when it has none.
    let read_index_blob = |path: &str| {
      index
        .entry_by_path(path.into())
        .map(|entry| read_blob(repo, entry.id))
        .unwrap_or_default()
    };

    let mut attributes = BinaryAttributes::new(repo, &index);

    let status_platform = repo
      .status(gix::progress::Discard)
      .map_err(|e| napi::Error::from_reason(format!("Failed to create status: {e}")))?
      .untracked_files(gix::status::UntrackedFiles::Files)
      // Force submodule dirtiness checks regardless of `diff.ignoreSubmodules`
      // or the submodule's own `ignore` setting. Without this, registered
      // submodules with default config can be reported as clean even when
      // their working tree has uncommitted changes.
      .index_worktree_submodules(gix::status::Submodule::Given {
        ignore: gix::submodule::config::Ignore::None,
        check_dirty: true,
      });

    // into_index_worktree_iter takes pathspec patterns (empty = all files)
    let empty_patterns: Vec<BString> = Vec::new();
    let status_iter = status_platform
      .into_index_worktree_iter(empty_patterns)
      .map_err(|e| napi::Error::from_reason(format!("Failed to iterate status: {e}")))?;

    // Unstaged entries, with a flag for untracked files so they can be
    // ordered after tracked changes like the CLI (`diff`, then `ls-files`).
    let mut unstaged: Vec<(bool, FileDiffSummaryItem)> = Vec::new();
    let mut worktree_changed_paths = HashSet::new();

    for entry in status_iter {
      let entry = entry
        .map_err(|e| napi::Error::from_reason(format!("Status iteration error: {e}")))?;

      // Returns (path, status, is_untracked). For Modification entries the
      // line counts come from index-blob vs worktree-file diffing. For
      // DirectoryContents (untracked) and Rewrite, we count newlines in the
      // worktree file as additions.
      let (path, status, is_untracked) = match &entry {
        gix::status::index_worktree::Item::Modification { rela_path, status, .. } => {
          let p = rela_path.to_string();
          use gix_status::index_as_worktree::EntryStatus;
          use gix_status::index_as_worktree::Change;
          let s = match status {
            EntryStatus::Conflict { .. } => "conflicted",
            EntryStatus::Change(change) => match change {
              Change::Removed => "deleted",
              Change::Type { .. } => "modified",
              Change::Modification { .. } => "modified",
              Change::SubmoduleModification(_) => "modified",
            },
            EntryStatus::NeedsUpdate(_) => "modified",
            EntryStatus::IntentToAdd => "added",
          };
          (p, s.to_string(), false)
        }
        gix::status::index_worktree::Item::DirectoryContents { entry: dir_entry, .. } => {
          let p = dir_entry.rela_path.to_string();
          (p, "added".to_string(), true)
        }
        gix::status::index_worktree::Item::Rewrite { dirwalk_entry, .. } => {
          let p = dirwalk_entry.rela_path.to_string();
          (p, "renamed".to_string(), true)
        }
      };

      if !exclude.is_empty() && matches_any_pattern(&path, &exclude) {
        continue;
      }

      // Compute additions/deletions. Skip submodule path entries (gitlinks
      // appear as Modification but have no meaningful line diff).
      let (additions, deletions) = if cwd_path.join(&path).join(".git").exists()
        || attributes.is_binary(&path)
      {
        (0, 0)
      } else if status == "deleted" {
        // Deleted in worktree: lines = old blob's line count.
        let old = read_index_blob(&path);
        (0, count_lines(&old))
      } else if status == "renamed" {
        // Renames: rename detection isn't enabled by default in
        // `into_index_worktree_iter`, but if it ever is, the worktree path
        // here points to the *new* file. Diffing it against an empty blob
        // would overcount (whole file = additions). Mirror CLI numstat
        // behavior for pure renames and report 0/0 conservatively.
        (0, 0)
      } else if is_untracked {
        // Untracked file: count its newlines as additions (size-capped).
        match read_untracked_file(cwd_path, &path) {
          Some(data) => (count_lines(&data), 0),
          None => (0, 0),
        }
      } else if status == "conflicted" {
        // Conflicted files have no meaningful line counts here.
        (0, 0)
      } else {
        // Modified tracked file: index blob vs worktree file.
        let old = read_index_blob(&path);
        match std::fs::read(cwd_path.join(&path)) {
          Ok(new) => count_diff_lines(&old, &new),
          Err(_) => (0, 0),
        }
      };

      worktree_changed_paths.insert(path.clone());
      unstaged.push((
        is_untracked,
        FileDiffSummaryItem {
          path,
          status,
          staged: false,
          additions,
          deletions,
        },
      ));
    }

    // ── Phase 2: HEAD-vs-index changes (staged) ──
    // Detects files staged in the index that differ from HEAD (or all index
    // entries when HEAD doesn't exist, e.g. repos with no commits yet).
    // Files with both staged and unstaged changes are reported once, as
    // staged, matching the CLI (`diff --staged` wins over `diff`).
    let head_tree = repo.head_commit().ok().and_then(|c| c.tree().ok());
    let mut staged: Vec<FileDiffSummaryItem> = Vec::new();
    // HEAD's blob of every staged file that has lines, for the ones that also
    // have unstaged changes.
    let mut staged_from: HashMap<String, Option<gix::ObjectId>> = HashMap::new();

    let staged_diff = diff_head_index(repo, head_tree.as_ref(), &index)?;

    for changed in &staged_diff.entries {
      let entry = &index.entries()[changed.index];
      // `git add -N` entries are not staged content; Phase 1 reports them.
      if entry.flags.contains(gix::index::entry::Flags::INTENT_TO_ADD) {
        continue;
      }
      let path_str = entry.path(&index).to_str_lossy().to_string();
      if !exclude.is_empty() && matches_any_pattern(&path_str, &exclude) {
        continue;
      }
      let status = if changed.head_id.is_some() { "modified" } else { "added" };

      // Compute additions/deletions for staged-only changes.
      let (additions, deletions) = if entry.mode.is_submodule() || attributes.is_binary(&path_str) {
        (0, 0)
      } else {
        let new = read_blob(repo, entry.id);
        match changed.head_id {
          Some(oid) => {
            let old = read_blob(repo, oid);
            count_diff_lines(&old, &new)
          }
          None => (count_lines(&new), 0),
        }
      };

      if !entry.mode.is_submodule() {
        staged_from.insert(path_str.clone(), changed.head_id);
      }
      staged.push(FileDiffSummaryItem {
        path: path_str,
        status: status.to_string(),
        staged: true,
        additions,
        deletions,
      });
    }

    // Staged deletions: in HEAD but no longer in the index. They have no index
    // entry, so neither the worktree status nor the loop above can see them.
    for deleted in staged_diff.deletions {
      let path_str = deleted.path.to_str_lossy().to_string();
      if !exclude.is_empty() && matches_any_pattern(&path_str, &exclude) {
        continue;
      }
      if !deleted.is_submodule {
        staged_from.insert(path_str.clone(), Some(deleted.id));
      }
      let deletions = if deleted.is_submodule || attributes.is_binary(&path_str) {
        0
      } else {
        count_lines(&read_blob(repo, deleted.id))
      };
      staged.push(FileDiffSummaryItem {
        path: path_str,
        status: "deleted".to_string(),
        staged: true,
        additions: 0,
        deletions,
      });
    }

    // Same order as the CLI so `max_files` truncates the same entries:
    // staged (by path), then tracked unstaged, then untracked (each by path).
    staged.sort_by(|a, b| a.path.cmp(&b.path));
    unstaged.sort_by(|(ua, a), (ub, b)| ua.cmp(ub).then_with(|| a.path.cmp(&b.path)));
    let staged_paths: HashSet<String> = staged.iter().map(|f| f.path.clone()).collect();
    let (staged_too, only_unstaged): (Vec<_>, Vec<_>) = unstaged
      .into_iter()
      .partition(|(_, f)| staged_paths.contains(&f.path));

    let sum = |files: &mut dyn Iterator<Item = &FileDiffSummaryItem>| {
      files.fold((0u32, 0u32), |(added, deleted), f| (added + f.additions, deleted + f.deletions))
    };
    // A file removed from the index and still on disk is a deletion and an
    // untracked file, each with its own lines; any other is one change from HEAD.
    let partly_staged: HashSet<&str> = staged_too
      .iter()
      .filter(|(is_untracked, _)| !is_untracked)
      .map(|(_, f)| f.path.as_str())
      .collect();
    let (mut lines_added, mut lines_deleted) = sum(
      &mut staged
        .iter()
        .filter(|f| !partly_staged.contains(f.path.as_str()))
        .chain(only_unstaged.iter().map(|(_, f)| f))
        .chain(staged_too.iter().filter(|(is_untracked, _)| *is_untracked).map(|(_, f)| f)),
    );
    for (_, file) in staged_too.iter().filter(|(is_untracked, _)| !is_untracked) {
      let Some(head_id) = staged_from.get(&file.path) else {
        continue;
      };
      if attributes.is_binary(&file.path) {
        continue;
      }
      let old = head_id.map(|id| read_blob(repo, id)).unwrap_or_default();
      let new = std::fs::read(cwd_path.join(&file.path)).unwrap_or_default();
      let (added, deleted) = count_diff_lines(&old, &new);
      lines_added += added;
      lines_deleted += deleted;
    }

    let mut all_files = staged;
    all_files.extend(only_unstaged.into_iter().map(|(_, f)| f));

    // ── Phase 3: stranded gitlinks ──
    // gix's submodule status only inspects entries listed in `.gitmodules`,
    // so a gitlink (mode 160000) without a `.gitmodules` registration is
    // invisible to Phase 1, even if its nested working tree is dirty.
    // Detect those by scanning the index for COMMIT-mode entries that haven't
    // been reported yet, and shelling out to `git status` in the nested repo
    // to decide whether to surface them as modified.
    let already_reported: HashSet<String> = all_files.iter().map(|f| f.path.clone()).collect();
    for entry in index.entries().iter() {
      if !entry.mode.is_submodule() {
        continue;
      }
      let path_str = entry.path(&index).to_str_lossy().to_string();
      if worktree_changed_paths.contains(&path_str) || already_reported.contains(&path_str) {
        continue;
      }
      let nested = cwd_path.join(&path_str);
      if !nested.join(".git").exists() {
        continue;
      }
      if !is_nested_repo_dirty(&nested) {
        continue;
      }
      if !exclude.is_empty() && matches_any_pattern(&path_str, &exclude) {
        continue;
      }
      all_files.push(FileDiffSummaryItem {
        path: path_str,
        status: "modified".to_string(),
        staged: false,
        additions: 0,
        deletions: 0,
      });
    }

    let total = all_files.len() as u32;
    let truncated = max > 0 && all_files.len() > max;
    if truncated {
      all_files.truncate(max);
    }

    Ok(DiffSummaryResult {
      files: all_files,
      total,
      truncated,
      lines_added,
      lines_deleted,
    })
  })
}
