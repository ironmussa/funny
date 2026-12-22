/**
 * One string of the top dictionary of a binary property list (`bplist00`), the
 * form most macOS apps keep their `Info.plist` in. Layout: objects, a table of
 * their offsets, and a 32-byte trailer that says where the table is.
 */

const TRAILER_BYTES = 32;
const ASCII = 0x5;
const UTF16 = 0x6;
const DICT = 0xd;

interface PlistObject {
  kind: number;
  /** Characters of a string, entries of a dictionary. */
  count: number;
  /** Where its data starts. */
  at: number;
}

function objectAt(plist: Buffer, offset: number): PlistObject {
  const marker = plist.readUInt8(offset);
  const kind = marker >> 4;
  const low = marker & 0x0f;
  if (low !== 0x0f) return { kind, count: low, at: offset + 1 };
  // A longer one: the count follows as an integer of 2^n bytes.
  const bytes = 1 << (plist.readUInt8(offset + 1) & 0x0f);
  return { kind, count: plist.readUIntBE(offset + 2, bytes), at: offset + 2 + bytes };
}

function stringOf(plist: Buffer, { kind, count, at }: PlistObject): string | null {
  if (kind === ASCII) return plist.toString('latin1', at, at + count);
  if (kind !== UTF16) return null;
  return Buffer.from(plist.subarray(at, at + count * 2))
    .swap16()
    .toString('utf16le');
}

/** The value of `key` when it is a string; null for anything else, a damaged file included. */
export function binaryPlistString(plist: Buffer, key: string): string | null {
  try {
    const trailer = plist.length - TRAILER_BYTES;
    const offsetBytes = plist.readUInt8(trailer + 6);
    const refBytes = plist.readUInt8(trailer + 7);
    const top = Number(plist.readBigUInt64BE(trailer + 16));
    const table = Number(plist.readBigUInt64BE(trailer + 24));
    const object = (index: number) =>
      objectAt(plist, plist.readUIntBE(table + index * offsetBytes, offsetBytes));
    const dict = object(top);
    if (dict.kind !== DICT) return null;
    const ref = (entry: number) => plist.readUIntBE(dict.at + entry * refBytes, refBytes);
    for (let entry = 0; entry < dict.count; entry += 1) {
      if (stringOf(plist, object(ref(entry))) === key) {
        return stringOf(plist, object(ref(dict.count + entry)));
      }
    }
    return null;
  } catch {
    return null;
  }
}
