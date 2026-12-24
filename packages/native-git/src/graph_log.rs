//! The commit graph's log in-process: what
//! `git log --date-order --decorate=full --format=…` gives `getGraphLog`,
//! without spawning git. gix 0.91's `Sorting::DateOrder` is git's
//! `--date-order`; the walked refs and the decorations follow git 2.43:
//!
//! - every ref under the selected prefixes, minus the excluded ones, plus
//!   `HEAD` and, like `--all`, the `HEAD` of every other worktree;
//! - decorations are `refs/heads/*`, `refs/remotes/*`, `refs/tags/*` (peeled,
//!   as `tag: …`) and `refs/stash`, in reverse name order, after `HEAD`
//!   (`HEAD -> <branch>` on a branch, which then is not listed again).
//!
//! The `%m` boundary marks of `--boundary` are not reproduced: callers that
//! want them use the CLI.

use std::collections::HashMap;

use gix::bstr::ByteSlice;
use gix::revision::walk::Sorting;
use gix::ObjectId;

use crate::repo_cache::with_repo;

#[napi(object)]
pub struct GraphLogOptions {
  pub limit: u32,
  pub skip: u32,
  /// Revisions to walk instead of refs: names, hashes and `^<rev>` exclusions.
  pub revisions: Vec<String>,
  /// Walk the refs whose full name starts with one of these (`refs/` for every ref).
  pub ref_prefixes: Vec<String>,
  /// Refs left out of `ref_prefixes`: a full name, or `<prefix>/*` for every ref under it.
  pub exclude_refs: Vec<String>,
  /// Also walk `HEAD`.
  pub include_head: bool,
  /// Also walk the `HEAD` of every other worktree, as `git log --all` does.
  pub worktree_heads: bool,
}

#[napi(object)]
pub struct GraphLogEntry {
  pub hash: String,
  pub short_hash: String,
  pub author: String,
  pub author_email: String,
  /// Author time in seconds since the epoch (`%at`).
  pub authored_at: f64,
  pub committer: String,
  pub committer_email: String,
  /// Committer time in strict ISO 8601 with its offset (`%cI`).
  pub committed_at: String,
  pub parent_hashes: Vec<String>,
  /// The decorations as `%D` prints them with `--decorate=full`.
  pub decoration: String,
  /// `%s`: the first paragraph, its lines joined with spaces.
  pub subject: String,
  /// `%b`: what follows the subject paragraph.
  pub body: String,
}

fn fail(what: &str) -> impl Fn(String) -> napi::Error + '_ {
  move |e| napi::Error::from_reason(format!("{what}: {e}"))
}

fn excluded(name: &str, excludes: &[String]) -> bool {
  excludes.iter().any(|pattern| match pattern.strip_suffix('*') {
    Some(prefix) => name.starts_with(prefix),
    None => name == pattern,
  })
}

/// The commit a revision names, peeling tags like git does.
fn commit_of(repo: &gix::Repository, rev: &str) -> napi::Result<ObjectId> {
  let id = repo
    .rev_parse_single(rev)
    .map_err(|e| fail("Revision not found")(format!("'{rev}': {e}")))?;
  let commit = id
    .object()
    .and_then(|object| Ok(object.peel_to_commit()?))
    .map_err(|e| fail("Not a commit")(format!("'{rev}': {e}")))?;
  Ok(commit.id)
}

/// The commit of a ref, or None when it does not peel to one.
fn peeled_commit(repo: &gix::Repository, reference: &mut gix::Reference<'_>) -> Option<ObjectId> {
  let id = reference.peel_to_id().ok()?.detach();
  let object = repo.find_object(id).ok()?;
  (object.kind == gix::object::Kind::Commit).then_some(id)
}

/// The commit another worktree's `HEAD` points at, read from its private Git dir.
fn worktree_head(repo: &gix::Repository, git_dir: &std::path::Path) -> Option<ObjectId> {
  let head = std::fs::read_to_string(git_dir.join("HEAD")).ok()?;
  let head = head.trim();
  match head.strip_prefix("ref:") {
    Some(name) => {
      let mut reference = repo.find_reference(name.trim()).ok()?;
      peeled_commit(repo, &mut reference)
    }
    None => ObjectId::from_hex(head.as_bytes()).ok(),
  }
}

