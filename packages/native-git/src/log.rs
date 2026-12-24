use gix::bstr::ByteSlice;

use crate::graph_log::checkout_heads;
use crate::repo_cache::with_repo;

#[napi(object)]
#[derive(Debug, Clone)]
pub struct GitLogEntry {
  pub hash: String,
  pub short_hash: String,
  pub author: String,
  pub authored_at: i64,
  pub message: String,
  pub body: String,
}

#[napi]
pub async fn get_log(cwd: String, limit: Option<u32>) -> napi::Result<Vec<GitLogEntry>> {
  with_repo(&cwd, |repo| {
    let head_commit = repo
      .head_commit()
      .map_err(|e| napi::Error::from_reason(format!("Failed to get HEAD commit: {e}")))?;

    let max = limit.unwrap_or(20) as usize;
    let mut entries: Vec<GitLogEntry> = Vec::with_capacity(max);

    // Newest first, like `git log`. The default order is breadth-first, which
    // near a merge gives other commits than git once `max` cuts the walk.
    let iter = repo
      .rev_walk([head_commit.id()])
      .sorting(gix::revision::walk::Sorting::ByCommitTime(
        gix::traverse::commit::simple::CommitTimeOrder::NewestFirst,
      ))
      .all()
      .map_err(|e| napi::Error::from_reason(format!("Failed to start rev walk: {e}")))?;

    for commit_info in iter {
      if entries.len() >= max {
        break;
      }
      let info = commit_info
        .map_err(|e| napi::Error::from_reason(format!("Rev walk error: {e}")))?;

      let commit = info
        .object()
        .map_err(|e| napi::Error::from_reason(format!("Failed to read commit: {e}")))?;

      let hash = commit.id().to_string();
      let short_hash = hash[..7.min(hash.len())].to_string();

      let author_sig = commit.author().ok();

      let author_name = author_sig
        .as_ref()
        .map(|a| a.name.to_string())
        .unwrap_or_default();

      let time_seconds = author_sig
        .as_ref()
        .and_then(|a| a.time().ok())
        .map(|t| t.seconds)
        .unwrap_or(0);

      let raw_message = commit.message_raw_sloppy();
      let full = raw_message.to_str_lossy();
      let message = full.lines().next().unwrap_or("").trim().to_string();
      let body = match full.find('\n') {
        Some(idx) => full[idx + 1..].trim().to_string(),
        None => String::new(),
      };

      entries.push(GitLogEntry {
        hash,
        short_hash,
        author: author_name,
        authored_at: time_seconds * 1000,
        message,
        body,
      });
    }

    Ok(entries)
  })
}

#[napi]
pub async fn get_commit_body(cwd: String, hash: String) -> napi::Result<String> {
  with_repo(&cwd, |repo| {
    let commit_id = repo
      .rev_parse_single(hash.as_str())
      .map_err(|e| napi::Error::from_reason(format!("Failed to parse revision '{}': {e}", hash)))?;

    let commit = commit_id
      .object()
      .map_err(|e| napi::Error::from_reason(format!("Failed to read object: {e}")))?
      .try_into_commit()
      .map_err(|e| napi::Error::from_reason(format!("Object is not a commit: {e}")))?;

    let raw = commit.message_raw_sloppy();
    let full = raw.to_str_lossy();
    let body = match full.find('\n') {
      Some(idx) => full[idx + 1..].trim().to_string(),
      None => String::new(),
    };

    Ok(body)
  })
}

/// Collect peeled commit IDs for all remote-tracking branches (`refs/remotes/*`).
pub(crate) fn collect_remote_tips(repo: &gix::Repository) -> Vec<gix::ObjectId> {
  let Ok(refs) = repo.references() else {
    return Vec::new();
  };
  let Ok(remote_refs) = refs.remote_branches() else {
    return Vec::new();
  };
  let mut tips = Vec::new();
  for r in remote_refs.flatten() {
    if let Ok(peeled) = r.into_fully_peeled_id() {
      tips.push(peeled.detach());
    }
  }
  tips
}

/// Collect peeled commit IDs for all local branches (`refs/heads/*`).
pub(crate) fn collect_local_branch_tips(repo: &gix::Repository) -> Vec<gix::ObjectId> {
  let Ok(refs) = repo.references() else {
    return Vec::new();
  };
  let Ok(local_refs) = refs.local_branches() else {
    return Vec::new();
  };
  let mut tips = Vec::new();
  for r in local_refs.flatten() {
    if let Ok(peeled) = r.into_fully_peeled_id() {
      tips.push(peeled.detach());
    }
  }
  tips
}

/// Count commits reachable from `tips` that are not reachable from `hidden`,
/// matching `git rev-list --count <tips> --not <hidden>`.
pub(crate) fn count_commits_excluding(
  repo: &gix::Repository,
  tips: impl IntoIterator<Item = gix::ObjectId>,
  hidden: impl IntoIterator<Item = gix::ObjectId>,
) -> u32 {
  let Ok(iter) = repo.rev_walk(tips).with_hidden(hidden).all() else {
    return 0;
  };
  let mut count: u32 = 0;
  for ci in iter {
    if ci.is_ok() {
      count = count.saturating_add(1);
    }
  }
  count
}

/// Commits of any local branch or checkout `HEAD` that no remote-tracking branch
/// has, newest first, up to `limit`: `git rev-list --branches <heads> --not
/// --remotes`. The same from every checkout of the repository.
#[napi]
pub async fn get_local_only_hashes(cwd: String, limit: u32) -> napi::Result<Vec<String>> {
  with_repo(&cwd, |repo| {
    let mut tips = collect_local_branch_tips(repo);
    tips.extend(checkout_heads(repo)?);
    let iter = repo
      .rev_walk(tips)
      .with_hidden(collect_remote_tips(repo))
      .sorting(gix::revision::walk::Sorting::ByCommitTime(
        gix::traverse::commit::simple::CommitTimeOrder::NewestFirst,
      ))
      .all()
      .map_err(|e| napi::Error::from_reason(format!("Failed to walk local commits: {e}")))?;
    Ok(
      iter
        .take(limit as usize)
        .filter_map(|info| info.ok().map(|info| info.id.to_string()))
        .collect(),
    )
  })
}

#[napi]
pub async fn get_unpulled_hashes(cwd: String) -> napi::Result<Vec<String>> {
  with_repo(&cwd, |repo| {
    let remote_tips = collect_remote_tips(repo);
    if remote_tips.is_empty() {
      return Ok(Vec::new());
    }
    let local_tips = collect_local_branch_tips(repo);

    // Equivalent to `git rev-list --remotes --not --branches`.
    const MAX_UNPULLED: usize = 1000;
    let mut unpulled = Vec::new();
    let walk = repo.rev_walk(remote_tips).with_hidden(local_tips);
    if let Ok(iter) = walk.all() {
      for ci in iter {
        if unpulled.len() >= MAX_UNPULLED {
          break;
        }
        if let Ok(info) = ci {
          unpulled.push(info.id.to_string());
        }
      }
    }

    Ok(unpulled)
  })
}
