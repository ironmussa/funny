**Version**
`blood 0.0.22 (#22a8a91f, store vintage #97d9c993)`. `dev` at 58e81a76 has no reader either.

**Platform**
Linux x86_64

**Minimal reproduction**
`src/main.blood`:

```blood
namespace repro

pub fn main() needs { std.sys.Host } fails { git.Error, std.sys.IoError } {
    let repo = git.open(std.os.args()[0])?
    let store = git.object.Store.open(repo)?
    let head = git.rev.rev_parse(repo, mut store, "HEAD")?
    let t0 = std.sys.Clock.now()
    let old = git.rev.rev_parse(repo, mut store, "HEAD~400")?
    let base = git.rev.merge_base(mut store, old, head)?
    let t1 = std.sys.Clock.now()
    let walk = git.rev.Walk.new(git.rev.WalkOptions { max_count: 500, order: .Topo })
    walk.push(head)
    let n = walk.walk(mut store)?.len()
    let t2 = std.sys.Clock.now()
    std.sys.Stdio.write_out("merge base ${(t1 - t0) / 1000} us, ${n} commits in topological order ${(t2 - t1) / 1000} us\n")?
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
git clone --bare https://github.com/anomalyco/blood blood.git   # 99aca1a9
git -C blood.git commit-graph write --reachable                 # `git gc` also writes it
blood pkg lock && blood build repro.main -o repro
./repro blood.git
```

**Expected vs actual**

- Expected: with a commit-graph, a walk takes parents and dates from it, as git does.
- Actual: `git.rev` reads and parses every commit it passes, whether or not the repository has a commit-graph. `merge_base`, `HEAD~N` and `SortOrder.Topo` cost the same with the file and without it.

Median time in ms. Git's times include starting the process, about 2 ms:

| 1,551 commits                             | 0.0.22 | with the change | git                                 |
| ----------------------------------------- | ------ | --------------- | ----------------------------------- |
| `HEAD~400` and its merge base with `HEAD` | 17.5   | 1.4             | 2.5 (`merge-base HEAD~400 HEAD`)    |
| 500 commits in topological order          | 33.2   | 15.6            | 3.0 (`rev-list --topo-order -n500`) |

What is left of the second row is reading the 500 commits that `walk` returns. Without a commit-graph both builds take the same time.

**Proposed change**

- `git.commit_graph` reads `objects/info/commit-graph` and split chains, SHA-1 and SHA-256.
- `Walk`, `merge_bases` and `~N` take parents and dates from it. `walk` still reads the commits it returns.
- A new `Walk.walk_oids` returns only OIDs, like `git rev-list`. On a repository with 3,850 commits, all of them take 1.9 ms with the graph, against 27 ms without it (measured with my separate pack and index read changes applied).
- A graph that is damaged is ignored, and so is any graph in a shallow repository. The commits are then read as today.
- The file is read whole, once a walk has read 16 commits plus one per 64 KiB of the graph. A short log never opens it.

**What it makes possible**
Once the graph gives the order, the returned commits can be read in parallel. I tried a `Walk.walk_par` on `std.tasks`: 500 commits of the 3,850-commit repository go from about 5 to 3 ms on 4 cores. It is not in the diff below; I can send it if this change is of interest.

**Limits**

- It does not use generation numbers, so walks visit the same commits as today.
- It does not read `core.commitGraph=false`.
- Like git, it trusts the graph: a walk does not notice a missing commit that the graph has, unless it returns it.

`blood test pkg/git`: 106 passed, two of them new. The new tests compare walks with git's, before and after writing the graph, delete a commit that only the graph still knows, and parse the graph cut at every length and with every byte changed.

<details><summary>Diff on v0.0.22</summary>

