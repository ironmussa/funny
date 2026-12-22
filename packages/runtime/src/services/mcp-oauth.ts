/**
 * @domain subdomain: Extensions
 * @domain subdomain-type: generic
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import { randomBytes, createHash } from 'crypto';

import { badRequest, internal, type DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { log } from '../lib/logger.js';
import { safeFetch } from '../lib/ssrf-guard.js';
import {
  authorizationUrl,
  signInConfirmation,
  tokenResource,
  type SignInConfirmation,
} from './mcp-oauth-binding.js';
import { addMcpServer, removeMcpServer } from './mcp-service.js';
import { getServices } from './service-registry.js';

// ── Types ─────────────────────────────────────────────────────

interface ProtectedResourceMetadata {
  resource?: string;
  authorization_servers?: string[];
}

interface OAuthServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
}

interface DynamicClientRegistration {
  client_id: string;
  client_secret?: string;
  redirect_uris: string[];
}

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

interface OAuthPendingState {
  serverName: string;
  projectPath: string;
  serverUrl: string;
  /** The `resource` the code was asked for; the token is asked for the same. */
  resource: string;
  claudeConfigDir?: string;
  codeVerifier: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  createdAt: number;
}

// ── In-memory state store with TTL ────────────────────────────

const pendingStates = new Map<string, OAuthPendingState>();
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

const stateCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, state] of pendingStates) {
    if (now - state.createdAt > STATE_TTL_MS) {
      pendingStates.delete(key);
    }
  }
}, 60_000);
// Housekeeping only: must not keep a process alive just because it imported this module.
stateCleanupTimer.unref?.();

// ── Self-register with ShutdownManager ──────────────────────
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';
shutdownManager.register(
  'mcp-oauth-timer',
  () => {
    clearInterval(stateCleanupTimer);
    pendingStates.clear();
  },
  ShutdownPhase.SERVICES,
);

// ── PKCE utilities ────────────────────────────────────────────

function generateCodeVerifier(): string {
  return randomBytes(32).toString('base64url').slice(0, 128);
}

function generateCodeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function generateState(): string {
  return randomBytes(16).toString('hex');
}

/** The server-bound state if given (never reused), else a fresh random one. */
function claimState(bound: string | undefined): string {
  const state = bound ?? generateState();
  if (pendingStates.has(state)) throw badRequest('OAuth state already in use');
  return state;
}

// ── OAuth Discovery ───────────────────────────────────────────

async function discoverResourceMetadata(serverUrl: string): Promise<string> {
  // Hit the MCP server to get a 401 with WWW-Authenticate header.
  // safeFetch enforces SSRF guardrails on user-supplied MCP server URLs.
  const res = await safeFetch(serverUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'manual',
  });

  if (res.status === 401) {
    const wwwAuth = res.headers.get('www-authenticate') || '';
    const match = wwwAuth.match(/resource_metadata="([^"]+)"/);
    if (match) return match[1];
  }

  // Fallback: try .well-known/oauth-protected-resource
  const url = new URL(serverUrl);
  const wellKnownUrl = `${url.origin}/.well-known/oauth-protected-resource`;
  const fallbackRes = await safeFetch(wellKnownUrl);
  if (fallbackRes.ok) {
    // SAFETY: unvalidated JSON from the MCP server's well-known endpoint. Only the
    // optional `authorization_servers` list is read, and only its first entry is used
    // if present; a `null` body throws here, as it always has.
    const meta = (await fallbackRes.json()) as ProtectedResourceMetadata;
    if (meta.authorization_servers?.[0]) return wellKnownUrl;
  }

  throw new Error(`Could not discover OAuth metadata from ${serverUrl}`);
}

async function fetchAuthServerMetadata(authServerUrl: string): Promise<OAuthServerMetadata> {
  const url = new URL(authServerUrl);

  // Try .well-known/oauth-authorization-server
  const oauthUrl = `${url.origin}/.well-known/oauth-authorization-server${url.pathname === '/' ? '' : url.pathname}`;
  let res = await safeFetch(oauthUrl);

  if (!res.ok) {
    // Fallback to OpenID Connect discovery
    const oidcUrl = `${url.origin}/.well-known/openid-configuration`;
    res = await safeFetch(oidcUrl);
  }

  if (!res.ok) {
    throw new Error(`Failed to fetch auth server metadata from ${authServerUrl}`);
  }

  // SAFETY: unvalidated RFC 8414 / OIDC discovery document from the auth server
  // that returned 2xx; the flow reads its endpoints and fails at the fetch that
  // uses a missing one (`new URL` / fetch of undefined).
  return res.json() as Promise<OAuthServerMetadata>;
}

