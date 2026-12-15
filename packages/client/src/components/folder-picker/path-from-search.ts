/**
 * The folder a filter text names, when the text is an absolute path
 * (`/mnt/data`, `C:\Users`, `C:/Users`, `\\server\share`); null when it is a
 * name to filter by.
 */
export function pathFromSearch(text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  if (value.startsWith('/')) return value;
  if (/^[A-Za-z]:[\\/]/.test(value)) return value;
  if (value.startsWith('\\\\')) return value;
  return null;
}
