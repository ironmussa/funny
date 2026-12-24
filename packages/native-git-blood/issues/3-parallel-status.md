**Version**
`blood 0.0.22 (#22a8a91f, store vintage #97d9c993)`. Also in 0.0.21 and on `dev` at 58e81a76.

**Platform**
Linux x86_64

**Minimal reproduction**
`src/main.blood`:

```blood
namespace repro

pub fn main() needs { std.sys.Host } fails { git.Error, std.sys.IoError } {
    let repo = git.open(std.os.args()[0])?
    let t0 = std.sys.Clock.now()
    let entries = git.status.status(repo, git.status.Options {})?
    let t1 = std.sys.Clock.now()
    for e in entries { std.sys.Stdio.write_out("${e.xy()} ${e.path}\n")? }
    std.sys.Stdio.write_out("${entries.len()} entries, ${(t1 - t0) / 1000} us\n")?
}
```

<details><summary><code>package.blood</code></summary>

```blood
Package {
    name: "repro"
    src: "src"
    entry: "repro.main"
    caps: [.Fs, .Net, .Process, .Env, .Stdio, .Tty, .Clock, .Random, .Db, .Scheduler]
    deps: [Dep { name: "git", source: .Blood, caps: [.Env, .Fs], allow_ffi: true }]
    grants: [
        Grant { via: ["git", "walk"], caps: [.Env, .Fs], allow_ffi: true }
        Grant {
            via: ["git", "diff"]
            allow_ffi: true
            allow_callbacks: [
                "blood_diff_abi_version", "blood_diff_lines", "blood_diff_patch", "blood_diff_unified",
                "blood_differ_free", "blood_differ_lines", "blood_differ_new", "blood_differ_unified",
                "blood_edit_find", "blood_edit_replace",
            ]
        }
    ]
}
```

</details>

**Command**

```sh
git clone https://github.com/anomalyco/blood blood-src   # 99aca1a9: 7,346 tracked files
blood pkg lock && blood build repro.main -o repro
./repro blood-src
```

**Expected vs actual**

- Expected: the scan of a clean worktree uses the cores the machine has.
- Actual: `git.status.status` (`pkg/git/status.blood`) lists and `lstat`s every folder on one core, which takes 55-64 ms here.

**Possible change**

A second function, `status_par`, which needs `std.tasks.Tasks`. `status` keeps its signature and its answer, so nothing changes for its callers.

- The caller scans from the root and puts large folders aside. Workers scan those with `par_map_dynamic`, one round per level.
- Sibling folders share one task, because each task clones the ignore rules. One task per folder was slower (13 against 11 ms).
- With one worker it calls `status`.

Medians of 60 calls on 4 cores, files already in the page cache:

| Worktree                     | `status` | `status_par` |
| ---------------------------- | -------- | ------------ |
| this repository, 7,346 files | 53-61 ms | 25-26 ms     |
| another one, 6,941 files     | 26-27 ms | 13 ms        |

With `BLOOD_THREADS` at 1, 2 and 4, `status_par` takes 55, 34 and 25 ms here.

It gives the same entries in the same order as `status` on a worktree with 120 changes. `blood test pkg/git/` passes with the diff, including one new test: 105 on v0.0.22. Only Linux x86_64 was tried.

<details><summary>Diff against v0.0.22</summary>

