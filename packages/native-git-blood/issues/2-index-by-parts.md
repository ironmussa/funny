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
```

**Expected vs actual**

- Expected: `Store.open` costs about the same whatever the size of the pack index.
- Actual: `Set.admit_index` (`pkg/git/pack.blood`) reads the whole `.idx`, up to 256 MiB, and `parse_idx_options` copies it into a second buffer. A short read, such as listing branches or showing one commit, pays for all of it. Opening this repository, whose index is 1 MB, takes about 1.2 ms.

**Possible changes**

- **A**, a few lines: move the bytes into `Index` with `Bytes.into_vec` instead of copying them with `push_bytes`.
- **B**: on open read only the 1,032 bytes of header and fanout, and check the section sizes against the file's length. Read the OIDs and offsets that share a first byte the first time one is looked up. An `.idx` up to 64 KiB is still read whole, and one up to 8 MiB is read whole after 64 parts.
- `mmap_ro_os` would also work, but `ReadMap` is linear, so `Store` would need a `close`.

Median of 41 runs of `./repro blood.git`, three times. All rows include the read window change I reported separately ("pack reads fetch 256 KiB per object"):

|              | `Store.open` | open + 500 commits |
| ------------ | ------------ | ------------------ |
| as in 0.0.22 | 1.2-1.3 ms   | 10.1-11.8 ms       |
| B            | 0.3-0.4 ms   | 10.2-11.8 ms       |

A was only measured on 0.0.21, where opening went from 1.1 to 0.7-0.8 ms.

So B helps short reads and not long ones: a long log looks up most of the index anyway and can gain nothing. B keeps `Store`'s API, but `pack.Set.locate` and `find_prefix` then need `std.sys.Fs` and can fail, and an `.idx` deleted by `git gc` after the open can no longer be read, as already happens with a large `.pack`.

`blood test pkg/git` with the read window change, B and the parallel `status` I report separately: 105 passed. Two tests needed a `?` or a file system for `find_prefix`. With B's limit at 0, so that every index is read by parts, 104 pass; the other one counts whole-file reads.

<details><summary>Diff for B, on top of the read window change</summary>

```diff
diff --git a/pkg/git/git_tests.blood b/pkg/git/git_tests.blood
index 3db21ad..2f359c5 100644
--- a/pkg/git/git_tests.blood
+++ b/pkg/git/git_tests.blood
@@ -1133,7 +1133,7 @@ test "pack admission shares disk files independently without merging distinct in
         }
         assert (counts.with_mutex { st => st.bulk_reads }) == 6
         let matches: Vec<Oid> = []
-        ps.find_prefix(a.short_hex(7), 4, mut matches)
+        ps.find_prefix(a.short_hex(7), 4, mut matches)?
         assert matches.len() == 1
         assert matches[0] == a
         let alias = if std.os.target() is .Windows { std.path.join(dir, ".") } else {
@@ -1148,7 +1148,7 @@ test "pack admission shares disk files independently without merging distinct in
         assert ps.pack_count() == 6
         assert std.bytes.eq(ps.read(c)?.data.view_of(), b"new")
         let both: Vec<Oid> = []
-        ps.find_prefix(a.short_hex(7), 2, mut both)
+        ps.find_prefix(a.short_hex(7), 2, mut both)?
         assert both.len() == 2
         assert both[0] == a
         assert both[1] == c
@@ -1315,7 +1315,7 @@ test "pack admission prefix matching keeps distinct OIDs in discovery order for
     ps.add_memory(raw.view_of(), packed.view_of())?
     ps.add_memory(raw.view_of(), packed.view_of())?
     let all: Vec<Oid> = [oids[2]]
-    ps.find_prefix(b"5151", std.u64.MAX, mut all)
+    provide { std.sys.MemFs } { ps.find_prefix(b"5151", std.u64.MAX, mut all)? }
     assert all == direct
 }
 
diff --git a/pkg/git/object.blood b/pkg/git/object.blood
index 2a7d0e8..8160778 100644
--- a/pkg/git/object.blood
+++ b/pkg/git/object.blood
@@ -543,7 +543,7 @@ priv fn try_read_loose_file(obj_dir: str, oid: git.Oid) -> Option<std.bytes.Byte
 /// Reads an object by `oid` (checks loaded packs first, then loose object storage).
 pub fn Store.read(mut store: Store, oid: git.Oid) -> Object needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     if oid.format() != store.format { fail git.Error.InvalidOid }
