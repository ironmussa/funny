//! What the index holds that differs from HEAD, read in one pass.
//!
//! The scans used to look every index entry up in the HEAD tree by its path,
//! which decodes each folder's tree object once per file in it. Here each tree
//! object is read once, and a folder the index already knows as equal to HEAD
//! (its cached tree id, which git keeps after a commit or a checkout) is not
//! read at all: with nothing staged, no tree object is.

use std::collections::HashMap;
use std::ops::Range;

use gix::bstr::{BStr, BString, ByteSlice, ByteVec};
use gix::index::{entry::Mode, extension};

/// A file of HEAD outside the folders the index equals.
struct HeadFile {
  id: gix::ObjectId,
  is_submodule: bool,
  in_index: bool,
}

/// An index entry whose content is not HEAD's.
pub struct StagedEntry {
  /// Its position in `index.entries()`.
  pub index: usize,
  /// The blob HEAD holds at that path; `None` when HEAD has no such file.
  pub head_id: Option<gix::ObjectId>,
}

/// A file of HEAD the index no longer has.
pub struct StagedDeletion {
  pub path: BString,
  pub id: gix::ObjectId,
  pub is_submodule: bool,
}

#[derive(Default)]
pub struct HeadIndexDiff {
  /// In index order. A path in conflict has one entry per stage.
  pub entries: Vec<StagedEntry>,
  /// Sorted by path.
  pub deletions: Vec<StagedDeletion>,
}

struct Walk<'a> {
  repo: &'a gix::Repository,
  index: &'a gix::index::State,
  files: HashMap<BString, HeadFile>,
  /// Ranges of `index.entries()` known to equal HEAD, in index order.
  equal: Vec<Range<usize>>,
}

impl Walk<'_> {
  /// Read the HEAD tree `id` at `prefix` ("" or "folder/"), unless `cached`
  /// (the index's own record of that folder) is valid and has the same id.
  fn tree(
    &mut self,
    id: gix::ObjectId,
    prefix: &BStr,
    cached: Option<&extension::Tree>,
  ) -> napi::Result<()> {
    if cached.is_some_and(|tree| tree.num_entries.is_some() && tree.id == id) {
      self.equal.extend(self.index.prefixed_entries_range(prefix));
      return Ok(());
    }
    let read_error = |e: String| napi::Error::from_reason(format!("Failed to walk HEAD tree: {e}"));
    let tree = self
      .repo
      .find_tree(id)
      .map_err(|e| read_error(e.to_string()))?;
    for entry in tree.iter() {
      let entry = entry.map_err(|e| read_error(e.to_string()))?;
      let name = entry.filename();
      let mut path = BString::from(prefix.to_vec());
      path.push_str(name);
      if entry.mode().is_tree() {
        path.push_byte(b'/');
        let child = cached.and_then(|tree| {
          tree
            .children
            .iter()
            .find(|child| child.name.as_slice() == name.as_bytes())
        });
        self.tree(entry.object_id(), path.as_bstr(), child)?;
      } else {
        self.files.insert(
          path,
          HeadFile {
            id: entry.object_id(),
            is_submodule: entry.mode().is_commit(),
            in_index: false,
          },
        );
      }
    }
    Ok(())
  }
}

/// Compare the index with HEAD's tree; without a HEAD every entry is new.
/// Contents only: a changed mode is not a difference.
pub fn diff_head_index(
  repo: &gix::Repository,
  head_tree: Option<&gix::Tree<'_>>,
  index: &gix::index::State,
) -> napi::Result<HeadIndexDiff> {
  let mut walk = Walk {
    repo,
    index,
    files: HashMap::new(),
    equal: Vec::new(),
  };
  if let Some(tree) = head_tree {
    walk.tree(tree.id, b"".as_bstr(), index.tree())?;
  }
  let Walk {
    mut files,
    mut equal,
    ..
  } = walk;
  // Trees order "a-b" and "a/" differently from the index's plain paths.
  equal.sort_by_key(|range| range.start);

  let mut diff = HeadIndexDiff::default();
  let mut compare = |range: Range<usize>| {
    for position in range {
      let entry = &index.entries()[position];
      let path = entry.path(index);
      let head_id = match files.get_mut(path) {
        Some(file) => {
          file.in_index = true;
          Some(file.id)
        }
        // A folder kept whole in a sparse index.
        None if entry.mode == Mode::DIR => head_tree
          .and_then(|tree| tree.lookup_entry_by_path(path.to_str_lossy().as_ref()).ok()?)
          .map(|found| found.object_id()),
        None => None,
      };
      if head_id != Some(entry.id) {
        diff.entries.push(StagedEntry {
          index: position,
          head_id,
        });
      }
    }
  };
  let mut next = 0;
  for range in equal {
    compare(next..range.start);
    next = range.end;
  }
  compare(next..index.entries().len());

  diff.deletions = files
    .into_iter()
    .filter(|(_, file)| !file.in_index)
    .map(|(path, file)| StagedDeletion {
      path,
      id: file.id,
      is_submodule: file.is_submodule,
    })
    .collect();
  diff.deletions.sort_by(|a, b| a.path.cmp(&b.path));
  Ok(diff)
}
