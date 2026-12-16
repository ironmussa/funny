/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * A run stores its pull request as the URL the agent reported. Its number is
 * read from that URL.
 */

const PR_NUMBER = /\/pull\/(\d+)(?:$|[/?#])/;

/** The number of a pull request from its URL, or null. */
export function prNumberOf(url: string | null): number | null {
  const number = url ? Number(PR_NUMBER.exec(url)?.[1]) : NaN;
  return Number.isInteger(number) ? number : null;
}
