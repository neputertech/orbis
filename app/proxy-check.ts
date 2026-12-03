import { isIP } from 'node:net';
import type { ProxyCheck } from '../shared/types';

const clean = (value: unknown, max = 160): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max);
  return text || undefined;
};

/** Accept verified endpoint data, never infer geography from a proxy's hostname. */
export function proxyCheckResult(value: unknown, latency: number): ProxyCheck {
  const data = value as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.ip !== 'string' || !isIP(data.ip) || data.bogon === true) {
    throw new Error('The proxy did not return a valid public IP address.');
  }
  const code = clean(data.country, 2)?.toUpperCase();
  const countryCode = code && /^[A-Z]{2}$/.test(code) ? code : undefined;
  let country: string | undefined;
  if (countryCode) { try { country = new Intl.DisplayNames(['en'], { type: 'region' }).of(countryCode); } catch {} }
  let timezone = clean(data.timezone, 80);
  if (timezone) { try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { timezone = undefined; } }
  const coordinates=typeof data.loc==='string'?data.loc.split(',').map(Number):[];
  const validCoordinates=coordinates.length===2&&coordinates.every(Number.isFinite)&&Math.abs(coordinates[0])<=90&&Math.abs(coordinates[1])<=180;
  return { status: 'healthy', ip: data.ip, latency: Math.max(0, Math.round(latency)), checkedAt: new Date().toISOString(),
    countryCode, country, city: clean(data.city), region: clean(data.region), timezone, organization: clean(data.org, 240),...(validCoordinates?{latitude:coordinates[0],longitude:coordinates[1]}:{}) };
}