/// The commits the main checkout and every linked worktree are on.
pub(crate) fn checkout_heads(repo: &gix::Repository) -> napi::Result<Vec<ObjectId>> {
  let worktrees = repo.worktrees().map_err(|e| fail("Failed to list worktrees")(e.to_string()))?;
  let linked = worktrees.iter().filter_map(|proxy| worktree_head(repo, proxy.git_dir()));
  Ok(worktree_head(repo, repo.common_dir()).into_iter().chain(linked).collect())
}

struct Walk {
  tips: Vec<ObjectId>,
  hidden: Vec<ObjectId>,
}

fn walk_of(repo: &gix::Repository, options: &GraphLogOptions, refs: &[(String, Option<ObjectId>)]) -> napi::Result<Walk> {
  let mut walk = Walk {
    tips: Vec::new(),
    hidden: Vec::new(),
  };
  if !options.revisions.is_empty() {
    for rev in &options.revisions {
      match rev.strip_prefix('^') {
        Some(rest) => walk.hidden.push(commit_of(repo, rest)?),
        None => walk.tips.push(commit_of(repo, rev)?),
      }
    }
    return Ok(walk);
  }
  for (name, commit) in refs {
    let selected = options.ref_prefixes.iter().any(|prefix| name.starts_with(prefix.as_str()));
    if let (true, Some(commit)) = (selected && !excluded(name, &options.exclude_refs), commit) {
      walk.tips.push(*commit);
    }
  }
  if options.include_head {
    if let Ok(id) = repo.head_id() {
      walk.tips.push(id.detach());
    }
  }
  if options.worktree_heads {
    for proxy in repo.worktrees().map_err(|e| fail("Failed to list worktrees")(e.to_string()))? {
      if let Some(id) = worktree_head(repo, proxy.git_dir()) {
        walk.tips.push(id);
      }
    }
  }
  Ok(walk)
}

fn is_decoration(name: &str) -> bool {
  name.starts_with("refs/heads/")
    || name.starts_with("refs/remotes/")
    || name.starts_with("refs/tags/")
    || name == "refs/stash"
}

/// `%D` for every decorated commit.
fn decorations(repo: &gix::Repository, refs: &[(String, Option<ObjectId>)]) -> HashMap<ObjectId, String> {
  let mut by_commit: HashMap<ObjectId, Vec<&str>> = HashMap::new();
  for (name, commit) in refs {
    if let (true, Some(commit)) = (is_decoration(name), commit) {
      by_commit.entry(*commit).or_default().push(name.as_str());
    }
  }
  let head_branch = repo
    .head_name()
    .ok()
    .flatten()
    .map(|name| name.as_bstr().to_string());
  let head_commit = repo.head_id().ok().map(|id| id.detach());

  let mut out = HashMap::with_capacity(by_commit.len() + 1);
  if let Some(head) = head_commit {
    by_commit.entry(head).or_default();
  }
  for (commit, mut names) in by_commit {
    names.sort_unstable_by(|a, b| b.cmp(a));
    let mut parts: Vec<String> = Vec::with_capacity(names.len() + 1);
    if head_commit == Some(commit) {
      match head_branch.as_deref().filter(|b| b.starts_with("refs/heads/")) {
        Some(branch) => {
          parts.push(format!("HEAD -> {branch}"));
          names.retain(|name| *name != branch);
        }
        None => parts.push("HEAD".to_string()),
      }
    }
    for name in names {
      if name.starts_with("refs/tags/") {
        parts.push(format!("tag: {name}"));
      } else {
        parts.push(name.to_string());
      }
    }
    if !parts.is_empty() {
      out.insert(commit, parts.join(", "));
    }
  }
  out
}

/// Git's `%s` and `%b`: leading blank lines skipped, the first paragraph's
/// lines right-trimmed and joined with spaces, then the rest after the blank
/// lines that end it.
fn subject_and_body(message: &str) -> (String, String) {
  let mut lines = message.split('\n').peekable();
  while lines.peek().is_some_and(|line| line.trim().is_empty()) {
    lines.next();
  }
  let mut subject: Vec<&str> = Vec::new();
  while let Some(line) = lines.peek() {
    let trimmed = line.trim_end();
    if trimmed.is_empty() {
      break;
    }
    subject.push(trimmed);
    lines.next();
  }
  while lines.peek().is_some_and(|line| line.trim().is_empty()) {
    lines.next();
  }
  let body: Vec<&str> = lines.collect();
  (subject.join(" "), body.join("\n"))
}

