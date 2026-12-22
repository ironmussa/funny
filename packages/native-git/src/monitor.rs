//! Repository change notifications with gitoxide's filesystem monitor.
//!
//! A monitor watches one checkout's Git metadata: its `HEAD`, the shared refs
//! (loose and packed), operation state and the worktree registry, plus its
//! index file as an extra path. It does not watch the checkout's files: edits
//! that are not staged change nothing a thread's git status reads from refs,
//! and watching every directory of every worktree would cost one inotify watch
//! per directory.
//!
//! The index is watched as an extra path because the monitor only reports it
//! with checkout coverage. Extra paths are watched through their parent
//! directory, so git replacing the file (`index.lock` renamed over `index`)
//! is seen every time, which a watch on the file itself is not on Linux.
//!
//! One thread services every monitor of the process and calls each monitor's
//! JS callback with what changed. The callback never keeps the event loop alive.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::Status;

/// Longest wait between two service passes, gitoxide's own polling ceiling.
const MAX_WAIT: Duration = Duration::from_millis(250);

/// What may have changed in a checkout since the previous notification.
#[napi(object)]
#[derive(Debug, Clone, Default)]
pub struct RepositoryChange {
  /// `HEAD` or a reference (loose or packed) may have changed.
  pub references: bool,
  /// The checkout's index may have changed (staging, commit, checkout).
  pub index: bool,
  /// Operation state (rebase, merge, cherry-pick) may have changed.
  pub operations: bool,
  /// The repository layout or its linked-worktree registry may have changed.
  pub layout: bool,
  /// Configuration may have changed.
  pub configuration: bool,
  /// Watcher failures in this pass; the monitor retries on its own.
  pub errors: Vec<String>,
  /// Coverage is degraded and the monitor is still recovering it.
  pub recovery_pending: bool,
}

type ChangeCallback = ThreadsafeFunction<RepositoryChange, (), RepositoryChange, Status, false, true>;

struct Entry {
  path: PathBuf,
  monitor: gix::notify::RepositoryMonitor,
  callback: Arc<ChangeCallback>,
}

#[derive(Default)]
struct Registry {
  entries: HashMap<u32, Entry>,
}

struct Service {
  registry: Mutex<Registry>,
  /// Woken when a monitor is added, so the thread stops an idle wait.
  wake: Condvar,
}

static NEXT_ID: AtomicU32 = AtomicU32::new(1);

fn service() -> &'static Arc<Service> {
  static SERVICE: OnceLock<Arc<Service>> = OnceLock::new();
  SERVICE.get_or_init(|| {
    let service = Arc::new(Service {
      registry: Mutex::new(Registry::default()),
      wake: Condvar::new(),
    });
    let worker = Arc::clone(&service);
    thread::Builder::new()
      .name("native-git-monitor".into())
      .spawn(move || run(&worker))
      .expect("spawn the repository monitor thread");
    service
  })
}

fn run(service: &Service) {
  let mut registry = service.registry.lock().unwrap_or_else(|e| e.into_inner());
  loop {
    let mut wait = MAX_WAIT;
    let mut due: Vec<(Arc<ChangeCallback>, RepositoryChange)> = Vec::new();
    for entry in registry.entries.values_mut() {
      let path = entry.path.clone();
      let outcome = entry.monitor.service(Instant::now(), || Ok(gix::open(&path)?));
      if let Some(change) = to_change(&outcome) {
        due.push((Arc::clone(&entry.callback), change));
      }
      if let Some(next) = entry.monitor.next_timeout(Instant::now()) {
        wait = wait.min(next);
      }
    }
    // Calls are queued on the JS thread and never block here.
    for (callback, change) in due {
      callback.call(change, ThreadsafeFunctionCallMode::NonBlocking);
    }
    registry = if registry.entries.is_empty() {
      service.wake.wait(registry).unwrap_or_else(|e| e.into_inner())
    } else {
      service
        .wake
        .wait_timeout(registry, wait)
        .unwrap_or_else(|e| e.into_inner())
        .0
    };
  }
}

fn to_change(outcome: &gix::notify::Outcome) -> Option<RepositoryChange> {
  let c = &outcome.changes;
  let change = RepositoryChange {
    references: c.references,
    index: c.index,
    operations: c.operations,
    layout: c.layout,
    configuration: c.configuration,
    errors: outcome.errors.iter().map(|e| e.to_string()).collect(),
    recovery_pending: outcome.recovery_pending,
  };
  let any = change.references
    || change.index
    || change.operations
    || change.layout
    || change.configuration
    || !change.errors.is_empty();
  any.then_some(change)
}

/// A running monitor; `close()` stops it. Dropping it without `close()` keeps
/// it running until the process ends.
#[napi]
pub struct RepositoryMonitor {
  id: u32,
}

#[napi]
impl RepositoryMonitor {
  /// Stop watching. Idempotent.
  #[napi]
  pub fn close(&self) {
    let mut registry = service().registry.lock().unwrap_or_else(|e| e.into_inner());
    registry.entries.remove(&self.id);
  }
}

/// Watch the checkout at `cwd` (a repository or a linked worktree root) and
/// call `on_change` when its refs, `HEAD`, index, operation state or worktree
/// registry may have changed. The first call comes right away, as gitoxide
/// publishes everything on startup.
#[napi]
pub fn monitor_repository(cwd: String, on_change: ChangeCallback) -> napi::Result<RepositoryMonitor> {
  let path = PathBuf::from(&cwd);
  let repo = gix::open(&path)
    .map_err(|e| napi::Error::from_reason(format!("Failed to open repo: {e}")))?;
  let mut options = gix::notify::Options::default();
  options.worktree_coverage = None;
  options.additional_paths.push(gix::notify::InvalidationPath {
    path: repo.index_path(),
    changes: gix::notify::Changes {
      index: true,
      ..Default::default()
    },
  });
  let monitor = repo
    .monitor(options)
    .map_err(|e| napi::Error::from_reason(format!("Failed to monitor repo: {e}")))?;

  let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
  let service = service();
  let mut registry = service.registry.lock().unwrap_or_else(|e| e.into_inner());
  registry.entries.insert(
    id,
    Entry {
      path,
      monitor,
      callback: Arc::new(on_change),
    },
  );
  service.wake.notify_one();
  Ok(RepositoryMonitor { id })
}

/// How many monitors are running, for tests and gauges.
#[napi]
pub fn monitored_repository_count() -> u32 {
  let registry = service().registry.lock().unwrap_or_else(|e| e.into_inner());
  registry.entries.len() as u32
}
