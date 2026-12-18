/**
 * Board documents (openspec board-artifacts): the pure part of a board write.
 * Whiteboard's own package parses an edit, applies it and validates the
 * result, so the canvas draws exactly what the server accepted. On top of it
 * funny refuses what it cannot draw without the code or a host resource: block
 * kinds outside `BOARD_BLOCK_TYPES`, source anchors, pins and `whiteboard:`
 * links (design D3).
 *
 * The agent sends JSON text: `parseBoardEdit` / `parseBoardBlocks` are the
 * boundary, and everything after them works on Whiteboard's own types.
 */

import { randomBytes } from 'node:crypto';

import {
  applyEdit,
  checkReferences,
  documentSchema,
  editSchema,
  elements,
  summarizeEdit,
  type Applied,
  type Block,
  type Edit,
} from '@dev.fast/whiteboard-document';
import {
  BOARD_BLOCK_TYPES,
  BOARD_MAX_DOCUMENT_BYTES,
  type BoardEditSummary,
} from '@funny/shared/contracts/artifacts';
import { errorMessage } from '@funny/shared/errors';
import { isJsonObject, type JsonValue } from '@funny/shared/json';
import { parseStoredJson } from '@funny/shared/json-validation';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { isString } from '../../lib/value-guards.js';

export type BoardDocument = Block[];
export type BoardEdit = Edit;

const ALLOWED_BLOCKS: ReadonlySet<string> = new Set(BOARD_BLOCK_TYPES);
/** Unit types that live inside an allowed block. */
const UNIT_TYPES: ReadonlySet<string> = new Set(['step', 'flow_node', 'flow_edge']);
const WHITEBOARD_LINK = /whiteboard:(?:source|board)\//;
const json = z.json();

export interface AppliedBoardEdit {
  document: BoardDocument;
  summary: BoardEditSummary | undefined;
  /** The element the edit landed on and any children it wrote, for the agent's next edit. */
  applied: Applied;
}

/** Ids unique within a document: `<prefix>-<8 base36>`. */
function allocatorFor(document: BoardDocument): (prefix: string) => string {
  const taken = new Set(JSON.stringify(document).match(/"id":"[^"]+"/g) ?? []);
  return (prefix) => {
    for (;;) {
      const id = `${prefix}-${randomBytes(6).readUIntBE(0, 6).toString(36).slice(0, 8)}`;
      const key = `"id":"${id}"`;
      if (!taken.has(key)) {
        taken.add(key);
        return id;
      }
    }
  };
}

function zodMessage(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) =>
      issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    )
    .join('; ');
}

/** Why a block's own field cannot be drawn, or null. */
function fieldRefusal(path: string, key: string, field: JsonValue): string | null {
  if (key === 'pins') return `${path}.pins: pins name code, which funny boards do not quote`;
  if (key === 'source') {
    return `${path}.source: source anchors are not available on funny boards; use explanation or code`;
  }
  if (key === 'attachments' && Array.isArray(field) && field.length > 0) {
    return `${path}.attachments: code attachments are not available on funny boards`;
  }
  return null;
}

/** Why a block of this type cannot be drawn, or null. */
function kindRefusal(path: string, type: JsonValue | undefined): string | null {
  if (!isString(type) || ALLOWED_BLOCKS.has(type) || UNIT_TYPES.has(type)) return null;
  return `${path}: "${type}" blocks are not available on funny boards (allowed: ${BOARD_BLOCK_TYPES.join(', ')})`;
}

/** The first refusal of a list of values, or null. */
function firstRefusal(
  entries: Array<[string, JsonValue]>,
  refuse: (path: string, value: JsonValue) => string | null,
): string | null {
  for (const [path, value] of entries) {
    const found = refuse(path, value);
    if (found) return found;
  }
  return null;
}

/** Why funny cannot draw this JSON, or null. Walks every element. */
function boardRefusal(value: JsonValue, path = 'document', inBlockList = true): string | null {
  if (isString(value)) {
    return WHITEBOARD_LINK.test(value)
      ? `${path}: links to code or to other boards (whiteboard:) are not available on funny boards`
      : null;
  }
  if (Array.isArray(value)) {
    return firstRefusal(
      value.map((item, index) => [`${path}[${index}]`, item]),
      (itemPath, item) => boardRefusal(item, itemPath, inBlockList),
    );
  }
  if (!isJsonObject(value)) return null;
  const kind = inBlockList ? kindRefusal(path, value.type) : null;
  if (kind) return kind;
  return firstRefusal(
    Object.entries(value).map(([key, field]) => [key, field]),
    (key, field) =>
      fieldRefusal(path, key, field) ?? boardRefusal(field, `${path}.${key}`, key === 'children'),
  );
}

