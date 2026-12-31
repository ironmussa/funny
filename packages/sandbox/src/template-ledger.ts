import type { ResultAsync } from 'neverthrow';

/** A runner template this server built. */
export interface OwnTemplate {
  /** The provider's reference to it (`TemplateRef.ref`). */
  ref: string;
  /** The server build it was made for. */
  version: string;
}

/**
 * The runner templates THIS server built, per provider account. A provider
 * account can serve several funny servers, and nothing in a template's name
 * says whose it is, so this record is the only thing that allows deleting one.
 * The host keeps it across restarts.
 */
export interface TemplateLedger {
  record(accountKey: string, template: OwnTemplate): ResultAsync<void, string>;
  list(accountKey: string): ResultAsync<OwnTemplate[], string>;
  /** Only once the provider confirmed the template is gone. */
  forget(accountKey: string, ref: string): ResultAsync<void, string>;
}
