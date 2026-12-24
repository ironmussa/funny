use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use gix::bstr::ByteSlice;
use gix::diff::tree::recorder::Change;
use gix::object::tree::EntryMode;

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

  // None for a root commit and at the edge of a shallow clone, as in git. A
  // parent that cannot be read is an error: every file would look added.
  let shallow = repo
    .shallow_commits()
    .map_err(|e| napi::Error::from_reason(format!("Failed to read shallow commits: {e}")))?;
  let is_shallow = shallow.is_some_and(|ids| ids.iter().any(|id| *id == commit.id));
  let parent_tree = match commit.parent_ids().next() {
    Some(parent) if !is_shallow => {
      let parent = parent
        .object()
        .map_err(|e| napi::Error::from_reason(format!("Failed to read parent commit: {e}")))?
        .try_into_commit()
        .map_err(|e| napi::Error::from_reason(format!("Parent is not a commit: {e}")))?;
      let tree = parent
        .tree()
        .map_err(|e| napi::Error::from_reason(format!("Failed to read parent tree: {e}")))?;
      Some(tree)
    }
    _ => None,
  };

  // Only folders whose tree differs are read. The plumbing diff, because the one
  // of `gix::Tree` also loads the checkout's index, which a commit does not need.
  let empty = repo.empty_tree();
  let old_tree = parent_tree.as_ref().unwrap_or(&empty);
  let mut recorder = gix::diff::tree::Recorder::default();
  gix::diff::tree(
    gix::objs::TreeRefIter::from_bytes(&old_tree.data, repo.object_hash()),
    gix::objs::TreeRefIter::from_bytes(&commit_tree.data, repo.object_hash()),
    gix::diff::tree::State::default(),
    &repo.objects,
    &mut recorder,
  )
  .map_err(|e| napi::Error::from_reason(format!("Failed to diff trees: {e}")))?;

  let mut changed: Vec<ChangedFile> = Vec::new();
  for change in recorder.records {
    let (path, old, new) = match change {
      Change::Addition { path, entry_mode, oid, .. } => (path, None, Side::of(entry_mode, oid)),
      Change::Deletion { path, entry_mode, oid, .. } => (path, Side::of(entry_mode, oid), None),
      Change::Modification { path, previous_entry_mode, previous_oid, entry_mode, oid } => {
        (path, Side::of(previous_entry_mode, previous_oid), Side::of(entry_mode, oid))
      }
    };
    if old.is_some() || new.is_some() {
      changed.push((path.to_str_lossy().into_owned(), old, new));
    }
  }

  let mut files = count_changes(repo, &changed)?;
  files.sort_by(|a, b| a.path.cmp(&b.path));
  Ok(files)
}

/// What a path is on one side of the commit: a file, a symlink or a submodule.
#[derive(Clone, Copy)]
struct Side {
  id: gix::ObjectId,
  submodule: bool,
}

impl Side {
  /// `None` for a folder: the files in it are changes of their own.
  fn of(mode: EntryMode, id: gix::ObjectId) -> Option<Self> {
    (!mode.is_tree()).then(|| Side { id, submodule: mode.is_commit() })
  }

  /// The content git compares. A submodule names a commit of another repository,
  /// which git writes as a line of text.
  fn read(self, repo: &gix::Repository) -> napi::Result<Vec<u8>> {
    if self.submodule {
      return Ok(format!("Subproject commit {}\n", self.id).into_bytes());
    }
    let object = repo
      .find_object(self.id)
      .map_err(|e| napi::Error::from_reason(format!("Failed to read blob: {e}")))?;
    Ok(object.detach().data)
  }
}

/// A changed path before and after; `None` is a side without it.
type ChangedFile = (String, Option<Side>, Option<Side>);

/// Threads one call may use. Several calls run at once, each on its own libuv worker.
const MAX_THREADS: usize = 4;
/// Fewer files than this per thread are not worth starting it.
const MIN_FILES_PER_THREAD: usize = 16;
/// Files a thread takes at a time, so one with large files does not hold up the rest.
const FILES_PER_TURN: usize = 8;

/// Line counts of every changed file, in no particular order.
fn count_changes(repo: &gix::Repository, changed: &[ChangedFile]) -> napi::Result<Vec<CommitFileEntry>> {
  let threads = thread::available_parallelism()
    .map_or(1, |n| n.get())
    .min(MAX_THREADS)
    .min(changed.len() / MIN_FILES_PER_THREAD);
  if threads < 2 {
    return changed.iter().map(|file| count_change(repo, file)).collect();
  }
  let shared = repo.clone().into_sync();
  let next = AtomicUsize::new(0);
  let work = |repo: &gix::Repository| -> napi::Result<Vec<CommitFileEntry>> {
    let mut files = Vec::new();
    while let Some(turn) = changed
      .chunks(FILES_PER_TURN)
      .nth(next.fetch_add(1, Ordering::Relaxed))
    {
      for file in turn {
        files.push(count_change(repo, file)?);
      }
    }
    Ok(files)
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
    let mut files = work(repo)?;
    for helper in helpers {
      match helper.join() {
        Ok(found) => files.extend(found?),
        Err(panic) => std::panic::resume_unwind(panic),
      }
    }
    Ok(files)
  })
}

fn count_change(repo: &gix::Repository, (path, old, new): &ChangedFile) -> napi::Result<CommitFileEntry> {
  let (status, (additions, deletions)) = match (*old, *new) {
    // The same content: a change of mode only.
    (Some(old), Some(new)) if old.id == new.id => ("modified", (0, 0)),
    (Some(old), Some(new)) => ("modified", count_diff_lines(&old.read(repo)?, &new.read(repo)?)),
    (Some(old), None) => ("deleted", (0, count_lines(&old.read(repo)?))),
    (None, Some(new)) => ("added", (count_lines(&new.read(repo)?), 0)),
    (None, None) => ("modified", (0, 0)),
  };
  Ok(CommitFileEntry { path: path.clone(), status: status.to_string(), additions, deletions })
}
