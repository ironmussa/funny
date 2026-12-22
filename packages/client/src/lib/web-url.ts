/** Whether `value` is a web address: the only kind a link another party chose may open. */
export function isWebUrl(value: string): boolean {
  return URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol);
}
