use std::collections::HashSet;
use std::path::{Path, PathBuf};

use gix::bstr::{BString, ByteSlice};
use gix::worktree::stack::state::attributes::Source as AttrSource;

use crate::blob_diff::count_diff_lines;
use crate::log::{collect_remote_tips, count_commits_excluding};
use crate::repo_cache::with_repo;
use crate::worktree_list::list_worktrees_in_repo;

const MAX_UNTRACKED_TO_COUNT: usize = 200;
const MAX_UNTRACKED_FILE_SIZE: u64 = 512 * 1024; // 512 KB

#[napi(object)]
#[derive(Debug, Clone)]
pub struct GitStatusSummary {
  pub dirty_file_count: u32,
  pub unpushed_commit_count: u32,
  pub unpulled_commit_count: u32,
  pub has_remote_branch: bool,
  pub is_merged_into_base: bool,
  pub lines_added: u32,
  pub lines_deleted: u32,
}

/// Count newlines in a file, skipping binary files (null bytes in first 8KB).
fn count_file_lines(path: &Path) -> u32 {
  let data = match std::fs::read(path) {
    Ok(d) => d,
    Err(_) => return 0,
  };
  if data.is_empty() {
    return 0;
  }
  let check_len = data.len().min(8192);
  for &b in &data[..check_len] {
    if b == 0 {
      return 0; // binary file
    }
  }
  let mut n: u32 = 0;
  for &b in &data {
    if b == 0x0a {
      n += 1;
    }
  }
  if !data.is_empty() && data[data.len() - 1] != 0x0a {
    n += 1;
  }
  n
}

