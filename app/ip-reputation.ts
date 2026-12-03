import { Resolver } from 'node:dns/promises';
import { isIPv4, isIPv6 } from 'node:net';
import type { SpamCheck } from '../shared/types';

/** Public DNS blocklists that answer free, unauthenticated lookups. */
export const SPAM_LISTS: Array<{ zone: string; name: string }> = [
  { zone: 'zen.spamhaus.org', name: 'Spamhaus ZEN' },
  { zone: 'bl.spamcop.net', name: 'SpamCop' },
  { zone: 'b.barracudacentral.org', name: 'Barracuda' },
  { zone: 'psbl.surriel.com', name: 'PSBL' },
  { zone: 'dnsbl-1.uceprotect.net', name: 'UCEPROTECT' },
  { zone: 'dnsbl.dronebl.org', name: 'DroneBL' },
  { zone: 'ix.dnsbl.manitu.net', name: 'NiX Spam' },
  { zone: 'all.s5h.net', name: 's5h.net' },
];

/** The DNS name to look up for an IP in a blocklist zone (reversed octets, or reversed nibbles for IPv6). */
export function reverseName(ip: string, zone: string): string {
  if (isIPv4(ip)) return `${ip.split('.').reverse().join('.')}.${zone}`;
  if (!isIPv6(ip)) throw new Error('Not an IP address');
  const [head, tail = ''] = ip.split('::');
  const groups = (s: string) => s ? s.split(':') : [];
  const full = [...groups(head), ...Array(8 - groups(head).length - groups(tail).length).fill('0'), ...groups(tail)];
  return `${full.map(g => g.padStart(4, '0')).join('').split('').reverse().join('.')}.${zone}`;
}

type Lookup = (name: string) => Promise<string[]>;

/**
 * Looks the proxy's exit IP up in public spam blocklists. A 127.0.0.x answer
 * means listed; NXDOMAIN means not listed. Answers outside 127.0.0.0/24 (for
 * example Spamhaus refusing queries from public resolvers) count as unavailable.
 */
export async function checkSpamLists(ip: string, lookup?: Lookup): Promise<SpamCheck> {
  let resolve = lookup;
  if (!resolve) { const resolver = new Resolver({ timeout: 4000, tries: 1 }); resolve = name => resolver.resolve4(name); }
  const listed: string[] = [], unavailable: string[] = []; let clean = 0;
  await Promise.all(SPAM_LISTS.map(async list => {
    try {
      const answers = await resolve!(reverseName(ip, list.zone));
      if (answers.some(a => /^127\.0\.0\.\d+$/.test(a))) listed.push(list.name); else unavailable.push(list.name);
    } catch (error: any) {
      if (['ENOTFOUND', 'ENODATA'].includes(error?.code)) clean++; else unavailable.push(list.name);
    }
  }));
  return { checkedAt: new Date().toISOString(), listed: listed.sort(), clean, unavailable: unavailable.sort(), total: SPAM_LISTS.length };
}