-    if store.packs.locate(oid) is .Some(_) {
+    if store.packs.locate(oid)? is .Some(_) {
         let raw: git.pack.RawObject = store.packs.read(oid)?
         return Object { kind: raw.kind, data: raw.data }
     }
@@ -561,7 +561,7 @@ pub fn Store.read(mut store: Store, oid: git.Oid) -> Object needs { std.sys.Fs }
 /// Reads an object's `(kind, size)` header.
 pub fn Store.read_header(mut store: Store, oid: git.Oid) -> Header needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     if oid.format() != store.format { fail git.Error.InvalidOid }
-    if store.packs.locate(oid) is .Some(_) {
+    if store.packs.locate(oid)? is .Some(_) {
         let (kind, size): (git.ObjectKind, u64) = store.packs.read_header(oid)?
         return Header { kind: kind, size: size }
     }
@@ -579,7 +579,8 @@ pub fn Store.read_header(mut store: Store, oid: git.Oid) -> Header needs { std.s
 /// Checks whether `oid` exists in packs or loose storage without decompressing it.
 pub fn Store.exists(store: Store, oid: git.Oid) -> bool needs { std.sys.Fs } {
     if oid.format() != store.format { return false }
-    if store.packs.locate(oid) is .Some(_) { return true }
+    let packed: bool = try { store.packs.contains(oid)? } catch { _ => false }
+    if packed { return true }
     let p: str = loose_path(store.objects_dir, oid)
     let ok: bool = try { std.sys.Fs.stat(p)?.kind is std.sys.FileKind.File } catch { std.sys.IoError { .. } => false }
     if ok { return true }
@@ -700,7 +701,7 @@ pub fn Store.resolve_prefix(store: Store, hex_prefix: str) -> git.Oid needs { st
         fail git.Error.ObjectNotFound
     }
     let matches: Vec<git.Oid> = []
-    store.packs.find_prefix(hex_prefix, 4u64, mut matches)
+    store.packs.find_prefix(hex_prefix, 4u64, mut matches)?
     // Also scan loose fanout directory objects/<xx>/
     let lower_bytes: Vec<u8> = Vec.with_capacity_u8(plen)
     for i in 0u64..plen { lower_bytes.push(std.text.ascii_lower(hex_prefix.byte(i))) }
diff --git a/pkg/git/pack.blood b/pkg/git/pack.blood
index dacafad..8bbfa43 100644
--- a/pkg/git/pack.blood
+++ b/pkg/git/pack.blood
@@ -67,6 +67,92 @@ pub struct Index {
     priv off32_off: u64
     priv off64_off: u64
     priv off64_count: u64
+    /// The `.idx` file when `raw` holds only its header and fanout; empty when `raw` is all of it.
+    priv path: str = ""
+    /// One per first OID byte, filled on first use when `path` is set.
+    priv buckets: Vec<Bucket> = []
+    priv buckets_loaded: u64 = 0u64
+    priv total: u64 = 0u64
+}
+
+/// The part of a large `.idx` for OIDs that share a first byte.
+priv struct Bucket {
+    priv loaded: bool = false
+    priv oids: Vec<u8> = []
+    priv offs: Vec<u8> = []
+}
+
+/// An `.idx` up to this size is read whole; a larger one is read by first OID byte.
+priv const IDX_WHOLE_LIMIT: u64 = 65_536u64
+/// Parts read before an `.idx` of up to `IN_MEM_PACK_LIMIT` bytes is read whole after all.
+priv const IDX_PARTS_LIMIT: u64 = 64u64
+priv const IDX_HEAD_BYTES: u64 = 1032u64
+
+priv fn read_part(path: str, at: u64, len: u64) -> Vec<u8> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let fd: std.os.Fd = std.sys.Fs.open(path, std.sys.OpenHow.ReadNonBlock)?
+    defer std.sys.Fs.close_quiet(move fd)
+    read_fd_part(fd, at, len)?
+}
+
+priv fn read_fd_part(fd: std.os.Fd, at: u64, len: u64) -> Vec<u8> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let out: std.bytes.Bytes = std.bytes.Bytes.with_capacity(len)
+    let got: u64 = std.sys.Fs.read_at(fd, at, len, mut out)?
+    if got != len { fail git.Error.BadPackIndex { at: at + got } }
+    out.into_vec()
+}
+
+priv fn Index.range_of(ix: Index, b0: u64) -> (u64, u64) {
+    let raw: [u8] = ix.raw.view_of()
+    let lo: u64 = if b0 == 0u64 { 0u64 } else { std.bytes.load_u32_be(raw, 8u64 + (b0 - 1u64) * 4u64).to_u64() }
+    (lo, std.bytes.load_u32_be(raw, 8u64 + b0 * 4u64).to_u64())
+}
+
+priv fn Index.read_bucket(ix: Index, b0: u64) -> Bucket needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let (lo, hi): (u64, u64) = ix.range_of(b0)
+    if lo == hi { return Bucket { loaded: true } }
+    let w: u64 = ix.format.hash_len()
+    let fd: std.os.Fd = std.sys.Fs.open(ix.path, std.sys.OpenHow.ReadNonBlock)?
+    defer std.sys.Fs.close_quiet(move fd)
+    Bucket {
+        loaded: true,
+        oids: read_fd_part(fd, ix.oid_off + lo * w, (hi - lo) * w)?,
+        offs: read_fd_part(fd, ix.off32_off + lo * 4u64, (hi - lo) * 4u64)?,
+    }
+}
+
+priv fn Index.load_bucket(mut ix: Index, b0: u64) needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    if ix.path.len() == 0u64 || ix.buckets[b0].loaded { return }
+    if ix.buckets_loaded >= IDX_PARTS_LIMIT && ix.total <= IN_MEM_PACK_LIMIT {
+        ix.raw = read_part(ix.path, 0u64, ix.total)?
+        ix.path = ""
+        ix.buckets = []
+        return
+    }
+    ix.buckets[b0] = ix.read_bucket(b0)?
+    ix.buckets_loaded += 1u64
+}
+
+/// [[Index.find]] for an index read by parts, over the bucket of `oid`.
+priv fn Index.find_in(ix: Index, b: Bucket, oid: git.Oid) -> Option<u64> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let w: u64 = ix.format.hash_len()
+    let raw: [u8] = b.oids.view_of()
+    let lo: u64 = 0u64
+    let hi: u64 = raw.len / w
+    while lo < hi {
+        let mid: u64 = lo + ((hi - lo) >> 1u64)
+        let c: i32 = cmp_raw_oid(raw, mid * w, w, oid)
+        if c < 0i32 { lo = mid + 1u64 }
+        else if c > 0i32 { hi = mid }
+        else {
+            let at: u32 = std.bytes.load_u32_be(b.offs.view_of(), mid * 4u64)
+            if (at & 0x8000_0000u32) == 0u32 { return .Some(at.to_u64()) }
+            let slot: u64 = (at & 0x7FFF_FFFFu32).to_u64()
+            if slot >= ix.off64_count { return .None }
+            let wide: Vec<u8> = read_part(ix.path, ix.off64_off + slot * 8u64, 8u64)?
+            return .Some(std.bytes.load_u64_be(wide.view_of(), 0u64))
+        }
+    }
+    .None
 }
 
 /// Parses a `.idx` v2 buffer for `fmt` (`Sha1` or `Sha256`), validating header magic, version,
