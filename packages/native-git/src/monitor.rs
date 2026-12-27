//! Repository change notifications with gitoxide's filesystem monitor.
//!
//! A monitor watches one checkout's Git metadata: its `HEAD`, the shared refs
//! (loose and packed), operation state and the worktree registry, plus its
//! index file as an extra path. It does not watch the checkout's files: edits
//! that are not staged change nothing a thread's git status reads from refs,
//! and watching every directory of every worktree would cost one inotify watch
//! per directory. `checkout_files.rs` does that, for the few checkouts open on
//! screen.
//!
//! The index is watched as an extra path because the monitor only reports it
//! with checkout coverage. Extra paths are watched through their parent
//! directory, so git replacing the file (`index.lock` renamed over `index`)
//! is seen every time, which a watch on the file itself is not on Linux.
//!
//! Git removes a ref's folder with its last ref (a deleted `feature/x`, a pruned
//! checkpoint). On Linux gitoxide calls that lost coverage, an error, and stops
//! watching until its retry interval (5 s) passes. It is ordinary Git work, so
//! the monitor is registered again right away and the error is kept back; only
//! a loss that several attempts in a row do not cure is reported.
//!
//! One thread services every monitor of the process and calls each monitor's
//! JS callback with what changed. The callback never keeps the event loop alive.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::Status;

/// Longest wait between two service passes, gitoxide's own polling ceiling.
const MAX_WAIT: Duration = Duration::from_millis(250);

/// Wait before registering again after a ref folder went away, so a burst of
/// removals (a thread's checkpoints) costs a few passes, not one per folder.
const RECOVERY_DELAY: Duration = Duration::from_millis(250);

/// Recoveries in a row without a healthy pass before the loss is reported and
/// left to gitoxide's own retry interval.
const MAX_QUICK_RECOVERIES: u32 = 8;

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
  /// Watcher failures in this pass, each with its causes; the monitor retries
  /// on its own. A removed ref folder is recovered at once and not listed.
  pub errors: Vec<String>,
  /// Coverage is degraded and the monitor is still recovering it.
  pub recovery_pending: bool,
}

type ChangeCallback = ThreadsafeFunction<RepositoryChange, (), RepositoryChange, Status, false, true>;

struct Entry {
  path: PathBuf,
  monitor: gix::notify::RepositoryMonitor,
  callback: Arc<ChangeCallback>,
  recovery: Recovery,
}

/// Quick recovery of a monitor whose watched folders changed under it.
#[derive(Default)]
struct Recovery {
  /// When to register the watches again.
  due: Option<Instant>,
  /// Recoveries since the last healthy pass.
  attempts: u32,
}

impl Recovery {
  /// Whether the watches must be registered again now.
  fn take_due(&mut self, now: Instant) -> bool {
    let due = self.due.is_some_and(|at| at <= now);
    if due {
      self.due = None;
    }
    due
  }

  /// Record a pass. True when its errors are only folders that went away and a
  /// quick recovery is scheduled, so there is nothing to report.
  fn absorbs(&mut self, failed: bool, transient: bool, recovering: bool, now: Instant) -> bool {
    if !failed {
      if !recovering {
        self.attempts = 0;
      }
      return false;
    }
    if !transient || self.attempts >= MAX_QUICK_RECOVERIES {
      return false;
    }
    self.attempts += 1;
    self.due = Some(now + RECOVERY_DELAY);
    true
  }
}

/// Pending mutations sent from callers to the monitor thread.
///
/// The monitor thread is the sole owner of the live `entries` map, so
/// `control` is only ever locked for microseconds (pushing an add/remove)
/// and NEVER held across `monitor.service()` or `gix::open()`.
#[derive(Default)]
struct Control {
  adds: Vec<(u32, Entry)>,
  removes: Vec<u32>,
}

struct Service {
  control: Mutex<Control>,
  /// Woken when a monitor is added or removed, so the thread stops an idle wait.
  wake: Condvar,
}

static NEXT_ID: AtomicU32 = AtomicU32::new(1);
static MONITORED_COUNT: AtomicU32 = AtomicU32::new(0);

