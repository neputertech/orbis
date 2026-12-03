import test from 'node:test';
import assert from 'node:assert/strict';
import { proxyCheckResult } from '../app/proxy-check';

test('proxy details accept verified IPv4 and IPv6 with bounded location fields', () => {
  const result = proxyCheckResult({ ip: '192.0.2.10', country: 'NP', city: 'Kathmandu', region: 'Bagmati Province', timezone: 'Asia/Kathmandu', org: 'AS123 Example' }, 134.6);
  assert.equal(result.status, 'healthy'); assert.equal(result.country, 'Nepal'); assert.equal(result.city, 'Kathmandu');
  assert.equal(result.timezone, 'Asia/Kathmandu'); assert.equal(result.latency, 135); assert.ok(result.checkedAt);
  assert.equal(proxyCheckResult({ ip: '2001:db8::1' }, 4).ip, '2001:db8::1');
  const invalid = proxyCheckResult({ ip: '192.0.2.1', timezone: 'Mars/Olympus', city: 'a'.repeat(400) }, 1);
  assert.equal(invalid.timezone, undefined); assert.equal(invalid.city?.length, 160);
});

test('a parseable proxy or an HTML/error response cannot become a healthy result', () => {
  for (const value of [null, [], 'html', { ip: 'not-an-ip' }, { error: 'Rate limited' }, { ip: '127.0.0.1', bogon: true }]) {
    assert.throws(() => proxyCheckResult(value, 5), /valid public IP/);
  }
  const fallback = proxyCheckResult({ ip: '192.0.2.1' }, 7);
  assert.equal(fallback.status, 'healthy'); assert.equal(fallback.city, undefined); assert.equal(fallback.timezone, undefined);
});
