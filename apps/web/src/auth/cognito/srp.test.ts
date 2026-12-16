import { describe, expect, it } from 'vitest';
import { modPow, padHex, passwordClaim, SRP_N, srpTimestamp, startSrp } from './srp';

describe('SRP for Cognito', () => {
  it('uses the 3072-bit group (RFC 5054)', () => {
    expect(SRP_N.toString(2)).toHaveLength(3072);
    // Fermat check: 2^(N-1) = 1 mod N for the prime, and fails for a one-digit typo.
    expect(modPow(3n, SRP_N - 1n, SRP_N)).toBe(1n);
  });

  it('pads hex like Java toByteArray', () => {
    expect(padHex(0x14n)).toBe('14');
    expect(padHex(0xecn)).toBe('00ec');
    expect(padHex(0xabcn)).toBe('0abc');
  });

  it('formats TIMESTAMP as Cognito wants: day not padded, time padded, UTC', () => {
    expect(srpTimestamp(new Date(Date.UTC(2026, 11, 6, 9, 5, 3)))).toBe('Sun Dec 6 09:05:03 UTC 2026');
    expect(srpTimestamp(new Date(Date.UTC(2027, 0, 25, 23, 59, 59)))).toBe('Mon Jan 25 23:59:59 UTC 2027');
  });

  // Values computed once with AWS's own helper (amplify-js utils/srp, Apache 2.0) for the same inputs.
  it('matches the AWS helper for a fixed secret', async () => {
    const client = startSrp(BigInt(`0x${'ab'.repeat(128)}`));
    expect(client.srpA.slice(0, 32)).toBe('5cb967af6ec0aa592e56e77f603b2a2f');
    const B = modPow(2n, 123456789123456789n, SRP_N) + 77n;
    const claim = await passwordClaim({
      client,
      poolName: 'AbCdEf123',
      userId: 'user-id-1',
      password: 'Pa ss!word123456',
      srpB: B.toString(16),
      salt: 'f1e2d3c4b5a69788',
      secretBlock: btoa('secret-block-bytes-'.repeat(10)),
      now: new Date(Date.UTC(2026, 11, 6, 9, 5, 3)),
    });
    expect(claim.TIMESTAMP).toBe('Sun Dec 6 09:05:03 UTC 2026');
    expect(claim.PASSWORD_CLAIM_SIGNATURE).toBe('wyAbBfZdJJ9IM/TOj8+/U00GSX9Om8pxo/PmV2l3Mvc=');
  });

  // A second pinned vector from an independent reference (Python hashlib and hmac, written from the
  // amplify-js algorithm; it reproduces the AWS vector above first). B has its top bit set, so padHex
  // adds "00", and the salt starts with a zero byte (00 12), which is dropped before padding, as amplify does.
  it('matches an independent reference when B has its top bit set and the salt starts with a zero byte', async () => {
    const client = startSrp(BigInt(`0x${'3c'.repeat(128)}`));
    expect(client.srpA.slice(0, 32)).toBe('78ef53cb02722b201f1e7ea8245f5d43');
    const B = SRP_N - 12345n;
    expect(padHex(B).slice(0, 4)).toBe('00ff');
    const claim = await passwordClaim({
      client,
      poolName: 'Zz9Yy8',
      userId: 'user-id-2',
      password: 'Another-pass-99!',
      srpB: B.toString(16),
      salt: '0012b2c3d4e5f607',
      secretBlock: btoa('secret-block-bytes-'.repeat(10)),
      now: new Date(Date.UTC(2026, 11, 6, 9, 5, 3)),
    });
    expect(claim.PASSWORD_CLAIM_SIGNATURE).toBe('x1RWsdittnNlEDyq8kMdteggWESG1qVvsr7eOeR/YOs=');
  });

  it('never puts the password in SRP_A', () => {
    const a = startSrp();
    expect(a.srpA).toMatch(/^[0-9a-f]+$/);
  });
});
