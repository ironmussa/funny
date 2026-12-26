/**
 * What kind of place an IP address is, for the checks on where funny connects.
 * Addresses are compared as numbers, never as text: the URL parser writes
 * `[::ffff:127.0.0.1]` as `[::ffff:7f00:1]`.
 */

/**
 * - `metadata`: link-local (cloud metadata services) and `0.0.0.0/8`, never a
 *   legitimate destination.
 * - `private`: loopback, private and shared ranges, and everything reserved.
 */
export type AddressScope = 'public' | 'private' | 'metadata';

function v4Number(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) < 256)) {
    return null;
  }
  return parts.reduce((value, part) => value * 256 + Number(part), 0);
}

const v4Range = (cidr: string) => {
  const [network = '', bits] = cidr.split('/');
  return { start: v4Number(network) ?? 0, size: 2 ** (32 - Number(bits)) };
};

const V4_METADATA = ['0.0.0.0/8', '169.254.0.0/16'].map(v4Range);
const V4_PRIVATE = [
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '224.0.0.0/3',
].map(v4Range);

function v4Scope(value: number): AddressScope {
  const within = (ranges: typeof V4_PRIVATE) =>
    ranges.some(({ start, size }) => value >= start && value < start + size);
  if (within(V4_METADATA)) return 'metadata';
  return within(V4_PRIVATE) ? 'private' : 'public';
}

/** The eight 16-bit groups of an IPv6 address; null when it is not one. */
function v6Groups(address: string): number[] | null {
  let text = address.split('%')[0]!.toLowerCase();
  const embedded = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (embedded) {
    const v4 = v4Number(embedded[2]!);
    if (v4 === null) return null;
    text = `${embedded[1]}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const [head = [], tail = []] = halves.map((half) => (half ? half.split(':') : []));
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array.from({ length: missing }, () => '0'), ...tail];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => Number.parseInt(group, 16));
}

/** The IPv4 address a mapped, compatible, NAT64 or 6to4 address leads to. */
function embeddedV4(groups: number[]): number | null {
  const at = (index: number) => groups[index]! * 65536 + groups[index + 1]!;
  if (groups[0] === 0x2002) return at(1);
  const zero = (from: number, to: number) => groups.slice(from, to).every((group) => group === 0);
  if (groups[0] === 0x64 && groups[1] === 0xff9b && zero(2, 6)) return at(6);
  if (zero(0, 5) && groups[5] === 0xffff) return at(6);
  // `::ffff:0:a.b.c.d`, the older translated form.
  if (zero(0, 4) && groups[4] === 0xffff && groups[5] === 0) return at(6);
  return zero(0, 6) && at(6) > 1 ? at(6) : null;
}

function v6Scope(groups: number[]): AddressScope {
  const v4 = embeddedV4(groups);
  if (v4 !== null) return v4Scope(v4);
  const first = groups[0]!;
  if ((first & 0xffc0) === 0xfe80) return 'metadata';
  // The metadata service's own IPv6 address on AWS (fd00:ec2::254).
  if (first === 0xfd00 && groups[1] === 0xec2) return 'metadata';
  // Only 2000::/3 is global unicast: loopback, unique-local, site-local and multicast are not.
  return (first & 0xe000) === 0x2000 ? 'public' : 'private';
}

/** The scope of an IP address, brackets and zone allowed; null when `address` is not one. */
export function addressScope(address: string): AddressScope | null {
  const bare = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
  const v4 = v4Number(bare);
  if (v4 !== null) return v4Scope(v4);
  const groups = bare.includes(':') ? v6Groups(bare) : null;
  return groups && v6Scope(groups);
}

/**
 * Whether a token or a client secret may be sent to `url`: only over https.
 * Plain http is accepted for this machine alone, where nobody is on the path.
 */
export function mayCarryCredentials(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  if (protocol === 'https:') return true;
  return (
    protocol === 'http:' &&
    (hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d+){3}$/.test(hostname))
  );
}