async function registerClient(
  registrationEndpoint: string,
  redirectUri: string,
  serverName: string,
): Promise<DynamicClientRegistration> {
  const res = await safeFetch(registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: `funny (${serverName})`,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Dynamic client registration failed: ${res.status} ${body}`);
  }

  // SAFETY: unvalidated RFC 7591 registration response (2xx checked above); the flow uses its
  // `client_id` as received, so a malformed one fails at the auth server.
  return res.json() as Promise<DynamicClientRegistration>;
}

// ── Main OAuth flow ───────────────────────────────────────────

interface OAuthFlowOptions {
  claudeConfigDir?: string;
  /**
   * Server-minted `state` that binds the callback to this runner + user. The
   * server routes the unauthenticated callback by it, so it must be used as-is.
   */
  state?: string;
}

export interface StartedOAuthFlow {
  authUrl: string;
  state: string;
  /** Set when the sign-in leaves the MCP server's host: the member confirms it first. */
  confirm?: SignInConfirmation;
}

export function startOAuthFlow(
  serverName: string,
  serverUrl: string,
  projectPath: string,
  callbackBaseUrl: string,
  opts: OAuthFlowOptions = {},
): ResultAsync<StartedOAuthFlow, DomainError> {
  return ResultAsync.fromPromise(
    startOAuthFlowImpl(serverName, serverUrl, projectPath, callbackBaseUrl, opts),
    (err) => {
      // SAFETY: startOAuthFlowImpl throws a DomainError (badRequest) or an Error; a
      // truthy `type` is only present on the DomainError ones.
      const domainError = err as DomainError;
      if (domainError.type) return domainError;
      // SAFETY: what remains is an Error, or a value without `message`, which `?? err`
      // turns into text.
      return internal(String((err as Error)?.message ?? err));
    },
  );
}

async function startOAuthFlowImpl(
  serverName: string,
  serverUrl: string,
  projectPath: string,
  callbackBaseUrl: string,
  opts: OAuthFlowOptions,
): Promise<StartedOAuthFlow> {
  const redirectUri = `${callbackBaseUrl}/api/mcp/oauth/callback`;

  log.info('OAuth flow starting', {
    namespace: 'mcp-oauth',
    serverName,
    serverUrl,
    callbackBaseUrl,
    redirectUri,
  });

  // Step 1: Discover resource metadata URL
  let resourceMetadataUrl: string;
  try {
    resourceMetadataUrl = await discoverResourceMetadata(serverUrl);
  } catch (e) {
    resourceMetadataUrl = serverUrl;
    log.warn('OAuth resource metadata discovery failed; falling back to serverUrl', {
      namespace: 'mcp-oauth',
      serverName,
      serverUrl,
      // SAFETY: `e` is what discoverResourceMetadata rejected with: an Error from
      // fetch or its own throw; a value without `message` falls back to `e` itself.
      error: String((e as Error)?.message ?? e),
    });
  }

  // Step 2: Get protected resource metadata → auth server URL
  let authServerUrl: string;
  let statedResource: string | undefined;
  try {
    const resourceMeta = await safeFetch(resourceMetadataUrl);
    if (resourceMeta.ok) {
      // SAFETY: unvalidated protected-resource metadata (2xx checked). Only the
      // optional `resource` (checked by tokenResource) and first `authorization_servers`
      // entry are read, with the server origin as fallback; a non-object body throws
      // into the catch below, as before.
      const meta = (await resourceMeta.json()) as ProtectedResourceMetadata;
      statedResource = meta.resource;
      authServerUrl = meta.authorization_servers?.[0] || new URL(serverUrl).origin;
    } else {
      authServerUrl = new URL(serverUrl).origin;
    }
  } catch {
    authServerUrl = new URL(serverUrl).origin;
  }

  const resource = tokenResource(serverUrl, statedResource);

  // Step 3: Get auth server metadata
  const authMeta = await fetchAuthServerMetadata(authServerUrl);
  const confirm = signInConfirmation(serverUrl, authMeta);

  log.info('OAuth auth server resolved', {
    namespace: 'mcp-oauth',
    serverName,
    authServerUrl,
    authorizationEndpoint: authMeta.authorization_endpoint,
    tokenEndpoint: authMeta.token_endpoint,
    hasRegistrationEndpoint: Boolean(authMeta.registration_endpoint),
  });

  // Step 4: Dynamic client registration
  let clientId: string;
  let clientSecret: string | undefined;

  if (authMeta.registration_endpoint) {
    const client = await registerClient(authMeta.registration_endpoint, redirectUri, serverName);
    clientId = client.client_id;
    clientSecret = client.client_secret;
    log.info('OAuth dynamic client registration succeeded', {
      namespace: 'mcp-oauth',
      serverName,
      clientId,
    });
  } else {
    log.warn('OAuth auth server has no registration_endpoint; DCR unavailable', {
      namespace: 'mcp-oauth',
      serverName,
      authServerUrl,
    });
    throw badRequest(
      'This MCP server does not support dynamic client registration. ' +
        'You may need to authenticate via the Claude Code terminal (/mcp) instead.',
    );
  }

  // Step 5: Generate PKCE and state
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(codeVerifier);
  const state = claimState(opts.state);

  pendingStates.set(state, {
    serverName,
    projectPath,
    serverUrl,
    resource,
    claudeConfigDir: opts.claudeConfigDir,
    codeVerifier,
    tokenEndpoint: authMeta.token_endpoint,
    clientId,
    clientSecret,
    redirectUri,
    createdAt: Date.now(),
  });

  // Build authorization URL
  const authUrl = authorizationUrl(authMeta.authorization_endpoint, {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    resource,
    ...(authMeta.scopes_supported?.length && { scope: authMeta.scopes_supported.join(' ') }),
  });
  log.info('OAuth authorization URL built; awaiting callback', {
    namespace: 'mcp-oauth',
    serverName,
    state,
    redirectUri,
    authUrl,
  });
  return { authUrl, state, confirm };
}

export async function handleOAuthCallback(
  code: string,
  state: string,
): Promise<{ serverName: string; success: boolean; error?: string }> {
  const pending = pendingStates.get(state);
  if (!pending) {
    log.warn('OAuth callback received unknown state (wrong runner or restart?)', {
      namespace: 'mcp-oauth',
      state,
      knownStateCount: pendingStates.size,
    });
    return { serverName: 'unknown', success: false, error: 'Invalid or expired state parameter' };
  }

  log.info('OAuth callback matched pending state', {
    namespace: 'mcp-oauth',
    serverName: pending.serverName,
    state,
    redirectUri: pending.redirectUri,
  });

  pendingStates.delete(state);

  if (Date.now() - pending.createdAt > STATE_TTL_MS) {
    return { serverName: pending.serverName, success: false, error: 'OAuth state expired' };
  }

  try {
    // Exchange authorization code for tokens
    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirectUri,
      client_id: pending.clientId,
      code_verifier: pending.codeVerifier,
      resource: pending.resource,
    });

    if (pending.clientSecret) {
      tokenBody.set('client_secret', pending.clientSecret);
    }

    const tokenRes = await safeFetch(pending.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
    });

    if (!tokenRes.ok) {
      const errBody = await tokenRes.text();
      throw new Error(`Token exchange failed: ${tokenRes.status} ${errBody}`);
    }

    // SAFETY: unvalidated RFC 6749 token response from the token endpoint this
    // flow discovered (2xx checked above); the fields are stored as received.
    const tokens = (await tokenRes.json()) as TokenResponse;

    // Store tokens in database via service provider
    const expiresAt = tokens.expires_in
      ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
      : undefined;

    await getServices().mcpOauth.upsertToken({
      serverName: pending.serverName,
      projectPath: pending.projectPath,
      serverUrl: pending.serverUrl,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? null,
      tokenType: tokens.token_type || 'Bearer',
      expiresAt: expiresAt ?? null,
      scope: tokens.scope ?? null,
      tokenEndpoint: pending.tokenEndpoint,
      clientId: pending.clientId,
      clientSecret: pending.clientSecret ?? null,
    });

    // Update Claude CLI config: remove and re-add with Authorization header
    await removeMcpServer({
      name: pending.serverName,
      projectPath: pending.projectPath,
      claudeConfigDir: pending.claudeConfigDir,
    });

    const addResult = await addMcpServer({
      name: pending.serverName,
      type: 'http',
      url: pending.serverUrl,
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      projectPath: pending.projectPath,
      claudeConfigDir: pending.claudeConfigDir,
    });
    if (addResult.isErr()) {
      throw new Error(addResult.error.message);
    }

    return { serverName: pending.serverName, success: true };
  } catch (err: any) {
    log.error('OAuth token exchange failed', { namespace: 'mcp-oauth', error: err });
    return { serverName: pending.serverName, success: false, error: err.message };
  }
}
