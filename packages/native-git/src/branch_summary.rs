use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use crate::repo_cache::with_repo;

/// Summary of committed-only changes between `base_branch` and `branch`,
/// computed without touching the working tree. Mirrors the TS-side
/// `getCommittedBranchSummary` shape.
#[napi(object)]
#[derive(Debug, Clone)]
pub struct BranchSummaryResult {
  pub lines_added: u32,
  pub lines_deleted: u32,
  pub unpushed_commit_count: u32,
  pub unpulled_commit_count: u32,
  pub has_remote_branch: bool,
  pub is_merged_into_base: bool,
}

/// Blobs larger than this are not read to count their lines: a branch that
/// changes many large assets made the summary inflate gigabytes of pack data.
/// Unlike `git diff --numstat`, a text file this large counts no lines (on a
/// branch with 31 such JSON files: 22.1M lines added instead of git's 30.7M).
const MAX_COUNTED_BLOB_BYTES: u64 = 8 * 1024 * 1024;

/// Media, archives, fonts and binaries: git reports no line counts for them
/// (`-` in `--numstat`), so they are skipped without being read. A repository
/// with 16k changed images otherwise read 4.4 GB of pack in 8 s.
const BINARY_EXTENSIONS: &[&str] = &[
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tif", "tiff", "psd", "avif", "heic",
  "mp3", "ogg", "wav", "flac", "aac", "m4a", "mp4", "mov", "avi", "webm", "mkv", "zip", "gz",
  "tgz", "bz2", "xz", "7z", "rar", "jar", "pdf", "woff", "woff2", "ttf", "otf", "eot", "exe",
  "dll", "so", "dylib", "bin", "wasm", "glb", "fbx", "blend",
];

fn has_binary_extension(path: &gix::bstr::BStr) -> bool {
  let Some(dot) = path.iter().rposition(|b| *b == b'.') else {
    return false;
  };
  let ext = String::from_utf8_lossy(&path[dot + 1..]).to_ascii_lowercase();
  BINARY_EXTENSIONS.contains(&ext.as_str())
}

/// Whether counting the lines of `change` would read a blob we know gives no
/// line counts (a binary file) or is too large to be worth it.
fn skip_line_count(repo: &gix::Repository, change: &gix::object::tree::diff::Change<'_, '_, '_>) -> bool {
  use gix::object::tree::diff::Change;
  if !change.entry_mode().is_blob() || has_binary_extension(change.location()) {
    return true;
  }
  let too_large = |id: gix::ObjectId| {
    repo
      .find_header(id)
      .map(|header| header.size() > MAX_COUNTED_BLOB_BYTES)
      .unwrap_or(false)
  };
  match change {
    Change::Modification { previous_id, id, .. } => too_large(previous_id.detach()) || too_large(id.detach()),
    Change::Rewrite { source_id, id, .. } => too_large(source_id.detach()) || too_large(id.detach()),
    Change::Addition { id, .. } | Change::Deletion { id, .. } => too_large(id.detach()),
  }
}

/// Sum line additions/deletions between two trees, like `git diff --numstat`
/// summed, without reading binary or very large blobs.
fn diff_trees_total_lines(
  repo: &gix::Repository,
  old: &gix::Tree<'_>,
  new: &gix::Tree<'_>,
) -> napi::Result<(u32, u32)> {
  let mut resource_cache = repo
    .diff_resource_cache_for_tree_diff()
    .map_err(|e| napi::Error::from_reason(format!("Failed to prepare tree diff: {e}")))?;
  let (mut added, mut removed) = (0u64, 0u64);
  old
    .changes()
    .map_err(|e| napi::Error::from_reason(format!("Failed to prepare tree diff: {e}")))?
    .options(|opts| {
      opts.track_rewrites(None);
    })
    .for_each_to_obtain_tree(new, |change| {
      if !skip_line_count(repo, &change) {
        if let Some(counts) = change
          .diff(&mut resource_cache)
          .ok()
          .and_then(|mut platform| platform.line_counts().ok())
          .flatten()
        {
          added += u64::from(counts.insertions);
          removed += u64::from(counts.removals);
        }
        resource_cache.clear_resource_cache_keep_allocation();
      }
      Ok(std::ops::ControlFlow::Continue(()))
    })
    .map_err(|e| napi::Error::from_reason(format!("Failed to diff trees: {e}")))?;
  Ok((added.min(u64::from(u32::MAX)) as u32, removed.min(u64::from(u32::MAX)) as u32))
}

/// Line counts of `merge-base..branch` by (merge-base, branch tip). The diff
/// between two commits never changes, and the project's git status asks for
/// the same pair on every poll: one repository with many changed assets took
/// up to 11 s per poll. A commit on either side gives a new pair.
static LINE_COUNTS: LazyLock<Mutex<HashMap<(gix::ObjectId, gix::ObjectId), (u32, u32)>>> =
  LazyLock::new(|| Mutex::new(HashMap::new()));

