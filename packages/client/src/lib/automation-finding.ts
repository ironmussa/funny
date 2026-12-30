import { automationFindingLine } from '@funny/shared/contracts/automations';
import { isJsonObject, type JsonValue } from '@funny/shared/json';
import { parseStoredJson } from '@funny/shared/json-validation';

/**
 * A finding of an automation's check, to read. A check prints one line per
 * finding: plain text, or a JSON object with an `id` and whatever else that
 * check measures, so its other fields are shown by their own names.
 */
interface ReadableFinding {
  title: string;
  /** Its single values, on one line: `copies 1`. */
  facts: string[];
  /** Its lists, each item as text. */
  lists: Array<{ label: string; items: string[]; more: number }>;
}

const MAX_ITEMS = 5;
const MAX_TEXT = 200;

/** The id of a line the server cut, which is no longer JSON. */
const CUT_ID = /^\{"id":"(?:[^"\\]|\\.)+"/;

const clip = (text: string) =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text;

/** `commitsIn6Months` as `commits in 6 months`. */
const labelOf = (key: string) =>
  key
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();

const isEmpty = (value: JsonValue) =>
  value === null || value === '' || (Array.isArray(value) && value.length === 0);

function textOf(value: JsonValue): string {
  if (Array.isArray(value)) return value.map(textOf).join(', ');
  if (isJsonObject(value)) {
    return Object.entries(value)
      .filter(([, inner]) => !isEmpty(inner))
      .map(([key, inner]) => `${labelOf(key)} ${textOf(inner)}`)
      .join(' · ');
  }
  return String(value);
}

export function readFinding(content: string): ReadableFinding {
  const plain = (title: string): ReadableFinding => ({ title, facts: [], lists: [] });
  if (!content.startsWith('{')) return plain(content);
  const parsed = parseStoredJson(automationFindingLine, content, 'finding');
  if (!parsed.ok) {
    const id = CUT_ID.exec(content)?.[0];
    const cut = id ? parseStoredJson(automationFindingLine, `${id}}`, 'finding id') : null;
    return plain(cut?.ok ? cut.value.id : content);
  }
  const { id, ...fields } = parsed.value;
  const finding = plain(id);
  for (const [key, value] of Object.entries(fields)) {
    if (isEmpty(value)) continue;
    const label = labelOf(key);
    if (Array.isArray(value)) {
      finding.lists.push({
        label,
        items: value.slice(0, MAX_ITEMS).map((item) => clip(textOf(item))),
        more: Math.max(0, value.length - MAX_ITEMS),
      });
    } else {
      finding.facts.push(clip(`${label} ${textOf(value)}`));
    }
  }
  return finding;
}
