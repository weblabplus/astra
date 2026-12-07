/**
 * Allow-list για εισερχόμενες TCP συνδέσεις αναλυτών (server mode).
 *
 * Υποστηρίζει:
 * - `*`            → όλες οι διευθύνσεις
 * - μεμονωμένα IP  → `10.1.2.3`, `::1`
 * - CIDR           → `192.168.10.0/24`, `2001:db8::/32`
 * - IPv4-mapped    → `::ffff:10.1.2.3` κανονικοποιείται σε `10.1.2.3`
 */

export interface IpRule {
  raw: string;
  version: 4 | 6;
  bytes: Uint8Array;
  prefix: number;
}

const ANY: IpRule = { raw: '*', version: 4, bytes: new Uint8Array(4), prefix: 0 };

/** Αφαιρεί IPv6 zone (`%eth0`) και IPv4-mapped prefix. */
export function normalizeAddress(address: string): string {
  let value = address.trim();
  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value);
  if (mapped) return mapped[1];
  return value;
}

function parseIPv4(value: string): Uint8Array | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const bytes = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    if (!/^\d{1,3}$/.test(parts[i])) return null;
    const n = Number(parts[i]);
    if (n > 255) return null;
    bytes[i] = n;
  }
  return bytes;
}

function parseIPv6(value: string): Uint8Array | null {
  if (!value.includes(':')) return null;

  const [head, tail] = value.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const total = headParts.length + tailParts.length;

  const groups: string[] = [...headParts];
  if (value.includes('::')) {
    const missing = 8 - total;
    if (missing < 0) return null;
    groups.push(...new Array(missing).fill('0'));
  }
  groups.push(...tailParts);

  if (groups.length !== 8) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(groups[i])) return null;
    const n = Number.parseInt(groups[i], 16);
    bytes[i * 2] = n >> 8;
    bytes[i * 2 + 1] = n & 0xff;
  }
  return bytes;
}

export function parseIpRule(entry: string): IpRule | null {
  const raw = entry.trim();
  if (!raw) return null;
  if (raw === '*') return { ...ANY };

  const [addressPart, prefixPart] = raw.split('/');
  const address = normalizeAddress(addressPart);
  const ipv4 = parseIPv4(address);
  const bytes = ipv4 ?? parseIPv6(address);
  if (!bytes) return null;

  const version: 4 | 6 = ipv4 ? 4 : 6;
  const maxPrefix = version === 4 ? 32 : 128;
  let prefix = maxPrefix;
  if (prefixPart !== undefined) {
    if (!/^\d{1,3}$/.test(prefixPart)) return null;
    prefix = Number(prefixPart);
    if (prefix < 0 || prefix > maxPrefix) return null;
  }

  return { raw, version, bytes, prefix };
}

export function parseIpRules(value: string | undefined | null): IpRule[] {
  if (!value) return [];
  return value
    .split(/[,\s]+/)
    .map(parseIpRule)
    .filter((rule): rule is IpRule => rule !== null);
}

function matches(rule: IpRule, address: Uint8Array): boolean {
  if (rule.prefix === 0) return true;
  const fullBytes = Math.floor(rule.prefix / 8);
  const remainder = rule.prefix % 8;

  for (let i = 0; i < fullBytes; i++) {
    if (rule.bytes[i] !== address[i]) return false;
  }
  if (remainder === 0) return true;

  const mask = (0xff << (8 - remainder)) & 0xff;
  return (rule.bytes[fullBytes] & mask) === (address[fullBytes] & mask);
}

/** Ελέγχει αν η διεύθυνση επιτρέπεται. Κενή λίστα = επιτρέπονται όλοι. */
export function isAddressAllowed(address: string, rules: IpRule[]): boolean {
  if (rules.length === 0) return true;
  if (!address) return false;

  const normalized = normalizeAddress(address);
  const ipv4 = parseIPv4(normalized);
  const bytes = ipv4 ?? parseIPv6(normalized);
  if (!bytes) return false;
  const version: 4 | 6 = ipv4 ? 4 : 6;

  return rules.some((rule) => rule.version === version && matches(rule, bytes));
}

/** Σταθερή συνάρτηση για χρήση όπου η λίστα είναι έτοιμη (env). */
export function makeAllowListChecker(value: string | undefined | null) {
  const rules = parseIpRules(value);
  const open = rules.length === 0;
  return {
    rules,
    open,
    allows: (address: string | undefined) => open || isAddressAllowed(address ?? '', rules),
  };
}