/// Pairs kept before the cache is emptied (each entry is a few dozen bytes).
const LINE_COUNTS_CAPACITY: usize = 1024;

fn cached_line_counts(key: (gix::ObjectId, gix::ObjectId)) -> Option<(u32, u32)> {
  LINE_COUNTS
    .lock()
    .unwrap_or_else(|poisoned| poisoned.into_inner())
    .get(&key)
    .copied()
}

fn remember_line_counts(key: (gix::ObjectId, gix::ObjectId), counts: (u32, u32)) {
  let mut map = LINE_COUNTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
  if map.len() >= LINE_COUNTS_CAPACITY {
    map.clear();
  }
  map.insert(key, counts);
}

/// Count commits via `git rev-list --count <range>` (or arbitrary args). The
/// gix `rev_walk` approach miscounts when merge commits are involved, so we
/// shell out — same trade-off as `status_summary::rev_list_count`.
fn rev_list_count_args(cwd: &Path, args: &[&str]) -> u32 {
  std::process::Command::new("git")
    .args(args)
    .current_dir(cwd)
    .output()
    .ok()
    .and_then(|o| {
      if o.status.success() {
        String::from_utf8(o.stdout).ok()?.trim().parse::<u32>().ok()
      } else {
        None
      }
    })
    .unwrap_or(0)
}

#[napi]
pub async fn get_branch_summary(
  cwd: String,
  base_branch: String,
  branch: String,
) -> napi::Result<BranchSummaryResult> {
  let cwd_clone = cwd.clone();
  let result = with_repo(&cwd, |repo| {
    // Resolve refs using rev_parse_single so it falls back to remote refs
    // (refs/remotes/origin/<name>) when no local head exists.
    let base_id = repo
      .rev_parse_single(base_branch.as_str())
      .map_err(|e| napi::Error::from_reason(format!("Base branch not found: {e}")))?;
    let branch_id = repo
      .rev_parse_single(branch.as_str())
      .map_err(|e| napi::Error::from_reason(format!("Branch not found: {e}")))?;

    // is_merged: branch is fully merged into base when their merge-base equals
    // the branch tip (i.e. branch tip is reachable from base).
    let merge_base_id = repo
      .merge_base(base_id, branch_id)
      .map_err(|e| napi::Error::from_reason(format!("Failed to compute merge base: {e}")))?
      .ok_or_else(|| napi::Error::from_reason("Failed to compute merge base: no common ancestor"))?;
    let is_merged_into_base = merge_base_id == branch_id.detach();

    // Diff the merge-base tree against the branch tip tree to mirror the
    // semantics of `git diff base...branch`.
    let key = (merge_base_id.detach(), branch_id.detach());
    let (lines_added, lines_deleted) = match cached_line_counts(key) {
      Some(counts) => counts,
      None => {
        let mb_tree = repo
          .find_object(merge_base_id)
          .ok()
          .and_then(|o| o.try_into_commit().ok())
          .and_then(|c| c.tree().ok());
        let br_tree = repo
          .find_object(branch_id.detach())
          .ok()
          .and_then(|o| o.try_into_commit().ok())
          .and_then(|c| c.tree().ok());
        match (mb_tree, br_tree) {
          (Some(t1), Some(t2)) => {
            let counts = diff_trees_total_lines(repo, &t1, &t2)?;
            remember_line_counts(key, counts);
            counts
          }
          _ => (0, 0),
        }
      }
    };

    // Upstream check: has refs/remotes/origin/<branch> ?
    let has_remote_branch = repo
      .find_reference(&format!("refs/remotes/origin/{}", branch))
      .is_ok();

    Ok::<_, napi::Error>((
      lines_added,
      lines_deleted,
      has_remote_branch,
      is_merged_into_base,
    ))
  })?;

  let (lines_added, lines_deleted, has_remote_branch, is_merged_into_base) = result;

  // Commit counts use rev-list outside of with_repo to avoid blocking the
  // repo lock while shelling out.
  let cwd_path = Path::new(&cwd_clone);
  let (unpushed_commit_count, unpulled_commit_count) = if has_remote_branch {
    // Match the History tab: commits on this branch not on any remote ref.
    let ahead = rev_list_count_args(
      cwd_path,
      &["rev-list", "--count", branch.as_str(), "--not", "--remotes"],
    );
    let behind_range = format!("{}..origin/{}", branch, branch);
    let behind = rev_list_count_args(cwd_path, &["rev-list", "--count", behind_range.as_str()]);
    (ahead, behind)
  } else {
    let range = format!("{}..{}", base_branch, branch);
    let ahead = rev_list_count_args(cwd_path, &["rev-list", "--count", range.as_str()]);
    (ahead, 0)
  };

  Ok(BranchSummaryResult {
    lines_added,
    lines_deleted,
    unpushed_commit_count,
    unpulled_commit_count,
    has_remote_branch,
    is_merged_into_base,
  })
}
