/**
 * How the runner reaches the server's gRPC listener when it does not go through
 * the WebSocket carrier. Every stream carries the runner's bearer token, so
 * cleartext is used only where the operator chose it (`http://`) or where the
 * address cannot leave a private network.
 */

import { addressScope } from '@funny/shared/lib/network-address';

export interface GrpcEndpoint {
  address: string;
  secure: boolean;
}

const SECURE_SCHEMES = ['https:', 'grpcs:'];
/** Names public DNS does not resolve, or that only a container network does. */
const PRIVATE_SUFFIXES = ['.internal', '.local', '.lan', '.localhost', '.home.arpa'];

function isPrivateHost(hostname: string): boolean {
  const scope = addressScope(hostname);
  if (scope !== null) return scope === 'private';
  const name = hostname.toLowerCase().replace(/\.$/, '');
  return !name.includes('.') || PRIVATE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** Read `RUNNER_GRPC_ENDPOINT`'s host form; throws on one that would send the token in the clear. */
export function parseGrpcEndpoint(raw: string): GrpcEndpoint {
  const value = raw.trim();
  if (!value) throw new Error('runner gRPC endpoint is required');
  const hasScheme = value.includes('://');
  // `http:` parses the host form; the scheme of a real URL is read below.
  const url = new URL(hasScheme ? value.replace(/^grpcs:/i, 'https:') : `http://${value}`);
  const scheme = hasScheme ? value.slice(0, value.indexOf(':') + 1).toLowerCase() : null;

  if (scheme !== null && SECURE_SCHEMES.includes(scheme)) {
    return { address: `${url.hostname}:${url.port || 443}`, secure: true };
  }
  if (scheme !== null && scheme !== 'http:') {
    throw new Error(
      `runner gRPC endpoint has an unknown scheme "${scheme}//": use https:// (TLS) or http:// (no TLS)`,
    );
  }
  const port = url.port || /:(80)$/.exec(value)?.[1];
  if (!port) throw new Error('runner gRPC endpoint must include a port');
  if (scheme === null && !isPrivateHost(url.hostname)) {
    throw new Error(
      `runner gRPC endpoint "${value}" is not on a private network and names no scheme: use https://${value} (TLS), or http://${value} to send the runner's token without TLS`,
    );
  }
  return { address: `${url.hostname}:${port}`, secure: false };
}
