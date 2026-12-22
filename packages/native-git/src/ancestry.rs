use crate::repo_cache::with_repo;

/// Resolve a revision to the commit it names, peeling tags like git does.
fn commit_id(repo: &gix::Repository, rev: &str) -> napi::Result<gix::ObjectId> {
  let id = repo
    .rev_parse_single(rev)
    .map_err(|e| napi::Error::from_reason(format!("Revision not found '{rev}': {e}")))?;
  let commit = id
    .object()
    .and_then(|object| Ok(object.peel_to_commit()?))
    .map_err(|e| napi::Error::from_reason(format!("Not a commit '{rev}': {e}")))?;
  Ok(commit.id)
}

/// `git merge-base --is-ancestor <ancestor> <descendant>` in-process: true when
/// `ancestor` is reachable from `descendant` (a commit is its own ancestor),
/// false for unrelated histories. Fails when either revision does not resolve
/// to a commit, where git exits with 128: callers fall back to the CLI then.
#[napi]
pub async fn is_ancestor(cwd: String, ancestor: String, descendant: String) -> napi::Result<bool> {
  with_repo(&cwd, |repo| {
    let ancestor_id = commit_id(repo, &ancestor)?;
    let descendant_id = commit_id(repo, &descendant)?;
    repo
      .is_ancestor(ancestor_id, descendant_id)
      .map_err(|e| napi::Error::from_reason(format!("Failed to walk history: {e}")))
  })
}