/// `core.abbrev`'s length, or git's automatic one from the packed object
/// count (as `Id::shorten()` does), worked out once per call.
fn abbrev_len(repo: &gix::Repository) -> usize {
  let configured = repo.config_snapshot().string("core.abbrev").map(|v| v.to_string());
  if let Some(len) = configured.as_deref().and_then(|v| v.parse::<usize>().ok()) {
    return len.clamp(4, repo.object_hash().len_in_hex());
  }
  let count = repo.objects.packed_object_count().unwrap_or(0);
  let bits = 64 - count.leading_zeros();
  (bits.div_ceil(2) as usize).max(7)
}

/// `%h`: the shortest unique prefix of at least `hex_len` characters.
fn short_hash(objects: &gix::OdbHandle, id: ObjectId, hex_len: usize) -> String {
  gix::odb::store::prefix::disambiguate::Candidate::new(id, hex_len)
    .ok()
    .and_then(|candidate| objects.disambiguate_prefix(candidate).ok().flatten())
    .map(|prefix| prefix.to_string())
    .unwrap_or_else(|| id.to_hex_with_len(hex_len).to_string())
}

#[napi]
pub async fn get_graph_log(cwd: String, options: GraphLogOptions) -> napi::Result<Vec<GraphLogEntry>> {
  with_repo(&cwd, |repo| {
    let mut refs: Vec<(String, Option<ObjectId>)> = Vec::new();
    let platform = repo
      .references()
      .map_err(|e| fail("Failed to read refs")(e.to_string()))?;
    for reference in platform
      .all()
      .map_err(|e| fail("Failed to read refs")(e.to_string()))?
    {
      let Ok(mut reference) = reference else { continue };
      let name = reference.name().as_bstr().to_string();
      // Peel only what is walked or decorated: most refs can be funny's own
      // snapshots (`refs/funny/*`), thousands of them, and never either.
      let walked = options.revisions.is_empty()
        && options.ref_prefixes.iter().any(|prefix| name.starts_with(prefix.as_str()))
        && !excluded(&name, &options.exclude_refs);
      if !walked && !is_decoration(&name) {
        continue;
      }
      let commit = peeled_commit(repo, &mut reference);
      refs.push((name, commit));
    }

    let walk = walk_of(repo, &options, &refs)?;
    if walk.tips.is_empty() {
      return Ok(Vec::new());
    }
    let decorated = decorations(repo, &refs);

    let iter = repo
      .rev_walk(walk.tips)
      .with_hidden(walk.hidden)
      .sorting(Sorting::DateOrder)
      .all()
      .map_err(|e| fail("Failed to start rev walk")(e.to_string()))?;

    let hex_len = abbrev_len(repo);
    // Each prefix lookup would otherwise rescan the object directories on
    // disk first: most of a page's time in a repository with many packs.
    let mut objects = repo.objects.clone();
    objects.refresh_never();
    let mut entries = Vec::with_capacity(options.limit as usize);
    for info in iter.skip(options.skip as usize).take(options.limit as usize) {
      let info = info.map_err(|e| fail("Rev walk error")(e.to_string()))?;
      let commit = info
        .object()
        .map_err(|e| fail("Failed to read commit")(e.to_string()))?;
      let author = commit
        .author()
        .map_err(|e| fail("Failed to read author")(e.to_string()))?;
      let committer = commit
        .committer()
        .map_err(|e| fail("Failed to read committer")(e.to_string()))?;
      let authored = author.time().map(|t| t.seconds).unwrap_or(0);
      let committed_at = committer
        .time()
        .map(|t| t.format_or_unix(gix::date::time::format::ISO8601_STRICT))
        .unwrap_or_default();
      let message = commit.message_raw_sloppy().to_str_lossy().into_owned();
      let (subject, body) = subject_and_body(&message);
      let id = commit.id();
      entries.push(GraphLogEntry {
        hash: id.to_string(),
        short_hash: short_hash(&objects, id.detach(), hex_len),
        author: author.name.to_str_lossy().into_owned(),
        author_email: author.email.to_str_lossy().into_owned(),
        authored_at: authored as f64,
        committer: committer.name.to_str_lossy().into_owned(),
        committer_email: committer.email.to_str_lossy().into_owned(),
        committed_at,
        parent_hashes: info.parent_ids.iter().map(|p| p.to_string()).collect(),
        decoration: decorated.get(&id.detach()).cloned().unwrap_or_default(),
        subject,
        body,
      });
    }
    Ok(entries)
  })
}