@@ -77,10 +163,16 @@ pub fn parse_idx(fmt: git.ObjectFormat, bytes: [u8]) -> Index fails { git.Error
 
 /// Parses a `.idx` v2 buffer, optionally verifying the trailing SHA-1/SHA-256 checksum.
 pub fn parse_idx_options(fmt: git.ObjectFormat, bytes: [u8], verify_checksum: bool) -> Index fails { git.Error } {
+    parse_idx_head(fmt, bytes, bytes.len, verify_checksum)?
+}
+
+/// Parses the header and fanout at the start of an `.idx` of `total` bytes. `bytes` is all of it,
+/// or its first `IDX_HEAD_BYTES` when `verify_checksum` is false.
+priv fn parse_idx_head(fmt: git.ObjectFormat, bytes: [u8], total: u64, verify_checksum: bool) -> Index fails { git.Error } {
     let concrete: git.ObjectFormat = if fmt is git.ObjectFormat.Sha256 { git.ObjectFormat.Sha256 } else { git.ObjectFormat.Sha1 }
     let hash_len: u64 = concrete.hash_len()
     let min_len: u64 = 8u64 + 1024u64 + hash_len * 2u64
-    if bytes.len < min_len { fail git.Error.BadPackIndex { at: bytes.len } }
+    if total < min_len { fail git.Error.BadPackIndex { at: total } }
     if std.bytes.load_u32_be(bytes, 0u64) != 0xFF74_4F63u32 {
         fail git.Error.UnsupportedFormat
     }
@@ -100,13 +192,13 @@ pub fn parse_idx_options(fmt: git.ObjectFormat, bytes: [u8], verify_checksum: bo
     let off32_bytes: u64 = count * 4u64
     let trailer: u64 = hash_len * 2u64
     let fixed_total: u64 = oid_off + oid_bytes + crc_bytes + off32_bytes + trailer
-    if oid_bytes / hash_len != count || fixed_total > bytes.len {
+    if oid_bytes / hash_len != count || fixed_total > total {
         fail git.Error.BadPackIndex { at: oid_off }
     }
     let crc_off: u64 = oid_off + oid_bytes
     let off32_off: u64 = crc_off + crc_bytes
     let off64_off: u64 = off32_off + off32_bytes
-    let rem_for_64: u64 = bytes.len - trailer - off64_off
+    let rem_for_64: u64 = total - trailer - off64_off
     if (rem_for_64 & 7u64) != 0u64 { fail git.Error.BadPackIndex { at: off64_off } }
     let off64_count: u64 = rem_for_64 >> 3u64
     if verify_checksum {
@@ -646,13 +738,25 @@ priv fn Set.admit_index(mut ps: Set, path: str) -> u64 needs { std.sys.Fs } fail
     if recorded_row(ps.disk_indexes, key, path, st)? is .Some(row) { return row }
     let unidentified = st.file_id().is_none()
     let limit = if unidentified { MAX_IDX_BYTES - ps.unidentified_index_bytes } else { MAX_IDX_BYTES }
-    let raw = std.sys.Fs.read_regular_bounded_fd(fd, limit) catch { e => fail e.with_path(path) }
+    if st.len > limit { fail std.sys.io(.Invalid, path) }
+    // A large index is read by parts, each one the first time an OID of that part is looked up.
+    let whole = st.len <= IDX_WHOLE_LIMIT
+    let head: Vec<u8> = if whole {
+        (std.sys.Fs.read_regular_bounded_fd(fd, limit) catch { e => fail e.with_path(path) }).into_vec()
+    } else {
+        read_fd_part(fd, 0, IDX_HEAD_BYTES)?
+    }
     // Skip the full SHA scan on open; parse_idx() verifies checksums explicitly.
-    let ix = parse_idx_options(ps.format, raw.view_of(), false)?
+    let ix = parse_idx_head(ps.format, head.view_of(), if whole { head.len() } else { st.len }, false)?
+    if !whole {
+        ix.path = path.clone()
+        ix.total = st.len
+        for _ in 0u64..256u64 { ix.buckets.push(Bucket {}) }
+    }
     let row = ps.indexes.len()
     ps.indexes.push(ix)
     ps.disk_indexes.insert(move key, DiskRecord { row, source: path.clone(), stat: st })
-    if unidentified { ps.unidentified_index_bytes += raw.len() }
+    if unidentified { ps.unidentified_index_bytes += st.len }
     row
 }
 
@@ -660,28 +764,60 @@ priv fn Set.admit_index(mut ps: Set, path: str) -> u64 needs { std.sys.Fs } fail
 pub fn Set.pack_count(ps: Set) -> u64 { ps.pairs.len() }
 
 /// Looks up `oid` across all loaded packs, returning `(pack_index, pack_offset)`.
-pub fn Set.locate(ps: Set, oid: git.Oid) -> Option<(u64, u64)> {
+pub fn Set.locate(mut ps: Set, oid: git.Oid) -> Option<(u64, u64)> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let b0: u64 = oid.byte(0u64).to_u64()
     // Each index is added with its first pair. Later pairs for that row share the same miss.
     let next_index: u64 = 0
-    for pair in ps.pairs {
-        let (index, pack) = pair
+    for i in 0u64..ps.pairs.len() {
+        let (index, pack) = ps.pairs[i]
         if index < next_index { continue }
         next_index = index + 1
-        if ps.indexes[index].find(oid) is .Some(off) {
-            return .Some((pack, off))
+        ps.indexes[index].load_bucket(b0)?
+        let found: Option<u64> = if ps.indexes[index].path.len() == 0u64 { ps.indexes[index].find(oid) } else {
+            ps.indexes[index].find_in(ps.indexes[index].buckets[b0], oid)?
         }
+        if found is .Some(off) { return .Some((pack, off)) }
     }
     .None
 }
 
+/// Whether a loaded pack has `oid`. Keeps nothing it reads, so `ps` need not be mutable.
+pub fn Set.contains(ps: Set, oid: git.Oid) -> bool needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let b0: u64 = oid.byte(0u64).to_u64()
+    for ix in ps.indexes {
+        let found: Option<u64> = if ix.path.len() == 0u64 { ix.find(oid) }
+            else if ix.buckets[b0].loaded { ix.find_in(ix.buckets[b0], oid)? }
+            else { ix.find_in(ix.read_bucket(b0)?, oid)? }
+        if found is .Some(_) { return true }
+    }
+    false
+}
+
 /// Appends OIDs matching `hex_prefix` across all loaded packs (up to `limit`).
-pub fn Set.find_prefix(ps: Set, hex_prefix: [u8], limit: u64, mut out: Vec<git.Oid>) {
+pub fn Set.find_prefix(
+    ps: Set, hex_prefix: [u8], limit: u64, mut out: Vec<git.Oid>,
+) needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     if hex_prefix.len() < 2 || ps.indexes.is_empty() || out.len() >= limit { return }
+    let .Some(h0) = std.enc.hex_nibble(hex_prefix[0u64]) else { return }
+    let .Some(h1) = std.enc.hex_nibble(hex_prefix[1u64]) else { return }
+    let b0: u64 = ((h0 << 4u8) | h1).to_u64()
+    let w: u64 = ps.format.hash_len()
     let seen: std.BTreeSet<git.Oid> = std.BTreeSet.new()
     for id in out { let _ = seen.insert(id) }
     for ix in ps.indexes {
         if out.len() >= limit { return }
-        ix.find_prefix_unique(hex_prefix, limit, mut seen, mut out)
+        if ix.path.len() == 0u64 { ix.find_prefix_unique(hex_prefix, limit, mut seen, mut out); continue }
+        let oids: Vec<u8> = if ix.buckets[b0].loaded { ix.buckets[b0].oids.clone() } else { ix.read_bucket(b0)?.oids }
+        let raw: [u8] = oids.view_of()
+        let at: u64 = 0u64
+        while at < raw.len && out.len() < limit {
+            if raw_matches_hex_prefix(raw, at, w, hex_prefix) {
+                if git.Oid.try_from_bytes(ps.format, raw[at..at + w]) is .Some(id) {
+                    if seen.insert(id) { out.push(id) }
+                }
+            }
+            at += w
+        }
     }
 }
 
@@ -912,7 +1048,7 @@ priv fn Set.read_at(
             cur_off = cur_off - hdr.ofs_delta_neg
         } else if hdr.kind_code == OBJ_REF_DELTA {
             if hdr.size > ps.max_object_bytes { fail git.Error.ObjectTooLarge { size: hdr.size } }
-            let .Some((bp, bo)) = ps.locate(hdr.ref_base) else { fail git.Error.ObjectNotFound }
+            let .Some((bp, bo)) = ps.locate(hdr.ref_base)? else { fail git.Error.ObjectNotFound }
             chain.push(DeltaStep { pack_idx: cur_pack, offset: cur_off, size: hdr.size, body_off: hdr.body_off })
             cur_pack = bp
             cur_off = bo
@@ -940,7 +1076,7 @@ priv fn Set.read_at(
 
 /// Reads an object by `oid` from the loaded packs, or fails `git.Error.ObjectNotFound`.
 pub fn Set.read(mut ps: Set, oid: git.Oid) -> RawObject needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
-    let .Some((pack_idx, offset)) = ps.locate(oid) else { fail git.Error.ObjectNotFound }
+    let .Some((pack_idx, offset)) = ps.locate(oid)? else { fail git.Error.ObjectNotFound }
     ps.read_at(pack_idx, offset)?
 }
 
@@ -948,7 +1084,7 @@ pub fn Set.read(mut ps: Set, oid: git.Oid) -> RawObject needs { std.sys.Fs } fai
 /// payload when it is a non-delta object; for delta objects, reads the target size from the delta
 /// header or resolves the base kind.
 pub fn Set.read_header(mut ps: Set, oid: git.Oid) -> (git.ObjectKind, u64) needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
-    let .Some((pack_idx, offset)) = ps.locate(oid) else { fail git.Error.ObjectNotFound }
+    let .Some((pack_idx, offset)) = ps.locate(oid)? else { fail git.Error.ObjectNotFound }
     let hdr: EntryHeader = ps.read_entry_header(pack_idx, offset)?
     if hdr.kind_code >= OBJ_COMMIT && hdr.kind_code <= OBJ_TAG {
         let .Some(kind) = git.ObjectKind.from_pack_type(hdr.kind_code) else {
```

</details>

0.0.22 rewrote how indexes are opened (560057e0). B does not check the file's identity again when it reads a part later.

**Kind**

- `std/` or `pkg/` bug (performance)

Found, measured and written with AI assistance (Claude Code).