```diff
diff --git a/pkg/git/git_tests.blood b/pkg/git/git_tests.blood
index 2f359c5..b79b937 100644
--- a/pkg/git/git_tests.blood
+++ b/pkg/git/git_tests.blood
@@ -2288,3 +2288,52 @@ test "diff_tree_to_index compares raw tree bytes and tolerates unsorted trees" {
         }
     }
 }
+
+test "git.status_par gives git.status's answer for folders above and below the split size" {
+    provide { std.sys.SystemEnv, std.sys.SystemFs, std.sys.SystemProcess, std.sys.SystemStdio, std.tasks.PoolTasks } {
+        let tmp: std.r#test.TempDir = std.r#test.TempDir.with_prefix("blood-git-status-par")?
+        defer try { std.r#test.TempDir.close(move tmp)? } catch { std.sys.IoError { .. } => () }
+        let dir: str = std.path.join(tmp.path(), "repo")
+        std.sys.Fs.make_dir_all(dir)?
+        let _ = git_ok(dir, ["init", "-q", "-b", "main"])?
+        write_rel(dir, ".gitignore", "*.log\nout/\n")?
+        // `a/` is large and nested; `a-b/` sorts beside it; `s*/` are many small folders.
+        for i in 0u64..40u64 {
+            write_rel(dir, "a/f${i}.txt", "v1\n")?
+            write_rel(dir, "a/deep/d${i % 8u64}/f${i}.txt", "v1\n")?
+            write_rel(dir, "a-b/f${i}.txt", "v1\n")?
+            write_rel(dir, "s${i}/x.txt", "v1\n")?
+        }
+        write_rel(dir, "a/deep/.gitignore", "*.tmp\n!keep.log\n")?
+        let _ = git_ok(dir, ["add", "-A"])?
+        let _ = git_ok_dated(dir, ["commit", "-q", "-m", "base"], "1700020000 +0000")?
+
+        write_rel(dir, "a/f3.txt", "v22\n")?
+        write_rel(dir, "a/deep/d1/f1.txt", "v22\n")?
+        write_rel(dir, "a/deep/d1/keep.log", "a nested rule brings it back\n")?
+        write_rel(dir, "a/deep/d2/n.tmp", "ignored by the nested file\n")?
+        write_rel(dir, "a-b/n.tmp", "the nested file does not reach here\n")?
+        write_rel(dir, "a-b/n.log", "ignored\n")?
+        write_rel(dir, "s5/out/o", "ignored folder\n")?
+        write_rel(dir, "s6/new/y", "new folder\n")?
+        std.sys.Fs.remove(std.path.join(dir, "s7/x.txt"))?
+        std.sys.Fs.remove(std.path.join(dir, "a/deep/d3/f3.txt"))?
+        write_rel(dir, "s8/x.txt", "staged\n")?
+        let _ = git_ok(dir, ["add", "s8/x.txt"])?
+        write_rel(dir, "s8/x.txt", "staged, then changed\n")?
+
+        let repo: Repo = open(dir)?
+        for options in [
+            git.status.Options.default(),
+            git.status.Options { recurse_untracked_dirs: false },
+            git.status.Options { include_ignored: true },
+            git.status.Options { include_untracked: false },
+        ] {
+            assert git.status.status_par(repo, options)? == git.status.status(repo, options)?
+        }
+        let got: Vec<git.status.Entry> = git.status.status_par(repo, git.status.Options.default())?
+        let want: Vec<str> = non_empty_lines(git_ok(dir, ["status", "--porcelain=v1", "-uall"])?.stdout)
+        assert got.len() == want.len() && got.len() == 8
+        for i in 0u64..got.len() { assert "${got[i].xy()} ${got[i].path}" == want[i] }
+    }
+}
diff --git a/pkg/git/package.blood b/pkg/git/package.blood
index 13df47a..fc6d0c6 100644
--- a/pkg/git/package.blood
+++ b/pkg/git/package.blood
@@ -12,5 +12,5 @@ Package {
     src: "."
     caps: [.Env, .Fs]
     deps: [Dep { name: "diff", caps: [], allow_ffi: true }, Dep { name: "walk", caps: [.Env, .Fs], allow_ffi: true }]
-    test_caps: [.Env, .Fs, .Process, .Stdio]
+    test_caps: [.Env, .Fs, .Process, .Stdio, .Scheduler]
 }
\ No newline at end of file
diff --git a/pkg/git/status.blood b/pkg/git/status.blood
index d5601fc..7adb22e 100644
--- a/pkg/git/status.blood
+++ b/pkg/git/status.blood
@@ -177,12 +177,15 @@ priv fn record_wt_change(
     }
 }
 
-/// Computes the full working-tree status for `repo` (staged, unstaged, unmerged conflicts,
-/// untracked, and optionally ignored), sorted in `git status --porcelain=v1` order.
-pub fn status(
-    repo: git.Repo, options: Options,
-) -> Vec<Entry> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
-    if repo.bare { return [] }
+/// The index and what it already says: conflicts and staged changes.
+priv struct Tracked {
+    ix: git.index.Index
+    entries: std.Map<str, Entry>
+    conflict_masks: std.Map<str, u8>
+    has_conflicts: bool
+}
+
+priv fn read_tracked(repo: git.Repo) -> Tracked needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     let store: git.object.Store = git.object.Store.open(repo)?
     let head_tree: Option<git.Oid> = match git.refs.resolve_head_fmt(repo, store.format)? {
         .Some(hid) => .Some(store.peel_to_tree(hid)?),
@@ -206,7 +209,6 @@ pub fn status(
     }
 
     let entries: std.Map<str, Entry> = std.Map.new()
-    let extra: Vec<Entry> = []
     let conflict_masks: std.Map<str, u8> = std.Map.new()
     let has_conflicts: bool = ix.has_conflicts()
 
@@ -243,36 +245,49 @@ pub fn status(
         })
     }
 
-    // 3 + 4. Index vs worktree + untracked/ignored scan
-    if ix.is_sorted() && (options.include_untracked || options.include_ignored) {
-        let index_mtime_s: i64 = try {
-            std.sys.Fs.stat(repo.index_path())?.modified.ns / 1_000_000_000i64
-        } catch { std.sys.IoError { .. } => 0i64 }
-        let ig: walk.Ignore = walk.Ignore.empty()
-        if options.respect_ignore {
-            load_exclude_file(repo.common_dir, mut ig)?
-        }
-        let rel_buf: std.bytes.Bytes = std.bytes.Bytes.with_capacity(256u64)
-        let abs_scratch: str = std.text.with_capacity(repo.root.len() + 256u64)
-        scan_worktree_dir(
-            repo.root, "", ix, 0u64, ix.len(), index_mtime_s,
-            mut ig, false, options, 0u64, has_conflicts, conflict_masks,
-            mut rel_buf, mut abs_scratch, mut entries, mut extra,
-        )?
-    } else {
-        let unstaged: Vec<git.diff.FileDiff> = git.diff.diff_index_to_worktree(repo, ix, git.diff.TreeDiffOptions.default())?
-        for fd in unstaged {
-            record_wt_change(fd.path, wt_state_from_delta(fd.kind), has_conflicts, conflict_masks, mut entries)
-        }
-        if options.include_untracked || options.include_ignored {
-            let ig: walk.Ignore = walk.Ignore.empty()
-            if options.respect_ignore {
-                load_exclude_file(repo.common_dir, mut ig)?
-            }
-            walk_untracked_fallback(repo.root, "", ix, mut ig, false, options, 0u64, mut extra)?
-        }
+    Tracked { ix: move ix, entries: move entries, conflict_masks: move conflict_masks, has_conflicts }
+}
+
+/// The index file's own modification time in seconds, for the racy-git check; `0` when unreadable.
+priv fn index_mtime_seconds(repo: git.Repo) -> i64 needs { std.sys.Fs } {
+    try { std.sys.Fs.stat(repo.index_path())?.modified.ns / 1_000_000_000i64 } catch { std.sys.IoError { .. } => 0i64 }
+}
+
+priv fn root_ignore(repo: git.Repo, options: Options) -> walk.Ignore needs { std.sys.Fs } fails { std.sys.IoError } {
+    let ig: walk.Ignore = walk.Ignore.empty()
+    if options.respect_ignore { load_exclude_file(repo.common_dir, mut ig)? }
+    ig
+}
+
+/// The two-pass comparison for an index that is not sorted or a scan without untracked files.
+priv fn scan_unsorted(
+    repo: git.Repo, options: Options, mut t: Tracked, mut extra: Vec<Entry>,
+) needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let unstaged: Vec<git.diff.FileDiff> = git.diff.diff_index_to_worktree(repo, t.ix, git.diff.TreeDiffOptions.default())?
+    for fd in unstaged {
+        record_wt_change(fd.path, wt_state_from_delta(fd.kind), t.has_conflicts, t.conflict_masks, mut t.entries)
+    }
+    if options.include_untracked || options.include_ignored {
+        let ig: walk.Ignore = root_ignore(repo, options)?
+        walk_untracked_fallback(repo.root, "", t.ix, mut ig, false, options, 0u64, mut extra)?
     }
+}
+
+priv fn scan_root(
+    repo: git.Repo, options: Options, index_mtime_s: i64, mut t: Tracked, mut extra: Vec<Entry>, mut later: Later,
+) needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let ig: walk.Ignore = root_ignore(repo, options)?
+    let rel_buf: std.bytes.Bytes = std.bytes.Bytes.with_capacity(256u64)
+    let abs_scratch: str = std.text.with_capacity(repo.root.len() + 256u64)
+    scan_worktree_dir(
+        repo.root, "", t.ix, 0u64, t.ix.len(), index_mtime_s,
+        mut ig, false, options, 0u64, t.has_conflicts, t.conflict_masks,
+        mut rel_buf, mut abs_scratch, mut t.entries, mut extra, mut later,
+    )?
+}
 
+/// Tracked changes and `extra` in one list, in porcelain order.
+priv fn sorted_entries(entries: std.Map<str, Entry>, move extra: Vec<Entry>) -> Vec<Entry> {
     let out: Vec<Entry> = move extra
     for k in entries.keys() {
         if entries.get_cloned(k) is .Some(se) { out.push(se) }
@@ -286,6 +301,130 @@ pub fn status(
     out
 }
 
+/// Computes the full working-tree status for `repo` (staged, unstaged, unmerged conflicts,
+/// untracked, and optionally ignored), sorted in `git status --porcelain=v1` order.
+pub fn status(
+    repo: git.Repo, options: Options,
+) -> Vec<Entry> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    if repo.bare { return [] }
+    let t: Tracked = read_tracked(repo)?
+    let extra: Vec<Entry> = []
+    if t.ix.is_sorted() && (options.include_untracked || options.include_ignored) {
+        scan_root(repo, options, index_mtime_seconds(repo), mut t, mut extra, mut Later.never())?
+    } else {
+        scan_unsorted(repo, options, mut t, mut extra)?
+    }
+    sorted_entries(t.entries, move extra)
+}
+
+/// The tracked folders [[scan_worktree_dir]] met and, when `put_aside`, left for other workers.
+priv struct Later {
+    put_aside: bool
+    /// Tracked files a [[LaterDirs]] gathers before the next one starts.
+    max_files: u64
+    dirs: Vec<LaterDirs>
+}
+
+/// Neighbouring folders of one parent, so they start from the same ignore rules.
+priv struct LaterDirs {
+    ig: walk.Ignore
+    depth: u64
+    files: u64
+    dirs: Vec<LaterDir>
+}
+
+priv struct LaterDir {
+    abs_dir: str
+    rel_dir: str
+    lo: u64
+    hi: u64
+    ignored: bool
+}
+
+priv fn Later.never() -> Later { Later { put_aside: false, max_files: 0u64, dirs: [] } }
+
+/// What one worker found, or why it stopped.
+priv struct Found {
+    changed: Vec<Entry>
+    extra: Vec<Entry>
+    /// Folders below this one still to scan.
+    dirs: Vec<LaterDirs>
+    git_error: Option<git.Error>
+    io_error: Option<std.sys.IoError>
+}
+
+/// Scans a group whole when it has at most `max_files` tracked files, else only its folders' own files.
+priv fn scan_later(
+    group: LaterDirs, max_files: u64, ix: git.index.Index, index_mtime_s: i64, options: Options,
+    has_conflicts: bool, conflict_masks: std.Map<str, u8>,
+) -> Found needs { std.sys.Fs } {
+    let entries: std.Map<str, Entry> = std.Map.new()
+    let extra: Vec<Entry> = []
+    let ig: walk.Ignore = group.ig.clone()
+    let rel_buf: std.bytes.Bytes = std.bytes.Bytes.with_capacity(256u64)
+    let abs_scratch: str = std.text.with_capacity(256u64)
+    let later = Later { put_aside: group.files > max_files, max_files, dirs: [] }
+    let git_error: Option<git.Error> = .None
+    let io_error: Option<std.sys.IoError> = .None
+    try {
+        for d in group.dirs {
+            scan_worktree_dir(
+                d.abs_dir, d.rel_dir, ix, d.lo, d.hi, index_mtime_s,
+                mut ig, d.ignored, options, group.depth, has_conflicts, conflict_masks,
+                mut rel_buf, mut abs_scratch, mut entries, mut extra, mut later,
+            )?
+        }
+    } catch {
+        std.sys.IoError { path, kind } => io_error = .Some(std.sys.IoError { path, kind }),
+        e => git_error = .Some(e),
+    }
+    let changed: Vec<Entry> = []
+    for k in entries.keys() {
+        if entries.get_cloned(k) is .Some(e) { changed.push(e) }
+    }
+    Found { changed: move changed, extra: move extra, dirs: later.dirs, git_error: move git_error, io_error: move io_error }
+}
+
+/// Tasks per worker: enough that one slow folder does not leave the others idle.
+priv const LATER_PER_WORKER: u64 = 16u64
+
+/// [[status]] with the worktree scanned by several `Tasks` workers. Same answer in the same order.
+pub fn status_par(
+    repo: git.Repo, options: Options,
+) -> Vec<Entry> needs { std.sys.Fs, std.tasks.Tasks } fails { git.Error, std.sys.IoError } {
+    let width: u64 = std.tasks.Tasks.width()
+    if repo.bare || width <= 1u64 { return status(repo, options)? }
+    let t: Tracked = read_tracked(repo)?
+    let extra: Vec<Entry> = []
+    if !t.ix.is_sorted() || !(options.include_untracked || options.include_ignored) {
+        scan_unsorted(repo, options, mut t, mut extra)?
+        return sorted_entries(t.entries, move extra)
+    }
+    let mtime: i64 = index_mtime_seconds(repo)
+    let max_files: u64 = t.ix.len() / (width * LATER_PER_WORKER) + 1u64
+    let later = Later { put_aside: true, max_files, dirs: [] }
+    scan_root(repo, options, mtime, mut t, mut extra, mut later)?
+    let ix: git.index.Index = t.ix
+    let masks: std.Map<str, u8> = t.conflict_masks
+    let conflicts: bool = t.has_conflicts
+    let dirs: Vec<LaterDirs> = later.dirs
+    // One round per level of large folders: every round scans the folders the last one put aside.
+    while !dirs.is_empty() {
+        let found: Vec<Found> = std.tasks.par_map_dynamic(dirs.view_of(), 1u64, |group: LaterDirs| -> Found {
+            scan_later(group, max_files, ix, mtime, options, conflicts, masks)
+        })
+        dirs = []
+        for f in move found {
+            if f.io_error is .Some(e) { fail e }
+            if f.git_error is .Some(e) { fail e }
+            for e in f.changed { record_wt_change(e.path, e.worktree, conflicts, masks, mut t.entries) }
+            for e in f.extra { extra.push(e.clone()) }
+            for d in f.dirs { dirs.push(d.clone()) }
+        }
+    }
+    sorted_entries(t.entries, move extra)
+}
+
 /// Loads `<common_dir>/info/exclude` into `ig` at `walk.Tier.Exclude` if present.
 priv fn load_exclude_file(common_dir: str, mut ig: walk.Ignore) needs { std.sys.Fs } fails { std.sys.IoError } {
     let flavor: std.path.PathFlavor = std.path.host_flavor()
@@ -450,6 +589,7 @@ priv fn scan_worktree_dir(
     mut abs_scratch: str,
     mut entries: std.Map<str, Entry>,
     mut extra: Vec<Entry>,
+    mut later: Later,
 ) needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     if depth > MAX_WALK_DEPTH { return }
     let dir_entries: Vec<std.sys.DirEntry> = try { std.sys.Fs.list(abs_dir)? } catch {
@@ -521,6 +661,8 @@ priv fn scan_worktree_dir(
     let plen: u64 = if rel_dir.len() == 0u64 { 0u64 } else { rel_dir.len() + 1u64 }
     let di: u64 = 0u64
     let ip: u64 = lo
+    let aside = LaterDirs { ig: walk.Ignore.empty(), depth: depth + 1u64, files: 0u64, dirs: [] }
+    let aside_ready: bool = false
 
     while di < dn || ip < hi {
         // Skip `.git`, `.`, `..` in directory entries without cloning
@@ -547,11 +689,28 @@ priv fn scan_worktree_dir(
                         let dir_ignored: bool = parent_ignored
                             || (options.respect_ignore && ig.ignored_bytes(rel_buf.view_of(), walk.EntryKind.Dir))
                         let child_rel: str = if rel_dir.len() == 0u64 { leaf } else { "${rel_dir}/${leaf}" }
-                        scan_worktree_dir(
-                            child_abs, child_rel, ix, seg_lo, seg_hi, index_mtime_s,
-                            mut ig, dir_ignored, options, depth + 1u64, has_conflicts, conflict_masks,
-                            mut rel_buf, mut abs_scratch, mut entries, mut extra,
-                        )?
+                        if later.put_aside {
+                            let files: u64 = seg_hi - seg_lo
+                            if aside.files > 0u64 && aside.files + files > later.max_files {
+                                later.dirs.push(aside.clone())
+                                aside.files = 0u64
+                                aside.dirs = []
+                            }
+                            if aside.dirs.is_empty() && !aside_ready {
+                                aside.ig = ig.clone()
+                                aside_ready = true
+                            }
+                            aside.files += files
+                            aside.dirs.push(LaterDir {
+                                abs_dir: child_abs, rel_dir: child_rel, lo: seg_lo, hi: seg_hi, ignored: dir_ignored,
+                            })
+                        } else {
+                            scan_worktree_dir(
+                                child_abs, child_rel, ix, seg_lo, seg_hi, index_mtime_s,
+                                mut ig, dir_ignored, options, depth + 1u64, has_conflicts, conflict_masks,
+                                mut rel_buf, mut abs_scratch, mut entries, mut extra, mut later,
+                            )?
+                        }
                     } else {
                         // Exact tracked file/symlink match: zero-alloc reusable abs_scratch!
                         fill_child_abs(mut abs_scratch, abs_dir, dir_entries[di].name, is_win)
@@ -571,7 +730,7 @@ priv fn scan_worktree_dir(
                     handle_untracked_dirent(
                         abs_dir, rel_dir, dir_entries[di].name, dir_entries[di].kind,
                         ix, index_mtime_s, mut ig, parent_ignored, options, depth,
-                        has_conflicts, conflict_masks, is_win, mut rel_buf, mut abs_scratch, mut entries, mut extra,
+                        has_conflicts, conflict_masks, is_win, mut rel_buf, mut abs_scratch, mut entries, mut extra, mut later,
                     )?
                     di += 1u64
                 },
@@ -588,7 +747,7 @@ priv fn scan_worktree_dir(
             handle_untracked_dirent(
                 abs_dir, rel_dir, dir_entries[di].name, dir_entries[di].kind,
                 ix, index_mtime_s, mut ig, parent_ignored, options, depth,
-                has_conflicts, conflict_masks, is_win, mut rel_buf, mut abs_scratch, mut entries, mut extra,
+                has_conflicts, conflict_masks, is_win, mut rel_buf, mut abs_scratch, mut entries, mut extra, mut later,
             )?
             di += 1u64
         } else {
@@ -600,6 +759,7 @@ priv fn scan_worktree_dir(
             ip = seg_hi
         }
     }
+    if aside.files > 0u64 { later.dirs.push(move aside) }
 }
 
 /// Handles an index group `[seg_lo..seg_hi)` that had no direct match in `dir_entries`.
@@ -657,6 +817,7 @@ priv fn handle_untracked_dirent(
     mut abs_scratch: str,
     mut entries: std.Map<str, Entry>,
     mut extra: Vec<Entry>,
+    mut later: Later,
 ) needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     match kind {
         .Dir => {
@@ -691,7 +852,7 @@ priv fn handle_untracked_dirent(
             scan_worktree_dir(
                 child_abs, child_rel, ix, 0u64, 0u64, index_mtime_s,
                 mut ig, dir_ignored, options, depth + 1u64, has_conflicts, conflict_masks,
-                mut rel_buf, mut abs_scratch, mut entries, mut extra,
+                mut rel_buf, mut abs_scratch, mut entries, mut extra, mut later,
             )?
         },
         .File | .Symlink => {
```

</details>

**Kind**

- `std/` or `pkg/` bug (performance)

Found, measured and written with AI assistance (Claude Code).
