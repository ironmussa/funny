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
blood pkg lock && blood build repro.main -o repro
B=$PWD/repro
export HOME=$(mktemp -d) XDG_CONFIG_HOME= GIT_CONFIG_NOSYSTEM=1
git config --global user.name t; git config --global user.email t@t

# 1. line endings
git init -q $HOME/crlf; cd $HOME/crlf
git config core.autocrlf true
printf 'one\r\ntwo\r\n' > a.txt
git add a.txt; git commit -qm first
touch -d 2001-01-01 a.txt        # the index's stat data no longer matches, so the content is read
$B .; git status --porcelain

# 2. global ignore file
git init -q $HOME/ign; cd $HOME/ign
echo .DS_Store > $HOME/.ignore_all
git config --global core.excludesFile $HOME/.ignore_all
touch .DS_Store
$B .; git status --porcelain
```

**Expected vs actual**

- Expected: no entries in both cases, as `git status` answers.
- Actual:
  1. ` M a.txt`. The same happens without the setting when `.gitattributes` has `*.txt text eol=crlf`.
  2. `?? .DS_Store`. The same happens with the default file, `~/.config/git/ignore`.

**Cause**

1. When a file's stat data does not match the index, `pkg/git/diff.blood` hashes its bytes as they are on disk (`git.Oid.hash_object(fmt, git.ObjectKind.Blob, raw.view_of())`). Git first turns CRLF into LF when `core.autocrlf` or the `text` / `eol` attributes say so.
2. `pkg/git/status.blood` loads `.git/info/exclude` and `.gitignore` only.

**Possible change** (not tried)

1. Before the hash, apply the CRLF to LF conversion those settings ask for. If that is out of scope, a line in the documentation of `status` would help.
2. `pkg/walk` already has the pieces: `walk.resolve_global_ignore` finds the file and `walk.Tier.Global` gives it the lowest precedence. `status` could load it where it calls `load_exclude_file`, or take its path from the caller.

**Kind**

- `std/` or `pkg/` bug (wrong result)

Found, measured and written with AI assistance (Claude Code).
