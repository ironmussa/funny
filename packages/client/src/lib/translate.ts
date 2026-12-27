/**
 * i18next's `t`, or a stand-in of it in a test: a key, with or without its
 * interpolation values. i18next 27 types a call without values as its own
 * overload, so `t` no longer fits one signature with an optional parameter.
 */
export interface Translate {
  (key: string): string;
  (key: string, values: { [name: string]: string | number }): string;
}
