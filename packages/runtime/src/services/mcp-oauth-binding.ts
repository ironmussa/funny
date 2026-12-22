/**
 * What ties an MCP sign-in to the server its token is for. The MCP server, whose
 * URL may come from a repository's `.mcp.json`, names the authorization server,
 * so a malicious one can name somebody else's and be handed a token for it.
 */

import { badRequest } from '@funny/shared/errors';

/** The hosts a member must agree on before the sign-in page opens. */
export interface SignInConfirmation {
  /** The MCP server's host: it receives the token. */
  serverHost: string;
  /** The other hosts the sign-in goes through. */
  signInHosts: string[];
}

/** The endpoints of the authorization server's metadata this flow uses. */
interface SignInEndpoints {
  issuer?: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
}

const withSlash = (path: string) => (path.endsWith('/') ? path : `${path}/`);

/**
 * The `resource` (RFC 8707) the token is asked for: the one the server's own
 * metadata states when it covers `serverUrl`, else the server's URL. Metadata
 * for another resource is refused.
 */
export function tokenResource(serverUrl: string, stated: string | undefined): string {
  const server = new URL(serverUrl);
  server.hash = '';
  if (!stated) return server.toString();
  const resource = URL.canParse(stated) ? new URL(stated) : null;
  const covers =
    resource?.origin === server.origin &&
    withSlash(server.pathname).startsWith(withSlash(resource.pathname));
  if (!covers) {
    throw badRequest(
      `The MCP server ${server.host} states another resource in its sign-in metadata (${stated}). Sign-in was stopped.`,
    );
  }
  return stated;
}

function webUrl(value: string, name: string): URL {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol === 'https:' || url?.protocol === 'http:') return url;
  throw badRequest(`The authorization server states an invalid ${name}.`);
}

/** The page the member signs in on. Only a web page: a browser window opens it. */
export function authorizationUrl(endpoint: string, params: Record<string, string>): string {
  const url = webUrl(endpoint, 'authorization endpoint');
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}

/** What to confirm; absent when the whole sign-in stays on the MCP server's host. */
export function signInConfirmation(
  serverUrl: string,
  endpoints: SignInEndpoints,
): SignInConfirmation | undefined {
  const serverHost = new URL(serverUrl).host;
  const hosts = [
    webUrl(endpoints.authorization_endpoint, 'authorization endpoint').host,
    webUrl(endpoints.token_endpoint, 'token endpoint').host,
  ];
  if (endpoints.issuer) hosts.push(webUrl(endpoints.issuer, 'issuer').host);
  if (endpoints.registration_endpoint) {
    hosts.push(webUrl(endpoints.registration_endpoint, 'registration endpoint').host);
  }
  const signInHosts = [...new Set(hosts)].filter((host) => host !== serverHost);
  return signInHosts.length > 0 ? { serverHost, signInHosts } : undefined;
}