/// Count added/deleted lines for a single tracked, modified file by comparing
/// the old blob (from HEAD's tree) against the worktree file on disk.
fn count_lines_for_entry(
  _repo: &gix::Repository,
  worktree_path: &Path,
  rel_path_str: &str,
  head_tree: &gix::Tree<'_>,
) -> (u32, u32) {
  let disk_path = worktree_path.join(rel_path_str);

  // Read old blob from HEAD tree
  let old_data: Option<Vec<u8>> = (|| {
    let entry = head_tree.lookup_entry_by_path(rel_path_str).ok()??;
    let object = entry.object().ok()?;
    Some(object.detach().data)
  })();

  // Read new file from disk
  let new_data = std::fs::read(&disk_path).ok();

  let old_bytes = old_data.as_deref().unwrap_or(b"");
  let new_bytes = new_data.as_deref().unwrap_or(b"");

  // Quick binary check (null bytes in first 8KB)
  let is_binary = |data: &[u8]| -> bool {
    let check_len = data.len().min(8192);
    data[..check_len].contains(&0)
  };

  if is_binary(old_bytes) || is_binary(new_bytes) {
    return (0, 0);
  }

  count_diff_lines(old_bytes, new_bytes)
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

/// True if the nested git repo at `nested_path` reports any uncommitted changes.
/// Used to surface dirtiness for stranded gitlinks (entries with mode 160000
/// that aren't registered in `.gitmodules`), which gix's submodule status
/// machinery skips entirely.
fn is_nested_repo_dirty_status(nested_path: &Path) -> bool {
  std::process::Command::new("git")
    .args(["status", "--porcelain"])
    .current_dir(nested_path)
    .output()
    .ok()
    .map(|o| o.status.success() && !o.stdout.is_empty())
    .unwrap_or(false)
}

/// Phase 1: scan a single worktree for uncommitted dirty files and line counts
/// (staged + unstaged changes against HEAD, plus untracked files and dirty
/// stranded gitlinks). Used by both `get_status_summary` and
/// `get_branch_uncommitted_stats`.
fn scan_worktree_uncommitted(
  repo: &gix::Repository,
  worktree_path: &Path,
) -> napi::Result<(u32, u32, u32)> {
  let head_tree = repo.head_commit().ok().and_then(|c| c.tree().ok());

  let (mut attr_stack, mut attr_outcome) = match repo.open_index() {
    Ok(index) => match repo.attributes_only(&index, AttrSource::WorktreeThenIdMapping) {
      Ok(attr_handle) => {
        let outcome = attr_handle.selected_attribute_matches(["binary", "diff"]);
        let stack = attr_handle.detach();
        (Some(stack), Some(outcome))
      }
      Err(_) => (None, None),
    },
    Err(_) => (None, None),
  };

  let status_platform = repo
    .status(gix::progress::Discard)
    .map_err(|e| napi::Error::from_reason(format!("Failed to create status: {e}")))?
    .untracked_files(gix::status::UntrackedFiles::Files)
    // Force submodule dirtiness checks — see diff_summary.rs for rationale.
    .index_worktree_submodules(gix::status::Submodule::Given {
      ignore: gix::submodule::config::Ignore::None,
      check_dirty: true,
    });

  let empty_patterns: Vec<BString> = Vec::new();
  let status_iter = status_platform
    .into_index_worktree_iter(empty_patterns)
    .map_err(|e| napi::Error::from_reason(format!("Failed to iterate status: {e}")))?;

  let mut dirty_file_count: u32 = 0;
  let mut untracked_paths: Vec<PathBuf> = Vec::new();
  let mut untracked_rel_paths: Vec<String> = Vec::new();
  let mut modified_rel_paths: Vec<String> = Vec::new();
  let mut lines_added: u32 = 0;
  let mut lines_deleted: u32 = 0;
  let mut worktree_changed_paths = HashSet::new();

  for entry in status_iter {
    let entry = entry
      .map_err(|e| napi::Error::from_reason(format!("Status iteration error: {e}")))?;

    dirty_file_count += 1;

    match &entry {
      gix::status::index_worktree::Item::Modification { rela_path, .. } => {
        let rel_str = rela_path.to_string();
        worktree_changed_paths.insert(rel_str.clone());
        modified_rel_paths.push(rel_str);
      }
      gix::status::index_worktree::Item::DirectoryContents { entry: dir_entry, .. } => {
        let rel_str = dir_entry.rela_path.to_string();
        worktree_changed_paths.insert(rel_str.clone());
        untracked_paths.push(worktree_path.join(&rel_str));
        untracked_rel_paths.push(rel_str);
      }
      gix::status::index_worktree::Item::Rewrite { dirwalk_entry, .. } => {
        worktree_changed_paths.insert(dirwalk_entry.rela_path.to_string());
      }
    }
  }

  let index = repo
    .open_index()
    .map_err(|e| napi::Error::from_reason(format!("Failed to open index: {e}")))?;

  let mut staged_new_paths: Vec<PathBuf> = Vec::new();
  let mut staged_new_rel_paths: Vec<String> = Vec::new();
  let mut staged_modified_rel_paths: Vec<String> = Vec::new();

  for idx_entry in index.entries().iter() {
    let path_str = idx_entry.path(&index).to_str_lossy().to_string();
    if worktree_changed_paths.contains(&path_str) {
      continue;
    }

    match &head_tree {
      Some(tree) => match tree.lookup_entry_by_path(&path_str) {
        Ok(Some(tree_entry)) => {
          if tree_entry.object_id() != idx_entry.id {
            dirty_file_count += 1;
            staged_modified_rel_paths.push(path_str);
          }
        }
        _ => {
          dirty_file_count += 1;
          staged_new_paths.push(worktree_path.join(&path_str));
          staged_new_rel_paths.push(path_str);
        }
      },
      None => {
        dirty_file_count += 1;
        staged_new_paths.push(worktree_path.join(&path_str));
        staged_new_rel_paths.push(path_str);
      }
    };
  }

  if let Some(ref tree) = head_tree {
    for rel_path_str in modified_rel_paths.iter().chain(staged_modified_rel_paths.iter()) {
      if let (Some(ref mut stack), Some(ref mut outcome)) = (&mut attr_stack, &mut attr_outcome) {
        if is_binary_by_attr(stack, outcome, rel_path_str, &repo.objects) {
          continue;
        }
      }
      let (added, deleted) = count_lines_for_entry(repo, worktree_path, rel_path_str, tree);
      lines_added += added;
      lines_deleted += deleted;
    }
  }

  let all_new_paths = untracked_paths.iter().chain(staged_new_paths.iter());
  let all_new_rel_paths = untracked_rel_paths.iter().chain(staged_new_rel_paths.iter());
  for (i, (path, rel_path)) in all_new_paths.zip(all_new_rel_paths).enumerate() {
    if i >= MAX_UNTRACKED_TO_COUNT {
      break;
    }
    if let (Some(ref mut stack), Some(ref mut outcome)) = (&mut attr_stack, &mut attr_outcome) {
      if is_binary_by_attr(stack, outcome, rel_path, &repo.objects) {
        continue;
      }
    }
    if let Ok(meta) = std::fs::metadata(path) {
      if meta.len() == 0 || meta.len() > MAX_UNTRACKED_FILE_SIZE {
        continue;
      }
    } else {
      continue;
    }
    lines_added += count_file_lines(path);
  }

  // Phase 1c: stranded gitlinks (gitlinks without `.gitmodules`)
  for idx_entry in index.entries().iter() {
    if !idx_entry.mode.is_submodule() {
      continue;
    }
    let path_str = idx_entry.path(&index).to_str_lossy().to_string();
    if worktree_changed_paths.contains(&path_str) {
      continue;
    }
    let nested = worktree_path.join(&path_str);
    if !nested.join(".git").exists() {
      continue;
    }
    if !is_nested_repo_dirty_status(&nested) {
      continue;
    }
    worktree_changed_paths.insert(path_str);
    dirty_file_count += 1;
  }

  Ok((dirty_file_count, lines_added, lines_deleted))
}

/// Intermediate result from the main status scan (Phase 1 + 2a).
struct StatusPhaseResult {
  dirty_file_count: u32,
  unpushed_commit_count: u32,
  unpulled_commit_count: u32,
  has_remote_branch: bool,
  lines_added: u32,
  lines_deleted: u32,
  branch_name: Option<String>,
}

#[napi]
pub async fn get_status_summary(
  worktree_cwd: String,
  base_branch: Option<String>,
  project_cwd: Option<String>,
) -> napi::Result<GitStatusSummary> {
  // Phase 1 + 2a: status scan, line counting, branch analysis — all from worktree repo
  let phase1 = with_repo(&worktree_cwd, |repo| {
    let worktree_path = PathBuf::from(&worktree_cwd);

    // Get HEAD reference
    let head_ref = repo.head_ref()
      .map_err(|e| napi::Error::from_reason(format!("Failed to get HEAD ref: {e}")))?;

    let branch_name = head_ref.as_ref().map(|r| {
      r.name().shorten().to_string()
    });

    // ── Phase 1: Status (dirty files, untracked, line counting) ──
    let (dirty_file_count, lines_added, lines_deleted) =
      scan_worktree_uncommitted(repo, &worktree_path)?;

    // ── Phase 2a: Branch analysis ──

    let branch = match &branch_name {
      Some(b) => b.clone(),
      None => {
        return Ok(StatusPhaseResult {
          dirty_file_count,
          unpushed_commit_count: 0,
          unpulled_commit_count: 0,
          has_remote_branch: false,
          lines_added,
          lines_deleted,
          branch_name: None,
        });
      }
    };

    // Check for upstream/remote branch
    let upstream_ref_name = format!("refs/remotes/origin/{}", branch);
    let upstream_oid = repo
      .find_reference(&upstream_ref_name)
      .ok()
      .and_then(|r| r.into_fully_peeled_id().ok())
      .map(|id| id.detach());
    let has_remote_branch = upstream_oid.is_some();

    let head_oid = repo.head_commit().ok().map(|c| c.id().detach());
    let (unpushed_commit_count, unpulled_commit_count) = match head_oid {
      Some(head_id) => match upstream_oid {
        Some(remote_id) => {
          // Match the History tab: commits not on any remote ref.
          let remote_tips = collect_remote_tips(repo);
          let ahead = count_commits_excluding(repo, [head_id], remote_tips);
          let behind = count_commits_excluding(repo, [remote_id], [head_id]);
          (ahead, behind)
        }
        None => {
          let ahead = base_branch
            .as_deref()
            .and_then(|b| repo.rev_parse_single(b).ok())
            .map(|base_id| count_commits_excluding(repo, [head_id], [base_id.detach()]))
            .unwrap_or(0);
          (ahead, 0)
        }
      },
      None => (0, 0),
    };

    Ok(StatusPhaseResult {
      dirty_file_count,
      unpushed_commit_count,
      unpulled_commit_count,
      has_remote_branch,
      lines_added,
      lines_deleted,
      branch_name: Some(branch),
    })
  })?;

  // Phase 2b: merge-base check — may use a different repo path (project root vs worktree)
  // This is a SEPARATE with_repo() call to avoid RefCell re-entrancy panic.
  let is_merged_into_base = if let (Some(ref base_b), Some(ref branch)) = (&base_branch, &phase1.branch_name) {
    let project_path = project_cwd.as_deref().unwrap_or(&worktree_cwd);
    with_repo(project_path, |project_repo| {
      let base_ref_name = format!("refs/heads/{}", base_b);
      if let Ok(base_ref) = project_repo.find_reference(&base_ref_name) {
        if let Ok(base_id) = base_ref.into_fully_peeled_id() {
          let branch_ref_name = format!("refs/heads/{}", branch);
          if let Ok(branch_ref) = project_repo.find_reference(&branch_ref_name) {
            if let Ok(branch_id) = branch_ref.into_fully_peeled_id() {
              // `None` (no common ancestor) falls through, like the error
              // the pre-0.90 API returned for it.
              if let Ok(Some(mb_id)) = project_repo.merge_base(base_id, branch_id) {
                return Ok(mb_id != branch_id.detach());
              }
            }
          }
        }
      }
      Ok(false)
    })?
  } else {
    false
  };

  Ok(GitStatusSummary {
    dirty_file_count: phase1.dirty_file_count,
    unpushed_commit_count: phase1.unpushed_commit_count,
    unpulled_commit_count: phase1.unpulled_commit_count,
    has_remote_branch: phase1.has_remote_branch,
    is_merged_into_base,
    lines_added: phase1.lines_added,
    lines_deleted: phase1.lines_deleted,
  })
}

/// Uncommitted line stats of one checked-out branch, for the commit graph's
/// branch chips. Mirrors TS `BranchUncommittedStats`.
#[napi(object)]
#[derive(Debug, Clone)]
pub struct BranchUncommittedStats {
  pub branch: String,
  pub worktree_path: String,
  pub is_current: bool,
  pub files_changed: u32,
  pub lines_added: u32,
  pub lines_deleted: u32,
}

fn is_same_checkout_path(a: &str, b: &str) -> bool {
  let ca = std::fs::canonicalize(a).unwrap_or_else(|_| PathBuf::from(a));
  let cb = std::fs::canonicalize(b).unwrap_or_else(|_| PathBuf::from(b));
  ca == cb
}

/// Uncommitted stats for each branch checked out in a worktree of the repo at
/// `cwd`. Runs Phase 1 (`scan_worktree_uncommitted`) only — skipping branch
/// rev-walks and merge-base checks — and avoids per-worktree JS/N-API round
/// trips. Clean or unreadable worktrees are omitted.
#[napi]
pub async fn get_branch_uncommitted_stats(
  cwd: String,
  branches: Option<Vec<String>>,
) -> napi::Result<Vec<BranchUncommittedStats>> {
  let entries = with_repo(&cwd, list_worktrees_in_repo)?;
  let wanted: Option<HashSet<String>> = branches
    .filter(|b| !b.is_empty())
    .map(|b| b.into_iter().collect());

  let mut seen: HashSet<String> = HashSet::new();
  let mut targets: Vec<(String, String)> = Vec::new();
  for entry in entries {
    let Some(branch) = entry.branch else {
      continue;
    };
    if !seen.insert(branch.clone()) {
      continue;
    }
    if let Some(ref set) = wanted {
      if !set.contains(&branch) {
        continue;
      }
    }
    targets.push((entry.path, branch));
  }

  let mut out = Vec::new();
  for (worktree_path, branch) in targets {
    let path_buf = PathBuf::from(&worktree_path);
    let scan = with_repo(&worktree_path, |repo| scan_worktree_uncommitted(repo, &path_buf));
    let Ok((dirty_file_count, lines_added, lines_deleted)) = scan else {
      continue;
    };
    if dirty_file_count == 0 && lines_added == 0 && lines_deleted == 0 {
      continue;
    }
    out.push(BranchUncommittedStats {
      branch,
      is_current: is_same_checkout_path(&worktree_path, &cwd),
      worktree_path,
      files_changed: dirty_file_count,
      lines_added,
      lines_deleted,
    });
  }

  Ok(out)
}
