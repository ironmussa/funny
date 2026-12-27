//! Notifications for the files of one checkout, for the few checkouts a user
//! has open on screen.
//!
//! `monitor.rs` watches Git metadata only, which is cheap enough for every
//! checkout. Seeing an edit that is not staged needs one inotify watch per
//! folder on Linux, so this monitor is separate, bounded and short-lived. It
//! uses gitoxide's ignore-aware coverage: folders Git ignores are not watched.
//! Single ignored files inside a watched folder are, so each path is checked
//! here before anything is reported.
//!
//! Every monitor has its own thread: the first pass walks the whole checkout,
//! and must hold up neither the shared metadata monitor nor `close()`, which
//! runs on the JS thread.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use gix::bstr::{BStr, ByteSlice};
use gix::index::entry::Mode;
use gix::notify::{plumbing::PathKind, PathChange, Scope};
use gix::worktree::stack::state::ignore::Source as IgnoreSource;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::Status;

/// Shortest and longest time between two passes.
const MIN_WAIT: Duration = Duration::from_millis(100);
const MAX_WAIT: Duration = Duration::from_millis(250);

/// What happened to the watched files.
#[napi(object)]
#[derive(Debug, Clone, Default)]
pub struct CheckoutFilesChange {
  /// Files that Git does not ignore may have changed.
  pub changed: bool,
  /// Why the monitor ended by itself; it reports nothing after this.
  pub stopped: Option<String>,
}

type FilesCallback =
  ThreadsafeFunction<CheckoutFilesChange, (), CheckoutFilesChange, Status, false, true>;

static RUNNING: AtomicU32 = AtomicU32::new(0);

/// A running files monitor; `close()` stops it. Dropping it without `close()`
/// keeps it running until the process ends.
#[napi]
pub struct CheckoutFilesMonitor {
  closed: Arc<AtomicBool>,
  thread: thread::Thread,
}

#[napi]
impl CheckoutFilesMonitor {
  /// Stop watching. Idempotent; never waits for the monitor's thread.
  #[napi]
  pub fn close(&self) {
    self.closed.store(true, Ordering::Release);
    self.thread.unpark();
  }
}

fn open_checkout_files_monitor(
  cwd: String,
  max_directories: u32,
  on_change: FilesCallback,
) -> napi::Result<CheckoutFilesMonitor> {
  let path = PathBuf::from(&cwd);
  let repo = gix::open(&path)
    .map_err(|e| napi::Error::from_reason(format!("Failed to open repo: {e}")))?;
  let index = repo
    .index_or_empty()
    .map_err(|e| napi::Error::from_reason(format!("Failed to open index: {e}")))?;
  let tracked = tracked_directories(index.entries().iter().map(|e| e.path(&index)));
  if tracked > max_directories as usize {
    return Err(napi::Error::from_reason(too_many(tracked, max_directories)));
  }
  let monitor = repo
    .monitor(gix::notify::Options {
      metadata: false,
      ..Default::default()
    })
    .map_err(|e| napi::Error::from_reason(format!("Failed to monitor files: {e}")))?;

  let closed = Arc::new(AtomicBool::new(false));
  let stop = Arc::clone(&closed);
  let handle = thread::Builder::new()
    .name("native-git-files".into())
    .spawn(move || {
      RUNNING.fetch_add(1, Ordering::Relaxed);
      let reason = watch(&path, monitor, max_directories, &stop, &on_change);
      RUNNING.fetch_sub(1, Ordering::Relaxed);
      if let Some(reason) = reason {
        let change = CheckoutFilesChange {
          changed: false,
          stopped: Some(reason),
        };
        on_change.call(change, ThreadsafeFunctionCallMode::NonBlocking);
      }
    })
    .map_err(|e| napi::Error::from_reason(format!("Failed to start the files monitor: {e}")))?;
  Ok(CheckoutFilesMonitor {
    closed,
    thread: handle.thread().clone(),
  })
}

/// Call `on_change` when a file of the checkout at `cwd` that Git does not
/// ignore may have changed. Fails when its tracked files are in more than
/// `max_directories` folders; the monitor ends by itself (`stopped`) when the
/// folders it had to watch turn out to be more, or cannot be watched.
#[napi]
pub fn monitor_checkout_files(
  cwd: String,
  max_directories: u32,
  on_change: FilesCallback,
) -> napi::Result<CheckoutFilesMonitor> {
  open_checkout_files_monitor(cwd, max_directories, on_change)
}