fn service() -> &'static Arc<Service> {
  static SERVICE: OnceLock<Arc<Service>> = OnceLock::new();
  SERVICE.get_or_init(|| {
    let service = Arc::new(Service {
      control: Mutex::new(Control::default()),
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

fn drain_control(control: &mut Control, entries: &mut HashMap<u32, Entry>) {
  for (id, entry) in control.adds.drain(..) {
    entries.insert(id, entry);
  }
  for id in control.removes.drain(..) {
    entries.remove(&id);
  }
}

fn run(service: &Service) {
  let mut entries: HashMap<u32, Entry> = HashMap::new();
  loop {
    {
      let mut control = service.control.lock().unwrap_or_else(|e| e.into_inner());
      drain_control(&mut control, &mut entries);
      while entries.is_empty() {
        control = service.wake.wait(control).unwrap_or_else(|e| e.into_inner());
        drain_control(&mut control, &mut entries);
      }
    }

    // Service every monitor with NO mutex held: slow filesystems (FUSE/NTFS)
    // cannot block JS-thread `close()`, `monitored_repository_count()`, or
    // new monitor registrations.
    let mut wait = MAX_WAIT;
    let mut due: Vec<(Arc<ChangeCallback>, RepositoryChange)> = Vec::new();
    for entry in entries.values_mut() {
      let path = entry.path.clone();
      if entry.recovery.take_due(Instant::now()) {
        entry.monitor.rescan();
      }
      let outcome = entry.monitor.service(Instant::now(), || Ok(gix::open(&path)?));
      let absorbed = entry.recovery.absorbs(
        !outcome.errors.is_empty(),
        outcome.errors.iter().all(is_folder_change),
        outcome.recovery_pending,
        Instant::now(),
      );
      if let Some(change) = to_change(&outcome, absorbed) {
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

    let mut control = service.control.lock().unwrap_or_else(|e| e.into_inner());
    drain_control(&mut control, &mut entries);
    if !entries.is_empty() && control.adds.is_empty() && control.removes.is_empty() {
      let _ = service
        .wake
        .wait_timeout(control, wait)
        .unwrap_or_else(|e| e.into_inner());
    }
  }
}

/// The error with every cause under it, outermost first: the outer message
/// alone ("filesystem monitoring failed for ...") never says why.
fn error_chain(error: &gix::Error) -> String {
  let mut parts: Vec<String> = Vec::new();
  for cause in error.iter_errors() {
    let text = cause.to_string();
    if parts.last() != Some(&text) {
      parts.push(text);
    }
  }
  parts.join(": ")
}

/// A watched folder was removed or replaced, or was gone by the time it was
/// registered: registering again cures it. Limits, permissions and unreadable
/// repositories are not.
fn is_folder_change(error: &gix::Error) -> bool {
  error.is_conflict() || error.is_not_found()
}

/// What to tell JS about a pass, if anything. `absorbed` errors are left out:
/// their recovery is already scheduled.
fn to_change(outcome: &gix::notify::Outcome, absorbed: bool) -> Option<RepositoryChange> {
  let c = &outcome.changes;
  let change = RepositoryChange {
    references: c.references,
    index: c.index,
    operations: c.operations,
    layout: c.layout,
    configuration: c.configuration,
    errors: if absorbed {
      Vec::new()
    } else {
      outcome.errors.iter().map(error_chain).collect()
    },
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
  closed: AtomicBool,
}

#[napi]
impl RepositoryMonitor {
  /// Stop watching. Idempotent; never waits for disk I/O in the monitor thread.
  #[napi]
  pub fn close(&self) {
    if self.closed.swap(true, Ordering::AcqRel) {
      return;
    }
    MONITORED_COUNT.fetch_sub(1, Ordering::Relaxed);
    let service = service();
    let mut control = service.control.lock().unwrap_or_else(|e| e.into_inner());
    control.removes.push(self.id);
    service.wake.notify_one();
  }
}

fn open_repository_monitor(
  cwd: String,
  on_change: ChangeCallback,
) -> napi::Result<RepositoryMonitor> {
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
  {
    let mut control = service.control.lock().unwrap_or_else(|e| e.into_inner());
    control.adds.push((
      id,
      Entry {
        path,
        monitor,
        callback: Arc::new(on_change),
        recovery: Recovery::default(),
      },
    ));
    MONITORED_COUNT.fetch_add(1, Ordering::Relaxed);
    service.wake.notify_one();
  }
  Ok(RepositoryMonitor {
    id,
    closed: AtomicBool::new(false),
  })
}

/// Watch the checkout at `cwd` (a repository or a linked worktree root) and
/// call `on_change` when its refs, `HEAD`, index, operation state or worktree
/// registry may have changed. The first call comes right away, as gitoxide
/// publishes everything on startup.
#[napi]
pub fn monitor_repository(cwd: String, on_change: ChangeCallback) -> napi::Result<RepositoryMonitor> {
  open_repository_monitor(cwd, on_change)
}

/// Async variant of `monitor_repository`: opens the repository and registers
/// filesystem watches on a background worker thread so slow filesystems never
/// block the JS event loop.
#[napi]
pub async fn monitor_repository_async(
  cwd: String,
  on_change: ChangeCallback,
) -> napi::Result<RepositoryMonitor> {
  open_repository_monitor(cwd, on_change)
}

/// How many monitors are running, for tests and gauges.
#[napi]
pub fn monitored_repository_count() -> u32 {
  MONITORED_COUNT.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_folder_change_is_absorbed_and_recovered_after_the_delay() {
    let now = Instant::now();
    let mut recovery = Recovery::default();
    assert!(recovery.absorbs(true, true, true, now));
    assert!(!recovery.take_due(now));
    assert!(recovery.take_due(now + RECOVERY_DELAY));
    assert!(!recovery.take_due(now + RECOVERY_DELAY));
  }

  #[test]
  fn other_failures_are_reported() {
    let mut recovery = Recovery::default();
    assert!(!recovery.absorbs(true, false, true, Instant::now()));
    assert!(recovery.due.is_none());
  }

  #[test]
  fn a_loss_that_does_not_heal_is_reported() {
    let now = Instant::now();
    let mut recovery = Recovery::default();
    for _ in 0..MAX_QUICK_RECOVERIES {
      assert!(recovery.absorbs(true, true, true, now));
      // Passes still recovering do not count as healthy.
      assert!(!recovery.absorbs(false, true, true, now));
    }
    assert!(!recovery.absorbs(true, true, true, now));
    // A healthy pass starts over.
    assert!(!recovery.absorbs(false, true, false, now));
    assert!(recovery.absorbs(true, true, true, now));
  }
}