```diff
diff --git a/pkg/git/README.md b/pkg/git/README.md
index 5afe22a..d2e7ab5 100644
--- a/pkg/git/README.md
+++ b/pkg/git/README.md
@@ -12,8 +12,9 @@ require no capabilities, and malformed or oversized inputs fail closed with type
 | `git.index` | `index/{format,parse,repo}.blood` | Bounded SIMD `.git/index` v2–v4 reader (SHA-1 & SHA-256, v4 prefix compression, optional OID/`mtime_ns`/`TREE` cache-tree capture, zero extra cost when path-only) |
 | `git.pack` | `pack.blood` | `.idx` v2 + `.pack` v2/v3 reader (`OBJ_OFS_DELTA`, `OBJ_REF_DELTA`), `apply_delta`, bounded depth/cycle checks, sliding read window for large packs, base cache |
 | `git.object` | `object.blood` | Loose + packed `Store`, header probing, blob/tree/commit/tag parsers, abbreviated OID prefix resolution |
+| `git.commit_graph` | `commit_graph.blood` | `objects/info/commit-graph` and split chains: parents and committer time for walks, ignored when damaged or in a shallow repository |
 | `git.refs` | `refs.blood` | Loose refs, `packed-refs`, symbolic refs (cycle-bounded), worktree-aware per-worktree vs common refs |
-| `git.rev` | `rev.blood` | `rev_parse` (`@`, 6-rule ref lookup, OID prefix, `~N`, `^N`, `^{type}`, `rev:path`), `Walk` (`CommitDate`, `Topo`, `--first-parent`, `A..B`, `A...B`), `merge_base` |
+| `git.rev` | `rev.blood` | `rev_parse` (`@`, 6-rule ref lookup, OID prefix, `~N`, `^N`, `^{type}`, `rev:path`), `Walk` (`CommitDate`, `Topo`, `--first-parent`, `A..B`, `A...B`; `walk_oids` for OIDs only), `merge_base` |
 | `git.diff` | `diff.blood` | Tree-to-tree (skipping unchanged subtrees), tree-to-index, index-to-worktree (racy-git safe), blob diff & unified patch rendering via `pkg/diff` |
 | `git.status` | `status.blood` | Staged, unstaged, unmerged conflicts, untracked (`-uall` / `-unormal`), and `.gitignore` / `.git/info/exclude` via `pkg/walk`'s pure `walk.Ignore` |
 
diff --git a/pkg/git/commit_graph.blood b/pkg/git/commit_graph.blood
new file mode 100644
index 0000000..3314287
--- /dev/null
+++ b/pkg/git/commit_graph.blood
@@ -0,0 +1,243 @@
+/// Commit-graph reader (`objects/info/commit-graph` and split chains in
+/// `objects/info/commit-graphs`): the parents and committer time of a commit without inflating it.
+/// The file is only a cache of what the commit objects say, so anything wrong with it means "not
+/// here", and the caller reads the object.
+namespace git.commit_graph
+
+/// Largest total size read from disk (256 MiB).
+priv const MAX_GRAPH_BYTES: u64 = 268_435_456u64
+/// Largest number of files in a split chain.
+priv const MAX_LAYERS: u64 = 64u64
+/// A graph is read once this many commits, plus one per `BYTES_PER_COMMIT` of its size, were read
+/// as objects. A short walk then never pays for a large file.
+priv const MIN_COMMITS: u64 = 16u64
+priv const BYTES_PER_COMMIT: u64 = 65_536u64
+
+priv const FANOUT_BYTES: u64 = 1024u64
+priv const NO_PARENT: u32 = 0x7000_0000u32
+priv const LAST_EDGE: u32 = 0x8000_0000u32
+priv const EDGE_MASK: u32 = 0x7FFF_FFFFu32
+
+/// What a history walk needs to know of a commit.
+pub struct Node {
+    pub timestamp: i64
+    pub parents: Vec<git.Oid>
+}
+
+/// One graph file. Commit positions count across the layers, from `base` in this one.
+priv struct Layer {
+    priv raw: std.bytes.Bytes
+    priv base: u64
+    priv count: u64
+    priv fanout: u64
+    priv oids: u64
+    priv data: u64
+    priv edges: u64
+    priv edges_end: u64
+}
+
+pub struct Graph {
+    priv format: git.ObjectFormat
+    priv layers: Vec<Layer>
+}
+
+/// The commit-graph of an object directory, read the first time it pays off.
+pub struct Lazy {
+    priv objects_dir: str
+    priv format: git.ObjectFormat
+    priv enabled: bool
+    priv commits_read: u64 = 0u64
+    priv wait: u64 = MIN_COMMITS
+    priv paths: Vec<str> = []
+    priv graph: Option<Graph> = .None
+}
+
+/// `enabled` is false for a shallow repository, whose graph can name parents that are cut off.
+pub fn Lazy.new(objects_dir: str, format: git.ObjectFormat, enabled: bool) -> Lazy {
+    Lazy { objects_dir: objects_dir.clone(), format: format, enabled: enabled }
+}
+
+/// Returns `oid`'s node when the graph is in use and has it.
+pub fn Lazy.node(mut lz: Lazy, oid: git.Oid) -> Option<Node> needs { std.sys.Fs } {
+    if lz.graph is .Some(g) { return g.node(oid) }
+    if !lz.enabled { return .None }
+    lz.commits_read += 1u64
+    if lz.commits_read <= lz.wait { return .None }
+    if lz.paths.len() == 0u64 {
+        let (paths, size): (Vec<str>, u64) = graph_files(lz.objects_dir, lz.format)
+        if paths.len() == 0u64 || size > MAX_GRAPH_BYTES { lz.enabled = false; return .None }
+        lz.paths = paths
+        lz.wait = MIN_COMMITS + size / BYTES_PER_COMMIT
+        if lz.commits_read <= lz.wait { return .None }
+    }
+    lz.enabled = false
+    let raws: Vec<std.bytes.Bytes> = []
+    for p in lz.paths {
+        let raw: std.bytes.Bytes = try { std.sys.Fs.read_regular_bounded(p, MAX_GRAPH_BYTES)? } catch { _ => return .None }
+        raws.push(raw)
+    }
+    lz.graph = parse(lz.format, move raws)
+    if lz.graph is .Some(g) { return g.node(oid) }
+    .None
+}
+
+/// The files that make up the graph, oldest layer first, and their total size.
+priv fn graph_files(objects_dir: str, format: git.ObjectFormat) -> (Vec<str>, u64) needs { std.sys.Fs } {
+    let flavor: std.path.PathFlavor = std.path.host_flavor()
+    let info: str = std.path.join_in(flavor, objects_dir, "info")
+    let single: str = std.path.join_in(flavor, info, "commit-graph")
+    let size: u64 = file_size(single)
+    if size > 0u64 { return ([single], size) }
+    let dir: str = std.path.join_in(flavor, info, "commit-graphs")
+    let raw: std.bytes.Bytes = try {
+        std.sys.Fs.read_regular_bounded(std.path.join_in(flavor, dir, "commit-graph-chain"), 65_536u64)?
+    } catch { _ => return ([], 0u64) }
+    let v: [u8] = raw.view_of()
+    let out: Vec<str> = []
+    let at: u64 = 0u64
+    while at < v.len {
+        let nl: u64 = std.bytes.find_byte(v, at, v.len, '\n')
+        let .Some(id) = git.Oid.try_from_hex(v[at..nl]) else { return ([], 0u64) }
+        if id.format() != format || out.len() >= MAX_LAYERS { return ([], 0u64) }
+        let p: str = std.path.join_in(flavor, dir, "graph-${id.to_hex()}.graph")
+        let n: u64 = file_size(p)
+        if n == 0u64 { return ([], 0u64) }
+        size += n
+        out.push(p)
+        at = nl + 1u64
+    }
+    (out, size)
+}
+
+priv fn file_size(path: str) -> u64 needs { std.sys.Fs } {
+    try { std.sys.Fs.stat(path)?.len } catch { _ => 0u64 }
+}
+
+/// Parses the files of a graph, oldest layer first, or returns `.None` when one is not valid.
+pub fn parse(format: git.ObjectFormat, move files: Vec<std.bytes.Bytes>) -> Option<Graph> {
+    let concrete: git.ObjectFormat = if format is git.ObjectFormat.Sha256 { git.ObjectFormat.Sha256 } else { git.ObjectFormat.Sha1 }
+    let layers: Vec<Layer> = []
+    let base: u64 = 0u64
+    files.reverse()
+    while files.len() > 0u64 {
+        let raw: std.bytes.Bytes = try { files.pop()? } catch { std.NotFound { .. } => break }
+        let .Some(l) = parse_layer(concrete, move raw, base, layers.len()) else { return .None }
+        base += l.count
+        layers.push(l)
+    }
+    if base == 0u64 || base >= NO_PARENT.to_u64() { return .None }
+    .Some(Graph { format: concrete, layers: layers })
+}
+
+priv fn parse_layer(format: git.ObjectFormat, move raw: std.bytes.Bytes, base: u64, below: u64) -> Option<Layer> {
+    let l: Layer = Layer { raw: raw, base: base, count: 0u64, fanout: 0u64, oids: 0u64, data: 0u64, edges: 0u64, edges_end: 0u64 }
+    let v: [u8] = l.raw.view_of()
+    let w: u64 = format.hash_len()
+    if v.len < 20u64 + w || !std.bytes.eq(v[0u64..4u64], b"CGPH") { return .None }
+    let hash_version: u8 = if format is git.ObjectFormat.Sha256 { 2u8 } else { 1u8 }
+    if v[4u64] != 1u8 || v[5u64] != hash_version || v[7u64].to_u64() != below { return .None }
+    let chunks: u64 = v[6u64].to_u64()
+    let end: u64 = v.len - w
+    let table_end: u64 = 8u64 + (chunks + 1u64) * 12u64
+    if table_end > end { return .None }
+    let (oids_len, data_len): (u64, u64) = (0u64, 0u64)
+    for i in 0u64..chunks {
+        let at: u64 = 8u64 + i * 12u64
+        let lo: u64 = std.bytes.load_u64_be(v, at + 4u64)
+        let hi: u64 = std.bytes.load_u64_be(v, at + 16u64)
+        if lo < table_end || hi < lo || hi > end { return .None }
+        let id: [u8] = v[at..at + 4u64]
+        if std.bytes.eq(id, b"OIDF") {
+            if hi - lo != FANOUT_BYTES { return .None }
+            l.fanout = lo
+        } else if std.bytes.eq(id, b"OIDL") {
+            l.oids = lo
+            oids_len = hi - lo
+        } else if std.bytes.eq(id, b"CDAT") {
+            l.data = lo
+            data_len = hi - lo
+        } else if std.bytes.eq(id, b"EDGE") {
+            l.edges = lo
+            l.edges_end = hi
+        }
+    }
+    if l.fanout == 0u64 || l.oids == 0u64 || l.data == 0u64 { return .None }
+    let last: u64 = 0u64
+    for b in 0u64..256u64 {
+        let n: u64 = std.bytes.load_u32_be(v, l.fanout + b * 4u64).to_u64()
+        if n < last { return .None }
+        last = n
+    }
+    l.count = last
+    if oids_len != last * w || data_len != last * (w + 16u64) { return .None }
+    .Some(l)
+}
+
+/// Returns `oid`'s parents and committer time, or `.None` when the graph lacks it.
+pub fn Graph.node(g: Graph, oid: git.Oid) -> Option<Node> {
+    if oid.format() != g.format { return .None }
+    let w: u64 = g.format.hash_len()
+    for i in 0u64..g.layers.len() {
+        if g.layers[i].find(oid, w) is .Some(row) { return g.read_row(i, row) }
+    }
+    .None
+}
+
+priv fn Layer.find(l: Layer, oid: git.Oid, w: u64) -> Option<u64> {
+    let v: [u8] = l.raw.view_of()
+    let b0: u64 = oid.byte(0u64).to_u64()
+    let lo: u64 = if b0 == 0u64 { 0u64 } else { std.bytes.load_u32_be(v, l.fanout + (b0 - 1u64) * 4u64).to_u64() }
+    let hi: u64 = std.bytes.load_u32_be(v, l.fanout + b0 * 4u64).to_u64()
+    while lo < hi {
+        let mid: u64 = lo + ((hi - lo) >> 1u64)
+        let c: i32 = git.pack.cmp_raw_oid(v, l.oids + mid * w, w, oid)
+        if c < 0i32 { lo = mid + 1u64 }
+        else if c > 0i32 { hi = mid }
+        else { return .Some(mid) }
+    }
+    .None
+}
+
+priv fn Graph.read_row(g: Graph, layer: u64, row: u64) -> Option<Node> {
+    let w: u64 = g.format.hash_len()
+    let v: [u8] = g.layers[layer].raw.view_of()
+    let at: u64 = g.layers[layer].data + row * (w + 16u64) + w
+    let first: u32 = std.bytes.load_u32_be(v, at)
+    let second: u32 = std.bytes.load_u32_be(v, at + 4u64)
+    // The low two bits of the generation word are bits 32 and 33 of the time.
+    let high: u64 = (std.bytes.load_u32_be(v, at + 8u64) & 3u32).to_u64()
+    let time: u64 = (high << 32u64) | std.bytes.load_u32_be(v, at + 12u64).to_u64()
+    let parents: Vec<git.Oid> = []
+    if first != NO_PARENT {
+        let .Some(p) = g.oid_at(first.to_u64()) else { return .None }
+        parents.push(p)
+    }
+    if (second & LAST_EDGE) != 0u32 {
+        // Three parents or more: all but the first are in the edge list.
+        let e: u64 = g.layers[layer].edges + (second & EDGE_MASK).to_u64() * 4u64
+        while true {
+            if e + 4u64 > g.layers[layer].edges_end { return .None }
+            let word: u32 = std.bytes.load_u32_be(v, e)
+            let .Some(p) = g.oid_at((word & EDGE_MASK).to_u64()) else { return .None }
+            parents.push(p)
+            if (word & LAST_EDGE) != 0u32 { break }
+            e += 4u64
+        }
+    } else if second != NO_PARENT {
+        let .Some(p) = g.oid_at(second.to_u64()) else { return .None }
+        parents.push(p)
+    }
+    .Some(Node { timestamp: time.to_i64(), parents: parents })
+}
+
+priv fn Graph.oid_at(g: Graph, pos: u64) -> Option<git.Oid> {
+    let w: u64 = g.format.hash_len()
+    for i in 0u64..g.layers.len() {
+        let base: u64 = g.layers[i].base
+        if pos >= base && pos < base + g.layers[i].count {
+            let at: u64 = g.layers[i].oids + (pos - base) * w
+            return git.Oid.try_from_bytes(g.format, g.layers[i].raw.view_of()[at..at + w])
+        }
+    }
+    .None
+}
diff --git a/pkg/git/object.blood b/pkg/git/object.blood
index 2a7d0e8..2d8349d 100644
--- a/pkg/git/object.blood
+++ b/pkg/git/object.blood
@@ -374,6 +374,7 @@ pub struct Store {
     priv packs: git.pack.Set
     priv extra_obj_dirs: Vec<str>
     priv shallow: std.Set<git.Oid>
+    priv graph: git.commit_graph.Lazy
     priv scratch: std.compress.deflate.InflateScratch
 }
 
@@ -428,12 +429,14 @@ pub fn Store.open(repo: git.Repo) -> Store needs { std.sys.Fs } fails { git.Erro
         if pack_dirs.admit(alt_packs_dir)? is .Some(dir) { packs.append_dir(dir)? }
     }
     let shallow: std.Set<git.Oid> = read_shallow(repo.common_dir, fmt)?
+    let graph: git.commit_graph.Lazy = git.commit_graph.Lazy.new(obj_dir, fmt, shallow.is_empty())
     Store {
         format: fmt,
         objects_dir: obj_dir,
         packs: packs,
         extra_obj_dirs: extra,
         shallow: shallow,
+        graph: graph,
         scratch: std.compress.deflate.InflateScratch.new(),
     }
 }
@@ -448,6 +451,7 @@ pub fn Store.open_dir(objects_dir: str, fmt: git.ObjectFormat) -> Store needs {
         packs: packs,
         extra_obj_dirs: [],
         shallow: std.Set.new(),
+        graph: git.commit_graph.Lazy.new(objects_dir, fmt, true),
         scratch: std.compress.deflate.InflateScratch.new(),
     }
 }
@@ -611,6 +615,12 @@ pub fn Store.read_commit(mut store: Store, oid: git.Oid) -> Commit needs { std.s
     parse_commit(store.format, obj.data.view_of())?
 }
 
+/// Returns `oid`'s parents and committer time from the commit-graph, when there is one that has
+/// it. `.None` says nothing about the commit: read it with [[Store.read_commit]].
+pub fn Store.graph_node(mut store: Store, oid: git.Oid) -> Option<git.commit_graph.Node> needs { std.sys.Fs } {
+    store.graph.node(oid)
+}
+
 /// Reads and parses an annotated tag by `oid`.
 pub fn Store.read_tag(mut store: Store, oid: git.Oid) -> Tag needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     let obj: Object = store.read(oid)?
diff --git a/pkg/git/pack.blood b/pkg/git/pack.blood
index 67828e5..2e0602c 100644
--- a/pkg/git/pack.blood
+++ b/pkg/git/pack.blood
@@ -171,7 +171,7 @@ pub fn Index.len(ix: Index) -> u64 { ix.count.to_u64() }
 
 /// Compares raw OID slice at `raw[off..off+w]` against `oid`.
 @inline(always)
-priv fn cmp_raw_oid(raw: [u8], off: u64, w: u64, oid: git.Oid) -> i32 {
+pub fn cmp_raw_oid(raw: [u8], off: u64, w: u64, oid: git.Oid) -> i32 {
     for i in 0u64..w {
         let a: u8 = raw[off + i]
         let b: u8 = oid.byte(i)
diff --git a/pkg/git/rev.blood b/pkg/git/rev.blood
index 9d87342..73c7414 100644
--- a/pkg/git/rev.blood
+++ b/pkg/git/rev.blood
@@ -207,7 +207,7 @@ priv fn rev_parse_expr_inner(
             cur = cid
             if steps > 0u64 {
                 remaining_hops -= steps
-                let commit: git.object.Commit = commit0
+                let commit: Seen = Seen.of(commit0)
                 for _ in 0u64..steps {
                     if store.is_shallow(cur) || commit.parents.len() == 0u64 {
                         fail git.Error.BadRevSpec
@@ -215,7 +215,7 @@ priv fn rev_parse_expr_inner(
                     let next: git.Oid = commit.parents[0u64]
                     rev_check_acyclic(mut seen, cur, next)?
                     cur = next
-                    commit = store.read_commit(cur)?
+                    commit = read_seen(mut store, cur)?
                 }
             }
         } else if c == '^' {
@@ -495,28 +495,41 @@ priv fn walk_update_counts(old_m: u8, new_m: u8, mut active: u64, mut inc_active
     else if was_inc && !now_inc { inc_active -= 1u64 }
 }
 
+/// A commit met by a walk. `commit` is absent when its node came from the commit-graph.
+priv struct Seen {
+    timestamp: i64
+    parents: Vec<git.Oid>
+    commit: Option<git.object.Commit>
+}
+
+priv fn Seen.of(move c: git.object.Commit) -> Seen {
+    Seen { timestamp: c.committer.timestamp, parents: c.parents.clone(), commit: .Some(c) }
+}
+
+/// Reads what a walk needs of `oid`, from the commit-graph when it has it.
+priv fn read_seen(mut store: git.object.Store, oid: git.Oid) -> Seen needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    if store.graph_node(oid) is .Some(n) { return Seen { timestamp: n.timestamp, parents: n.parents, commit: .None } }
+    Seen.of(store.read_commit(oid)?)
+}
+
 /// Returns `oid`'s committer timestamp, caching its commit in `commits` when absent.
 priv fn commit_ts_cached(
-    mut store: git.object.Store, mut commits: std.Map<git.Oid, git.object.Commit>, oid: git.Oid,
+    mut store: git.object.Store, mut commits: std.Map<git.Oid, Seen>, oid: git.Oid,
 ) -> i64 needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
-    if commits.get_view(oid) is .Some(c) { return c.committer.timestamp }
-    let pc: git.object.Commit = store.read_commit(oid)?
-    let ts: i64 = pc.committer.timestamp
+    if commits.get_view(oid) is .Some(c) { return c.timestamp }
+    let pc: Seen = read_seen(mut store, oid)?
+    let ts: i64 = pc.timestamp
     commits.insert(oid, pc)
     ts
 }
 
 /// Returns `oid`'s parents, caching its commit in `commits` when absent.
 priv fn commit_parents_cached(
-    mut store: git.object.Store, mut commits: std.Map<git.Oid, git.object.Commit>, oid: git.Oid,
+    mut store: git.object.Store, mut commits: std.Map<git.Oid, Seen>, oid: git.Oid,
 ) -> Vec<git.Oid> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
-    let parents: Vec<git.Oid> = []
-    if commits.get_view(oid) is .Some(c) {
-        for pi in 0u64..c.parents.len() { parents.push(c.parents[pi]) }
-        return parents
-    }
-    let pc: git.object.Commit = store.read_commit(oid)?
-    for pi in 0u64..pc.parents.len() { parents.push(pc.parents[pi]) }
+    if commits.get_view(oid) is .Some(c) { return c.parents.clone() }
+    let pc: Seen = read_seen(mut store, oid)?
+    let parents: Vec<git.Oid> = pc.parents.clone()
     commits.insert(oid, pc)
     parents
 }
@@ -526,7 +539,7 @@ priv fn commit_parents_cached(
 priv fn propagate_stale_seen(
     store: git.object.Store,
     mut flags: std.Map<git.Oid, u8>,
-    commits: std.Map<git.Oid, git.object.Commit>,
+    commits: std.Map<git.Oid, Seen>,
     mut heap: Vec<HeapItem>,
     start: git.Oid,
     mut seq: u64,
@@ -558,7 +571,7 @@ priv fn propagate_stale_seen(
             let stored: u8 = pm | FLAG_EXC | FLAG_STALE
             if !was_q && !has_exc_exp && (pm & FLAG_EXC) == 0u8 {
                 if commits.get_view(p) is .Some(pc) {
-                    heap_push(mut heap, HeapItem { timestamp: pc.committer.timestamp, seq: seq, oid: p })
+                    heap_push(mut heap, HeapItem { timestamp: pc.timestamp, seq: seq, oid: p })
                     seq += 1u64
                     stored = stored | FLAG_QUEUED
                 }
@@ -575,7 +588,7 @@ priv fn propagate_stale_seen(
 priv fn close_cached_exclusions(
     store: git.object.Store,
     mut flags: std.Map<git.Oid, u8>,
-    commits: std.Map<git.Oid, git.object.Commit>,
+    commits: std.Map<git.Oid, Seen>,
     heap: Vec<HeapItem>,
 ) {
     let seen: std.Set<git.Oid> = std.Set.new()
@@ -613,7 +626,7 @@ priv fn close_cached_exclusions(
 priv fn walk_mark_parent(
     mut store: git.object.Store,
     mut flags: std.Map<git.Oid, u8>,
-    mut commits: std.Map<git.Oid, git.object.Commit>,
+    mut commits: std.Map<git.Oid, Seen>,
     mut heap: Vec<HeapItem>,
     pid: git.Oid,
     add_bits: u8,
@@ -664,8 +677,31 @@ priv fn walk_mark_parent(
 /// remaining queued excluded commits without reading disk. Excluded commits are filtered out
 /// before ordering and `max_count` are applied, bounded by `max_visited`.
 pub fn Walk.walk(w: Walk, mut store: git.object.Store) -> Vec<Entry> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let commits: std.Map<git.Oid, Seen> = std.Map.new()
+    // In date order without exclusions every commit met is also returned: read them all once.
+    let read_all: bool = w.exclude.len() == 0u64 && !(w.options.order is SortOrder.Topo)
+    let oids: Vec<git.Oid> = w.order_oids(mut store, mut commits, read_all)?
+    let out: Vec<Entry> = Vec.with_capacity<Entry>(oids.len())
+    for oid in oids {
+        let known: Option<git.object.Commit> = if commits.remove(oid) is .Some(s) { s.commit } else { .None }
+        let c: git.object.Commit = if known is .Some(k) { k } else { store.read_commit(oid)? }
+        out.push(Entry { oid: oid, commit: c })
+    }
+    out
+}
+
+/// [[Walk.walk]] for a caller that needs only the OIDs (`git rev-list`). With a commit-graph it
+/// reads few commits or none.
+pub fn Walk.walk_oids(w: Walk, mut store: git.object.Store) -> Vec<git.Oid> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
+    let commits: std.Map<git.Oid, Seen> = std.Map.new()
+    w.order_oids(mut store, mut commits, false)?
+}
+
+/// The walk itself. `read_all` reads commits as objects even when the commit-graph has them.
+priv fn Walk.order_oids(
+    w: Walk, mut store: git.object.Store, mut commits: std.Map<git.Oid, Seen>, read_all: bool,
+) -> Vec<git.Oid> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     let flags: std.Map<git.Oid, u8> = std.Map.new()
-    let commits: std.Map<git.Oid, git.object.Commit> = std.Map.new()
     let heap: Vec<HeapItem> = []
     let seq: u64 = 0u64
     let active: u64 = 0u64
@@ -680,7 +716,7 @@ pub fn Walk.walk(w: Walk, mut store: git.object.Store) -> Vec<Entry> needs { std
             if (prev & FLAG_INC) == 0u8 {
                 flags.insert(cid, prev | FLAG_INC | FLAG_QUEUED)
                 let ts: i64 = c.committer.timestamp
-                commits.insert(cid, c)
+                commits.insert(cid, Seen.of(c))
                 heap_push(mut heap, HeapItem { timestamp: ts, seq: seq, oid: cid })
                 seq += 1u64
                 active += 1u64
@@ -709,6 +745,7 @@ pub fn Walk.walk(w: Walk, mut store: git.object.Store) -> Vec<Entry> needs { std
                 let pm: u8 = flags.get_cloned(pid) ?? 0u8
                 if (pm & FLAG_INC) == 0u8 {
                     flags.insert(pid, pm | FLAG_INC | FLAG_QUEUED)
+                    if read_all { commits.insert(pid, Seen.of(store.read_commit(pid)?)) }
                     let pts: i64 = commit_ts_cached(mut store, mut commits, pid)?
                     heap_push(mut heap, HeapItem { timestamp: pts, seq: seq, oid: pid })
                     seq += 1u64
@@ -719,13 +756,7 @@ pub fn Walk.walk(w: Walk, mut store: git.object.Store) -> Vec<Entry> needs { std
         if is_topo {
             return topo_order_entries(collected, commits, w.options.first_parent, w.options.max_count)
         }
-        let out: Vec<Entry> = Vec.with_capacity<Entry>(collected.len())
-        for oid in collected {
-            if commits.get_cloned(oid) is .Some(c) {
-                out.push(Entry { oid: oid, commit: c })
-            }
-        }
-        return out
+        return collected
     }
 
     let inc_active: u64 = 0u64
@@ -740,7 +771,7 @@ pub fn Walk.walk(w: Walk, mut store: git.object.Store) -> Vec<Entry> needs { std
             walk_update_counts(prev, new_m, mut active, mut inc_active)
             if (prev & FLAG_QUEUED) == 0u8 {
                 let ts: i64 = c.committer.timestamp
-                commits.insert(cid, c)
+                commits.insert(cid, Seen.of(c))
                 heap_push(mut heap, HeapItem { timestamp: ts, seq: seq, oid: cid })
                 seq += 1u64
             }
@@ -760,7 +791,7 @@ pub fn Walk.walk(w: Walk, mut store: git.object.Store) -> Vec<Entry> needs { std
             walk_update_counts(prev, new_m, mut active, mut inc_active)
             if (prev & FLAG_QUEUED) == 0u8 {
                 let ts: i64 = c.committer.timestamp
-                commits.insert(cid, c)
+                commits.insert(cid, Seen.of(c))
                 heap_push(mut heap, HeapItem { timestamp: ts, seq: seq, oid: cid })
                 seq += 1u64
             }
@@ -827,24 +858,17 @@ pub fn Walk.walk(w: Walk, mut store: git.object.Store) -> Vec<Entry> needs { std
     if is_topo {
         return topo_order_entries(kept, commits, w.options.first_parent, w.options.max_count)
     }
-    let out_cap: u64 = if w.options.max_count > 0u64 && w.options.max_count < kept.len() { w.options.max_count } else { kept.len() }
-    let out: Vec<Entry> = Vec.with_capacity<Entry>(out_cap)
-    for oid in kept {
-        if w.options.max_count > 0u64 && out.len() >= w.options.max_count { break }
-        if commits.get_cloned(oid) is .Some(c) {
-            out.push(Entry { oid: oid, commit: c })
-        }
-    }
-    out
+    if w.options.max_count > 0u64 && w.options.max_count < kept.len() { kept.truncate(w.options.max_count) }
+    kept
 }
 
 /// Kahn's topological sort over `collected` with committer-timestamp descending tie-breaking.
 priv fn topo_order_entries(
     collected: Vec<git.Oid>,
-    commits: std.Map<git.Oid, git.object.Commit>,
+    commits: std.Map<git.Oid, Seen>,
     first_parent: bool,
     max_count: u64,
-) -> Vec<Entry> {
+) -> Vec<git.Oid> {
     let in_deg: std.Map<git.Oid, u64> = std.Map.new()
     for oid in collected { in_deg.insert(oid, 0u64) }
     for oid in collected {
@@ -863,28 +887,25 @@ priv fn topo_order_entries(
     for oid in collected {
         if (in_deg.get_cloned(oid) ?? 1u64) == 0u64 {
             if commits.get_view(oid) is .Some(c) {
-                heap_push(mut ready, HeapItem { timestamp: c.committer.timestamp, seq: seq, oid: oid })
+                heap_push(mut ready, HeapItem { timestamp: c.timestamp, seq: seq, oid: oid })
                 seq += 1u64
             }
         }
     }
-    let out: Vec<Entry> = Vec.with_capacity<Entry>(collected.len())
+    let out: Vec<git.Oid> = Vec.with_capacity<git.Oid>(collected.len())
     while heap_pop(mut ready) is .Some(item) {
-        if commits.get_cloned(item.oid) is .Some(c) {
-            let plim: u64 = if first_parent && c.parents.len() > 1u64 { 1u64 } else { c.parents.len() }
-            let parents: Vec<git.Oid> = []
-            for pi in 0u64..plim { parents.push(c.parents[pi]) }
-            out.push(Entry { oid: item.oid, commit: c })
-            if max_count > 0u64 && out.len() >= max_count { break }
-            for pid in parents {
-                if in_deg.get_cloned(pid) is .Some(d) {
-                    let nd: u64 = if d > 0u64 { d - 1u64 } else { 0u64 }
-                    in_deg.insert(pid, nd)
-                    if nd == 0u64 {
-                        if commits.get_view(pid) is .Some(pc) {
-                            heap_push(mut ready, HeapItem { timestamp: pc.committer.timestamp, seq: seq, oid: pid })
-                            seq += 1u64
-                        }
+        let parents: Vec<git.Oid> = if commits.get_view(item.oid) is .Some(c) { c.parents.clone() } else { continue }
+        if first_parent && parents.len() > 1u64 { parents.truncate(1u64) }
+        out.push(item.oid)
+        if max_count > 0u64 && out.len() >= max_count { break }
+        for pid in parents {
+            if in_deg.get_cloned(pid) is .Some(d) {
+                let nd: u64 = if d > 0u64 { d - 1u64 } else { 0u64 }
+                in_deg.insert(pid, nd)
+                if nd == 0u64 {
+                    if commits.get_view(pid) is .Some(pc) {
+                        heap_push(mut ready, HeapItem { timestamp: pc.timestamp, seq: seq, oid: pid })
+                        seq += 1u64
                     }
                 }
             }
@@ -908,7 +929,7 @@ priv const MB_ALL: u8 = 7u8
 priv fn prune_redundant_bases(
     mut store: git.object.Store,
     cands: Vec<git.Oid>,
-    mut commits: std.Map<git.Oid, git.object.Commit>,
+    mut commits: std.Map<git.Oid, Seen>,
     mut visited: u64,
 ) -> Vec<git.Oid> needs { std.sys.Fs } fails { git.Error, std.sys.IoError } {
     let cand_set: std.Set<git.Oid> = std.Set.new()
@@ -966,18 +987,18 @@ pub fn merge_bases(
     if a == b { return [a] }
 
     let marks: std.Map<git.Oid, u8> = std.Map.new()
-    let commits: std.Map<git.Oid, git.object.Commit> = std.Map.new()
+    let commits: std.Map<git.Oid, Seen> = std.Map.new()
     let heap: Vec<HeapItem> = []
     let seq: u64 = 0u64
 
     marks.insert(a, MB_A | MB_QUEUED)
     let tsa: i64 = ca.committer.timestamp
-    commits.insert(a, ca)
+    commits.insert(a, Seen.of(ca))
     heap_push(mut heap, HeapItem { timestamp: tsa, seq: seq, oid: a }); seq += 1u64
 
     marks.insert(b, MB_B | MB_QUEUED)
     let tsb: i64 = cb.committer.timestamp
-    commits.insert(b, cb)
+    commits.insert(b, Seen.of(cb))
     heap_push(mut heap, HeapItem { timestamp: tsb, seq: seq, oid: b }); seq += 1u64
 
     let active_non_stale: u64 = 2u64
@@ -999,8 +1020,8 @@ pub fn merge_bases(
         }
         if active_non_stale == 0u64 && (prop & MB_STALE) != 0u8 { break }
         if store.is_shallow(item.oid) { continue }
-        let .Some(c) = commits.get_cloned(item.oid) else { continue }
-        for pid in c.parents {
+        let parents: Vec<git.Oid> = if commits.get_view(item.oid) is .Some(c) { c.parents.clone() } else { continue }
+        for pid in parents {
             let pm: u8 = marks.get_cloned(pid) ?? 0u8
             let pbits: u8 = pm & MB_ALL
             let nbits: u8 = pbits | prop
diff --git a/pkg/git/rev_tests.blood b/pkg/git/rev_tests.blood
index f4ebc8a..4b6410f 100644
--- a/pkg/git/rev_tests.blood
+++ b/pkg/git/rev_tests.blood
@@ -704,3 +704,148 @@ test "merge_bases matches git on criss-cross, identical, disjoint, and shallow i
         assert disjoint_shallow_primary is .None
     }
 }
+
+// ---------------------------------------------------------------------------------------------
+// Commit-graph
+// ---------------------------------------------------------------------------------------------
+
+/// Builds 60 commits on `main` with a four-parent merge in the middle, two commits per second.
+/// Returns them oldest first.
+priv fn rt_graph_repo(dir: str, format: str) -> Vec<str> needs { std.test.Asserts, std.sys.Env, std.sys.Fs, std.sys.Process, std.sys.Stdio } fails { std.sys.IoError } {
+    std.sys.Fs.make_dir_all(dir)?
+    let _ = git_ok(dir, ["init", "-q", "-b", "main", "--object-format=${format}"])?
+    write_rel(dir, "f.txt", "0\n")?
+    let _ = git_ok(dir, ["add", "f.txt"])?
+    let tree: str = trim_nl(git_ok(dir, ["write-tree"])?.stdout)
+    let ids: Vec<str> = []
+    let sides: Vec<str> = []
+    for i in 0u64..60u64 {
+        let parents: Vec<str> = []
+        if i > 0u64 { parents.push(ids[i - 1u64].clone()) }
+        if i == 30u64 { for s in sides { parents.push(s.clone()) } }
+        ids.push(rt_commit(dir, tree, "c${i}", i / 2u64, parents)?)
+        if i >= 20u64 && i < 23u64 { sides.push(rt_commit(dir, tree, "side${i}", 11u64, [ids[i].clone()])?) }
+    }
+    let _ = git_ok(dir, ["update-ref", "refs/heads/main", ids[59u64].clone()])?
+    ids
+}
+
+/// Asserts that walks and merge bases of [[rt_graph_repo]] answer what git does, and returns every
+/// walk's OIDs. Git's order among equals of a topological walk is its own: compare that as a set.
+priv fn rt_assert_like_git(dir: str, ids: Vec<str>) -> Vec<str> needs { std.test.Asserts, std.sys.Env, std.sys.Fs, std.sys.Process, std.sys.Stdio } fails { git.Error, std.sys.IoError } {
+    let head: Oid = Oid.parse(ids[59u64])?
+    let old: Oid = Oid.parse(ids[25u64])?
+    let all: Vec<str> = []
+    for topo in [false, true] {
+        for hide in [false, true] {
+            for n in [0u64, 7u64, 33u64] {
+                let words: Vec<str> = ["rev-list", ids[59u64].clone()]
+                if topo { words.push("--topo-order") }
+                if hide { words.push("^${ids[25u64]}") }
+                if n > 0u64 { words.push("-n${n}") }
+                let want: Vec<str> = non_empty_lines(git_ok(dir, words)?.stdout)
+                let order: git.rev.SortOrder = if topo { .Topo } else { .CommitDate }
+                let w: git.rev.Walk = git.rev.Walk.new(git.rev.WalkOptions { max_count: n, order: order })
+                w.push(head)
+                if hide { w.hide(old) }
+                let store: git.object.Store = git.object.Store.open(open(dir)?)?
+                let oids: Vec<str> = []
+                for id in w.walk_oids(mut store)? { oids.push(id.to_hex()) }
+                let entries: Vec<str> = []
+                for e in w.walk(mut store)? {
+                    entries.push(e.oid.to_hex())
+                    assert store.read_commit(e.oid)?.message == e.commit.message
+                }
+                rt_assert_hex_eq(entries, oids)
+                if !topo { rt_assert_hex_eq(oids, want) }
+                else if n == 0u64 { rt_assert_hex_eq(rt_sorted(oids), rt_sorted(want)) }
+                for o in oids { all.push(o.clone()) }
+            }
+        }
+    }
+    let repo: Repo = open(dir)?
+    let store: git.object.Store = git.object.Store.open(repo)?
+    assert git.rev.merge_base(mut store, old, head)? == .Some(old)
+    assert git.rev.rev_parse(repo, mut store, "HEAD~57")?.to_hex() == ids[2u64]
+    all
+}
+
+priv fn rt_bytes(xs: [u8]) -> Vec<u8> {
+    let out: Vec<u8> = Vec.with_capacity_u8(xs.len)
+    for b in xs { out.push(b) }
+    out
+}
+
+/// Deletes the loose object of commit `id`.
+priv fn rt_drop_object(dir: str, id: str) needs { std.sys.Fs } fails { std.sys.IoError } {
+    std.sys.Fs.remove(std.path.join(dir, ".git/objects/${id[0u64..2u64]}/${id[2u64..id.len()]}"))?
+}
+
+test "commit-graph walks match git and read no commit that the graph has" {
+    provide { std.sys.SystemEnv, std.sys.SystemFs, std.sys.SystemProcess, std.sys.SystemStdio } {
+        for format in ["sha1", "sha256"] {
+            for split in [false, true] {
+                let tmp: std.r#test.TempDir = std.r#test.TempDir.with_prefix("blood-git-graph")?
+                defer std.r#test.TempDir.close_quiet(move tmp)
+                let dir: str = std.path.join(tmp.path(), "r")
+                let ids: Vec<str> = rt_graph_repo(dir, format)?
+                let plain: Vec<str> = rt_assert_like_git(dir, ids)?
+                if split {
+                    // Two layers: the second names parents that are in the first.
+                    let _ = git_ok(dir, ["update-ref", "refs/heads/main", ids[28u64].clone()])?
+                    let _ = git_ok(dir, ["commit-graph", "write", "--reachable", "--split=no-merge"])?
+                    let _ = git_ok(dir, ["update-ref", "refs/heads/main", ids[59u64].clone()])?
+                    let _ = git_ok(dir, ["commit-graph", "write", "--reachable", "--split=no-merge"])?
+                    let chain: str = std.text.from_utf8_lossy(std.sys.Fs.read_regular_bounded(std.path.join(dir, ".git/objects/info/commit-graphs/commit-graph-chain"), 4096u64)?.view_of())
+                    assert non_empty_lines(chain).len() == 2u64
+                } else {
+                    let _ = git_ok(dir, ["commit-graph", "write", "--reachable"])?
+                }
+                rt_assert_hex_eq(rt_assert_like_git(dir, ids)?, plain)
+
+                // Only the graph still knows this commit.
+                rt_drop_object(dir, ids[5u64])?
+                let store: git.object.Store = git.object.Store.open(open(dir)?)?
+                let w: git.rev.Walk = git.rev.Walk.new(git.rev.WalkOptions.default())
+                w.push(Oid.parse(ids[59u64])?)
+                assert w.walk_oids(mut store)?.len() == 63u64
+            }
+        }
+    }
+}
+
+test "commit-graph that is damaged or cut by a shallow boundary is not used" {
+    provide { std.sys.SystemEnv, std.sys.SystemFs, std.sys.SystemProcess, std.sys.SystemStdio } {
+        let tmp: std.r#test.TempDir = std.r#test.TempDir.with_prefix("blood-git-graph-bad")?
+        defer std.r#test.TempDir.close_quiet(move tmp)
+        let dir: str = std.path.join(tmp.path(), "r")
+        let ids: Vec<str> = rt_graph_repo(dir, "sha1")?
+        let _ = git_ok(dir, ["commit-graph", "write", "--reachable"])?
+        let path: str = std.path.join(dir, ".git/objects/info/commit-graph")
+        let good: Vec<u8> = std.sys.Fs.read_regular_bounded(path, 1_048_576u64)?.into_vec()
+        let some: Oid = Oid.parse(ids[30u64])?
+
+        // No cut and no changed byte may do worse than answer nothing or another commit.
+        for n in 0u64..good.len() {
+            assert git.commit_graph.parse(.Sha1, [std.bytes.Bytes.from_vec(rt_bytes(good.view_of()[0u64..n]))]) is .None
+        }
+        for at in 0u64..good.len() {
+            let bad: Vec<u8> = good.clone()
+            bad[at] = bad[at] ^ 0xFFu8
+            if git.commit_graph.parse(.Sha1, [std.bytes.Bytes.from_vec(rt_bytes(bad.view_of()))]) is .Some(g) { let _ = g.node(some) }
+        }
+        let half: Vec<u8> = good.clone()
+        half.truncate(good.len() / 2u64)
+        std.sys.Fs.remove(path)?
+        std.sys.Fs.write_atomic(path, half.view_of())?
+        let w: git.rev.Walk = git.rev.Walk.new(git.rev.WalkOptions.default())
+        w.push(Oid.parse(ids[59u64])?)
+        let store: git.object.Store = git.object.Store.open(open(dir)?)?
+        assert w.walk_oids(mut store)?.len() == 63u64
+
+        std.sys.Fs.write_atomic(path, good.view_of())?
+        write_rel(dir, ".git/shallow", "${ids[35u64]}\n")?
+        let cut: git.object.Store = git.object.Store.open(open(dir)?)?
+        assert w.walk_oids(mut cut)?.len() == 25u64
+    }
+}
```

</details>