/** JSON text, parsed, then refused when funny cannot draw it. */
function drawableJson(text: string, what: string): Result<JsonValue, string> {
  const parsed = parseStoredJson(json, text, `The ${what}`);
  if (!parsed.ok) return err(parsed.error);
  // An edit's own fields are not blocks; its `content` is checked as one below.
  const refusal = boardRefusal(parsed.value, what, what !== 'edit');
  return refusal ? err(refusal) : ok(parsed.value);
}

/** One edit, from the agent's JSON text. */
export function parseBoardEdit(text: string): Result<BoardEdit, string> {
  if (!text.trim()) return err('The edit is empty');
  return drawableJson(text, 'edit').andThen((value) => {
    // Refuse a block kind funny does not hold before the schema, so it is named
    // as such rather than by the validator's field errors.
    const content = isJsonObject(value) ? value.content : undefined;
    const kind = content === undefined ? null : boardRefusal([content], 'content');
    if (kind) return err(kind.replace(/^content\[0\]/, 'content'));
    const parsed = editSchema.safeParse(value);
    return parsed.success ? ok(parsed.data) : err(zodMessage(parsed.error));
  });
}

/** A new board's blocks, from the agent's JSON text: each one an insert. */
export function parseBoardBlocks(text: string | undefined): Result<BoardEdit[], string> {
  if (text === undefined || !text.trim()) return ok([]);
  return drawableJson(text, 'document').andThen((value) => {
    if (!Array.isArray(value)) return err('A board document is a list of blocks');
    const edits: BoardEdit[] = [];
    for (const [index, content] of value.entries()) {
      const parsed = editSchema.safeParse({ type: 'insert', content });
      if (!parsed.success) return err(`document[${index}]: ${zodMessage(parsed.error)}`);
      edits.push(parsed.data);
    }
    return ok(edits);
  });
}

/** Validate a whole document, as Whiteboard and funny require, and limit its size. */
function checkedDocument(candidate: BoardDocument): Result<BoardDocument, string> {
  const parsed = documentSchema.safeParse(candidate);
  if (!parsed.success) return err(zodMessage(parsed.error));
  const document = parsed.data;
  try {
    checkReferences(document);
  } catch (error) {
    return err(errorMessage(error));
  }
  const text = JSON.stringify(document);
  const refusal = drawableJson(text, 'document');
  if (refusal.isErr()) return err(refusal.error);
  const bytes = Buffer.byteLength(text);
  if (bytes > BOARD_MAX_DOCUMENT_BYTES) {
    return err(
      `A board document has at most ${BOARD_MAX_DOCUMENT_BYTES / 1024} KB as JSON; this one has ${Math.ceil(bytes / 1024)} KB`,
    );
  }
  return ok(document);
}

/** Apply one edit to a copy of `current`; the result is valid or an error saying why. */
export function applyBoardEdit(
  current: BoardDocument,
  edit: BoardEdit,
): Result<AppliedBoardEdit, string> {
  const document = structuredClone(current);
  const before = elements(structuredClone(current));
  let applied: Applied;
  try {
    applied = applyEdit(document, edit, allocatorFor(document));
  } catch (error) {
    return err(errorMessage(error));
  }
  return checkedDocument(document).map((checked) => ({
    document: checked,
    summary: summarizeEdit(edit, applied, before, elements(checked)),
    applied,
  }));
}

/** A new board's first document: its blocks written as inserts, so each gets an id. */
export function initialBoardDocument(inserts: BoardEdit[]): Result<BoardDocument, string> {
  let document: BoardDocument = [];
  for (const insert of inserts) {
    const applied = applyBoardEdit(document, insert);
    if (applied.isErr()) return err(applied.error);
    document = applied.value.document;
  }
  return checkedDocument(document);
}

/** A stored board document, read back. */
export function storedBoardDocument(text: string, label: string): Result<BoardDocument, string> {
  const parsed = parseStoredJson(documentSchema, text, label);
  return parsed.ok ? ok(parsed.value) : err(parsed.error);
}
