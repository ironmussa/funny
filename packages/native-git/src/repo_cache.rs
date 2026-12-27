use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Maximum number of repositories kept open at once (process-wide).
const CACHE_CAPACITY: usize = 16;

/// After this long a handle is re-opened, to pick up external changes (refs
/// moved by CLI git, new packs after a gc).
const CACHE_TTL: Duration = Duration::from_secs(10);

/// A repository unused for this long is dropped by `release_idle_repositories`
/// (and by every later `with_repo`), which unmaps its pack files. The packs of
/// a large repository are gigabytes of mapped pages that stayed resident while
/// the handle lived.
const DEFAULT_IDLE: Duration = Duration::from_secs(30);

/// Per-call object cache. Without one every `lookup_entry_by_path` re-reads
/// (open + mmap + inflate) the same tree objects from disk — status on a
/// ~3k-file repo opened ~11k loose objects and took >1s.
const OBJECT_CACHE_BYTES: usize = 8 * 1024 * 1024;

struct CachedRepo {
  repo: gix::ThreadSafeRepository,
  opened_at: Instant,
  used_at: Instant,
}

/// One cache for the whole process, not one per libuv worker thread: a
/// per-thread cache kept up to 8 repositories (and their mapped packs) open in
/// every worker, never released by a worker that got no further calls, and
/// `evict_repo` only reached the calling thread's copy.
static REPO_CACHE: LazyLock<Mutex<HashMap<String, CachedRepo>>> =
  LazyLock::new(|| Mutex::new(HashMap::new()));

/// Lock-free mirror of `REPO_CACHE.len()`, so telemetry on the JS thread never
/// waits behind another thread's cache access.
static CACHED_COUNT: AtomicU32 = AtomicU32::new(0);

fn lock_cache() -> MutexGuard<'static, HashMap<String, CachedRepo>> {
  // A panic inside a lock holder leaves the map consistent (every write is
  // a single insert or remove), so a poisoned lock is still usable.
  REPO_CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Remove entries idle for at least `max_idle`, returning them so the caller
/// drops (and unmaps) their pack files *outside* the mutex.
fn take_idle(map: &mut HashMap<String, CachedRepo>, max_idle: Duration) -> Vec<CachedRepo> {
  let expired_keys: Vec<String> = map
    .iter()
    .filter(|(_, entry)| entry.used_at.elapsed() >= max_idle)
    .map(|(key, _)| key.clone())
    .collect();
  let mut evicted = Vec::with_capacity(expired_keys.len());
  for key in expired_keys {
    if let Some(entry) = map.remove(&key) {
      evicted.push(entry);
    }
  }
  CACHED_COUNT.store(map.len() as u32, Ordering::Relaxed);
  evicted
}

fn open_shared(cwd: &str) -> napi::Result<gix::ThreadSafeRepository> {
  gix::open(cwd)
    .map(gix::Repository::into_sync)
    .map_err(|e| napi::Error::from_reason(format!("Failed to open repo: {e}")))
}

/// The shared handle for `cwd`: cached, re-opened after `CACHE_TTL`.
///
/// Disk I/O (`gix::open`) and pack-file unmapping (`Drop`) always happen
/// outside `REPO_CACHE.lock()`, so slow filesystems (FUSE/NTFS) never stall
/// other threads or JS-thread cache maintenance.
fn shared_repo(cwd: &str) -> napi::Result<gix::ThreadSafeRepository> {
  let evicted = {
    let mut map = lock_cache();
    let evicted = take_idle(&mut map, DEFAULT_IDLE);
    if let Some(entry) = map.get_mut(cwd) {
      if entry.opened_at.elapsed() < CACHE_TTL {
        entry.used_at = Instant::now();
        let repo = entry.repo.clone();
        drop(map);
        drop(evicted);
        return Ok(repo);
      }
    }
    evicted
  };
  drop(evicted);

  // Open on disk without holding the global cache lock.
  let repo = open_shared(cwd)?;
  let now = Instant::now();
  let displaced = {
    let mut map = lock_cache();
    let mut displaced = Vec::new();
    if !map.contains_key(cwd) && map.len() >= CACHE_CAPACITY {
      if let Some(oldest_key) = map
        .iter()
        .min_by_key(|(_, entry)| entry.used_at)
        .map(|(key, _)| key.clone())
      {
        if let Some(old) = map.remove(&oldest_key) {
          displaced.push(old);
        }
      }
    }
    if let Some(previous) = map.insert(
      cwd.to_string(),
      CachedRepo {
        repo: repo.clone(),
        opened_at: now,
        used_at: now,
      },
    ) {
      displaced.push(previous);
    }
    CACHED_COUNT.store(map.len() as u32, Ordering::Relaxed);
    displaced
  };
  drop(displaced);
  Ok(repo)
}

/// Execute a closure with a `gix::Repository` handle for `cwd`.
///
/// The shared handle (config, refs, the object store and its mapped packs) is
/// cached process-wide; each call gets its own thread-local view with an
/// object cache. The cache lock is not held while `f` runs, so calls may nest.
pub(crate) fn with_repo<T>(
  cwd: &str,
  f: impl FnOnce(&gix::Repository) -> napi::Result<T>,
) -> napi::Result<T> {
  let mut repo = shared_repo(cwd)?.to_thread_local();
  repo.object_cache_size(OBJECT_CACHE_BYTES);
  f(&repo)
}

/// Drop the cached handle of `cwd`.
///
/// Call after write operations (e.g. `reset_soft`) so the next read opens a
/// fresh handle that sees the updated refs.
pub(crate) fn evict_repo(cwd: &str) {
  let removed = {
    let mut map = lock_cache();
    let removed = map.remove(cwd);
    CACHED_COUNT.store(map.len() as u32, Ordering::Relaxed);
    removed
  };
  drop(removed);
}

/// Drop every cached repository unused for `max_idle_ms` (default 30 s), so
/// its pack files are unmapped once no call is using it. Returns how many were
/// dropped. The runner calls it on a timer: a repository nobody asks about
/// again would otherwise stay mapped until the next call reached the cache.
#[napi]
pub fn release_idle_repositories(max_idle_ms: Option<u32>) -> u32 {
  let max_idle = max_idle_ms
    .map(|ms| Duration::from_millis(u64::from(ms)))
    .unwrap_or(DEFAULT_IDLE);
  let evicted = {
    let mut map = lock_cache();
    take_idle(&mut map, max_idle)
  };
  let count = evicted.len() as u32;
  drop(evicted);
  count
}

/// Number of repositories the cache holds open.
#[napi]
pub fn cached_repository_count() -> u32 {
  CACHED_COUNT.load(Ordering::Relaxed)
}
