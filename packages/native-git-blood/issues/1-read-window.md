**Version**
`blood 0.0.22 (#22a8a91f, store vintage #97d9c993)`. Also in 0.0.21 and on `dev` at 58e81a76.

**Platform**
Linux x86_64

**Minimal reproduction**
`src/main.blood`:

```blood
namespace repro

pub fn main() needs { std.sys.Host } fails { git.Error, std.sys.IoError } {
    let t0 = std.sys.Clock.now()
    let repo = git.open(std.os.args()[0])?
    let store = git.object.Store.open(repo)?
    let t1 = std.sys.Clock.now()
    let head = git.rev.rev_parse(repo, mut store, "HEAD")?
    let walk = git.rev.Walk.new(git.rev.WalkOptions { max_count: 500 })
    walk.push(head)
    let n = walk.walk(mut store)?.len()
    let t2 = std.sys.Clock.now()
    std.sys.Stdio.write_out("open ${(t1 - t0) / 1000} us, ${n} commits ${(t2 - t1) / 1000} us\n")?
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
git clone --bare https://github.com/anomalyco/blood blood.git   # 99aca1a9: one 114 MB pack, 35,413 objects
blood pkg lock && blood build repro.main -o repro
./repro blood.git
strace -e trace=pread64 ./repro blood.git
```

**Expected vs actual**

- Expected: listing 500 commits reads a few MB of the pack.
- Actual: it reads 137 MB, in 531 `pread64` calls of mostly 256 KiB.

Two causes in `pkg/git/pack.blood`:

1. `Set.inflate_entry_body` starts with `chunk = min(PACK_WIN_BYTES, max_comp)` and asks `ensure_bytes` for all of it. The window is `PACK_WIN_BYTES` long and starts at the entry's header, so the body, a few bytes later, never fits: each body reads 256 KiB again, however small the object is.
2. A read that does not follow the one before it also fetches 256 KiB.

Packs of 8 MiB or less are not affected, because they are held in memory.

**Possible change**
Ask first for what `size` bytes can take up in zlib form (the existing retry on `Truncated` covers an encoder that used more), and start a window at 16 KiB, doubling it while reads follow each other.

| `./repro blood.git`                     | 0.0.22       | with the change |
| --------------------------------------- | ------------ | --------------- |
| `pread64` calls                         | 531          | 53              |
| bytes read                              | 137 MB       | 2.9 MB          |
| 500 commits, median of 41 runs, 3 times | 14.3-15.1 ms | 8.8-10.6 ms     |

`blood test pkg/git`: 104 passed with and without it. On 0.0.21 I also ran it with `IN_MEM_PACK_LIMIT` set to 0, so that the test packs go through the window.

<details><summary>Diff against v0.0.22</summary>

```diff
diff --git a/pkg/git/pack.blood b/pkg/git/pack.blood
index 67828e5..dacafad 100644
--- a/pkg/git/pack.blood
+++ b/pkg/git/pack.blood
@@ -14,6 +14,10 @@ priv const IN_MEM_PACK_LIMIT: u64 = 8_388_608u64
 /// Sliding read-window size for large on-disk packfiles (256 KiB).
 priv const PACK_WIN_BYTES: u64 = 262_144u64
 
+/// Size of a read window that does not follow the one before it (16 KiB). Windows that do follow
+/// it double up to `PACK_WIN_BYTES`, so scattered objects do not cost a full window each.
+priv const PACK_WIN_FIRST: u64 = 16_384u64
+
 /// Default upper bound on one inflated object or delta result (64 MiB).
 pub const DEFAULT_MAX_OBJECT_BYTES: u64 = 67_108_864u64
 
@@ -516,6 +520,7 @@ pub struct Set {
     priv win_off: u64
     priv win_buf: std.bytes.Bytes
     priv win_valid: bool
+    priv win_step: u64 = PACK_WIN_FIRST
 }
 
 /// Creates an empty `Set` for `fmt`.
@@ -751,7 +756,10 @@ priv fn Set.ensure_bytes(mut ps: Set, pack_idx: u64, off: u64, min_bytes: u64) -
         let win_len: u64 = ps.win_buf.len()
         if rel <= win_len && want <= win_len - rel { return false }
     }
-    let fetch: u64 = if want > PACK_WIN_BYTES { want } else { PACK_WIN_BYTES }
+    let win_end: u64 = ps.win_off + ps.win_buf.len()
+    let follows: bool = ps.win_valid && ps.win_pack == pack_idx && off >= ps.win_off && off <= win_end + ps.win_step
+    ps.win_step = if follows { std.num.min<u64>(ps.win_step * 2u64, PACK_WIN_BYTES) } else { PACK_WIN_FIRST }
+    let fetch: u64 = if want > ps.win_step { want } else { ps.win_step }
     if fetch > avail { fetch = avail }
     ps.win_valid = false
     ps.win_buf.clear()
@@ -780,7 +788,10 @@ priv fn Set.inflate_entry_body(
     let data_end: u64 = if psize > hash_len { psize - hash_len } else { 0u64 }
     if body_abs >= data_end { fail git.Error.BadPack { at: abs_off } }
     let max_comp: u64 = data_end - body_abs
-    let chunk: u64 = std.num.min<u64>(PACK_WIN_BYTES, max_comp)
+    // Ask only for what `size` bytes can take up in zlib form, so a small object's body is
+    // served from the window its header was read into.
+    let bound: u64 = size + (size >> 12u64) + (size >> 14u64) + 64u64
+    let chunk: u64 = std.num.min<u64>(std.num.min<u64>(PACK_WIN_BYTES, bound), max_comp)
     let out: Vec<u8> = Vec.with_capacity_u8(bounded_decode_cap(size, chunk))
     while true {
         let in_mem: bool = ps.ensure_bytes(pack_idx, body_abs, chunk)?
```

</details>

0.0.22 changed how packs are opened and identified (560057e0); it keeps both behaviours above.

**Kind**

- `std/` or `pkg/` bug (performance)

Found, measured and written with AI assistance (Claude Code).
