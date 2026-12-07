import { isAddressAllowed, makeAllowListChecker, normalizeAddress, parseIpRule, parseIpRules } from '../protocol/tcp/ip-allow-list';

describe('IP allow-list', () => {
  it('allows everything when the list is empty', () => {
    expect(isAddressAllowed('203.0.113.9', parseIpRules(''))).toBe(true);
    expect(makeAllowListChecker(undefined).open).toBe(true);
  });

  it('matches exact IPv4 addresses and normalizes mapped IPv6', () => {
    const checker = makeAllowListChecker('203.0.113.9');
    expect(checker.allows('203.0.113.9')).toBe(true);
    expect(checker.allows('::ffff:203.0.113.9')).toBe(true);
    expect(checker.allows('203.0.113.10')).toBe(false);
  });

  it('matches IPv4 CIDR ranges', () => {
    const checker = makeAllowListChecker('10.0.0.0/8, 192.168.10.0/24');
    expect(checker.allows('10.5.4.3')).toBe(true);
    expect(checker.allows('192.168.10.77')).toBe(true);
    expect(checker.allows('192.168.11.1')).toBe(false);
    expect(checker.allows('11.0.0.1')).toBe(false);
  });

  it('handles non-byte-aligned prefixes', () => {
    const checker = makeAllowListChecker('192.168.10.64/26');
    expect(checker.allows('192.168.10.65')).toBe(true);
    expect(checker.allows('192.168.10.126')).toBe(true);
    expect(checker.allows('192.168.10.127')).toBe(true);
    expect(checker.allows('192.168.10.128')).toBe(false);
    expect(checker.allows('192.168.10.63')).toBe(false);
  });

  it('supports IPv6 rules and zone identifiers', () => {
    const checker = makeAllowListChecker('2001:db8::/32');
    expect(checker.allows('2001:db8:1234::1')).toBe(true);
    expect(checker.allows('2001:db9::1')).toBe(false);
    expect(checker.allows('2001:db8::5%eth0')).toBe(true);
    expect(normalizeAddress('2001:db8::5%eth0')).toBe('2001:db8::5');
  });

  it('supports wildcard and rejects unknown formats', () => {
    expect(isAddressAllowed('8.8.8.8', parseIpRules('*'))).toBe(true);
    expect(parseIpRule('not-an-ip')).toBeNull();
    expect(parseIpRule('10.0.0.0/99')).toBeNull();
    expect(isAddressAllowed('', parseIpRules('10.0.0.1'))).toBe(false);
  });
});
