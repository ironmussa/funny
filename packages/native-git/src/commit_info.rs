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

  // Only folders whose tree differs are read; `None` is a side without the file.
  let mut changed: Vec<(String, Option<gix::ObjectId>, Option<gix::ObjectId>)> = Vec::new();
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

  let read = |id: gix::ObjectId| repo.find_object(id).map(|o| o.detach().data).unwrap_or_default();
  let mut files: Vec<CommitFileEntry> = changed
    .into_iter()
    .map(|(path, old, new)| {
      let (status, (additions, deletions)) = match (old, new) {
        (Some(old), Some(new)) => ("modified", count_diff_lines(&read(old), &read(new))),
        (Some(old), None) => ("deleted", (0, count_lines(&read(old)))),
        (None, new) => ("added", (new.map_or(0, |id| count_lines(&read(id))), 0)),
      };
      CommitFileEntry { path, status: status.to_string(), additions, deletions }
    })
    .collect();
  files.sort_by(|a, b| a.path.cmp(&b.path));
  Ok(files)
}
