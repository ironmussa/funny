use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use gix::bstr::ByteSlice;
use gix::object::tree::diff::Change;

use crate::blob_diff::count_diff_lines;
use crate::repo_cache::with_repo;

#[napi(object)]
#[derive(Debug, Clone)]
pub struct CommitFileEntry {
  pub path: String,
  pub status: String,
  pub additions: u32,
  pub deletions: u32,
}

pub(crate) fn count_lines(data: &[u8]) -> u32 {
  if data.is_empty() {
    return 0;
  }
  let check = data.len().min(8192);
  if data[..check].contains(&0) {
    return 0; // binary
  }
  let mut n: u32 = 0;
  for &b in data {
    if b == b'\n' {
      n += 1;
    }
  }
  if !data.is_empty() && data[data.len() - 1] != b'\n' {
    n += 1;
  }
  n
}

#[napi]
pub async fn get_commit_files(cwd: String, hash: String) -> napi::Result<Vec<CommitFileEntry>> {
  with_repo(&cwd, |repo| {
    commit_files_for_hash(repo, &hash)
  })
}

pub(crate) fn commit_files_for_hash(repo: &gix::Repository, hash: &str) -> napi::Result<Vec<CommitFileEntry>> {
  let commit_id = repo
    .rev_parse_single(hash)
    .map_err(|e| napi::Error::from_reason(format!("Failed to parse revision: {e}")))?;
  let commit = commit_id
    .object()
    .map_err(|e| napi::Error::from_reason(format!("Failed to read object: {e}")))?
    .try_into_commit()
    .map_err(|e| napi::Error::from_reason(format!("Not a commit: {e}")))?;

  let commit_tree = commit
    .tree()
    .map_err(|e| napi::Error::from_reason(format!("Failed to get commit tree: {e}")))?;

  // Get parent tree (None for root commits)
  let parent_tree = commit
    .parent_ids()
    .next()
    .and_then(|pid| pid.object().ok())
    .and_then(|obj| obj.try_into_commit().ok())
    .and_then(|pc| pc.tree().ok());

  // Only folders whose tree differs are read.
  let mut changed: Vec<ChangedFile> = Vec::new();
  parent_tree
    .unwrap_or_else(|| repo.empty_tree())
    .changes()
    .map_err(|e| napi::Error::from_reason(format!("Failed to prepare tree diff: {e}")))?
    .options(|opts| {
      opts.track_rewrites(None);
    })
    .for_each_to_obtain_tree(&commit_tree, |change| {
      let blob = |mode: gix::object::tree::EntryMode, id: gix::Id<'_>| mode.is_blob().then(|| id.detach());
      let (old, new) = match change {
        Change::Addition { entry_mode, id, .. } => (None, blob(entry_mode, id)),
        Change::Deletion { entry_mode, id, .. } => (blob(entry_mode, id), None),
        Change::Modification { previous_entry_mode, previous_id, entry_mode, id, .. } => {
          (blob(previous_entry_mode, previous_id), blob(entry_mode, id))
        }
        // Not reported with rewrite tracking off.
        Change::Rewrite { .. } => (None, None),
      };
      // Equal on both sides: a change of mode only, or neither side a file.
      if old != new {
        changed.push((change.location().to_str_lossy().into_owned(), old, new));
      }
      Ok(std::ops::ControlFlow::Continue(()))
    })
    .map_err(|e| napi::Error::from_reason(format!("Failed to diff trees: {e}")))?;

  let mut files = count_changes(repo, &changed);
  files.sort_by(|a, b| a.path.cmp(&b.path));
  Ok(files)
}

/// A changed path with its blob before and after; `None` is a side without the file.
type ChangedFile = (String, Option<gix::ObjectId>, Option<gix::ObjectId>);

/// Threads one call may use. Several calls run at once, each on its own libuv worker.
const MAX_THREADS: usize = 4;
/// Fewer files than this per thread are not worth starting it.
const MIN_FILES_PER_THREAD: usize = 16;
/// Files a thread takes at a time, so one with large files does not hold up the rest.
const FILES_PER_TURN: usize = 8;

/// Line counts of every changed file, in no particular order.
fn count_changes(repo: &gix::Repository, changed: &[ChangedFile]) -> Vec<CommitFileEntry> {
  let threads = thread::available_parallelism()
    .map_or(1, |n| n.get())
    .min(MAX_THREADS)
    .min(changed.len() / MIN_FILES_PER_THREAD);
  if threads < 2 {
    return changed.iter().map(|file| count_change(repo, file)).collect();
  }
  let shared = repo.clone().into_sync();
  let next = AtomicUsize::new(0);
  let work = |repo: &gix::Repository| {
    let mut files = Vec::new();
    while let Some(turn) = changed
      .chunks(FILES_PER_TURN)
      .nth(next.fetch_add(1, Ordering::Relaxed))
    {
      files.extend(turn.iter().map(|file| count_change(repo, file)));
    }
    files
  };
  thread::scope(|scope| {
    // A thread the system refuses to start leaves its files to the others.
    let helpers: Vec<_> = (1..threads)
      .filter_map(|_| {
        thread::Builder::new()
          .name("native-git-diff".into())
          .spawn_scoped(scope, || work(&shared.to_thread_local()))
          .ok()
      })
      .collect();
    let mut files = work(repo);
    for helper in helpers {
      match helper.join() {
        Ok(found) => files.extend(found),
        Err(panic) => std::panic::resume_unwind(panic),
      }
    }
    files
  })
}

fn count_change(repo: &gix::Repository, (path, old, new): &ChangedFile) -> CommitFileEntry {
  let read = |id: gix::ObjectId| repo.find_object(id).map(|o| o.detach().data).unwrap_or_default();
  let (status, (additions, deletions)) = match (*old, *new) {
    (Some(old), Some(new)) => ("modified", count_diff_lines(&read(old), &read(new))),
    (Some(old), None) => ("deleted", (0, count_lines(&read(old)))),
    (None, new) => ("added", (new.map_or(0, |id| count_lines(&read(id))), 0)),
  };
  CommitFileEntry { path: path.clone(), status: status.to_string(), additions, deletions }
}