/// Async variant of `monitor_checkout_files`: opens the repository, reads its
/// index, and creates the filesystem watcher on a background worker thread so
/// slow filesystems never block the JS event loop.
#[napi]
pub async fn monitor_checkout_files_async(
  cwd: String,
  max_directories: u32,
  on_change: FilesCallback,
) -> napi::Result<CheckoutFilesMonitor> {
  open_checkout_files_monitor(cwd, max_directories, on_change)
}

/// How many files monitors are running, for tests and gauges.
#[napi]
pub fn monitored_checkout_files_count() -> u32 {
  RUNNING.load(Ordering::Relaxed)
}

/// Service the monitor until it is closed (`None`) or has to end (why).
fn watch(
  path: &Path,
  mut monitor: gix::notify::RepositoryMonitor,
  max_directories: u32,
  closed: &AtomicBool,
  on_change: &FilesCallback,
) -> Option<String> {
  // gitoxide publishes the whole checkout once it is watched: not a change.
  let mut started = false;
  let mut directories: usize = 0;
  while !closed.load(Ordering::Acquire) {
    let outcome = monitor.service(Instant::now(), || Ok(gix::open(path)?));
    directories =
      (directories + outcome.statistics.added).saturating_sub(outcome.statistics.removed);
    if directories > max_directories as usize {
      return Some(too_many(directories, max_directories));
    }
    if let Some(error) = outcome.errors.first() {
      // A folder that went away under the monitor is registered again by it.
      if !(error.is_conflict() || error.is_not_found()) {
        return Some(error.to_string());
      }
    }
    if let Some(scope) = outcome.changes.worktree {
      if !started {
        started = true;
      } else if is_relevant(path, &scope) && !closed.load(Ordering::Acquire) {
        let change = CheckoutFilesChange {
          changed: true,
          stopped: None,
        };
        on_change.call(change, ThreadsafeFunctionCallMode::NonBlocking);
      }
    }
    let wait = monitor.next_timeout(Instant::now()).unwrap_or(MAX_WAIT);
    thread::park_timeout(wait.clamp(MIN_WAIT, MAX_WAIT));
  }
  None
}

/// Whether any of the paths matters to `git status`: tracked, or not ignored.
/// When that cannot be told, it is.
fn is_relevant(checkout: &Path, scope: &Scope) -> bool {
  match scope {
    Scope::All => true,
    Scope::Paths(paths) => any_unignored(checkout, paths).unwrap_or(true),
  }
}

fn any_unignored(checkout: &Path, paths: &[PathChange]) -> Option<bool> {
  let repo = gix::open(checkout).ok()?;
  let index = repo.index_or_empty().ok()?;
  let mut excludes = repo
    .excludes(&index, None, IgnoreSource::WorktreeThenIdMappingIfNotSkipped)
    .ok()?;
  for change in paths {
    let path: &BStr = change.path.as_bstr();
    let is_directory = matches!(change.path_kind, PathKind::Directory)
      || path.to_path().is_ok_and(|p| checkout.join(p).is_dir());
    let mode = is_directory.then_some(Mode::DIR);
    let ignored = excludes.at_entry(path, mode).ok()?.is_excluded();
    if !ignored || index.entry_by_path(path).is_some() {
      return Some(true);
    }
  }
  Some(false)
}

/// How many folders hold the index's paths, the root and parents included.
/// The paths come sorted, so a folder new to its predecessor is counted once.
fn tracked_directories<'a>(paths: impl Iterator<Item = &'a BStr>) -> usize {
  let mut count = 1;
  let mut previous: Vec<&[u8]> = Vec::new();
  for path in paths {
    let mut parts: Vec<&[u8]> = path.split(|b| *b == b'/').collect();
    parts.pop();
    let shared = parts.iter().zip(&previous).take_while(|(a, b)| a == b).count();
    count += parts.len() - shared;
    previous = parts;
  }
  count
}

fn too_many(directories: usize, max: u32) -> String {
  format!("{directories} folders to watch, more than {max}")
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn counts_each_folder_once() {
    let paths = ["a.txt", "src/a/x.rs", "src/a/y.rs", "src/b/deep/z.rs", "test/t.rs"];
    // root, src, src/a, src/b, src/b/deep, test
    assert_eq!(tracked_directories(paths.iter().map(|p| p.as_bytes().as_bstr())), 6);
    assert_eq!(tracked_directories(std::iter::empty()), 1);
  }
}
