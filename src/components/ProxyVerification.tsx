import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock3, Globe2, Loader2, MapPin, RefreshCw } from 'lucide-react';
import type { ProxyCheck } from '../../shared/types';
import type { ProxyProtocol } from '../../shared/proxy-input';

interface Input { id?: string; protocol: ProxyProtocol; host: string; port: number; username: string; password?: string; privateKey?: string }
const location = (check: ProxyCheck) => [...new Set([check.city, check.region, check.country || check.countryCode].filter(Boolean))].join(', ');

export function ProxySummary({ check }: { check: ProxyCheck }) {
  return <div className="proxy-summary"><code className="proxy-ip">{check.ip}</code>{location(check) && <span><MapPin size={11}/>{location(check)}</span>}{check.timezone && <span><Clock3 size={11}/>{check.timezone}</span>}</div>;
}

/** Presence of the exit IP in public spam blocklists (from the last saved check). */
export function SpamBadge({ check }: { check: ProxyCheck }) {
  const spam = check.spam; if (!spam) return null;
  const checked = spam.listed.length + spam.clean;
  const title = [spam.listed.length ? `Listed in: ${spam.listed.join(', ')}` : '', spam.unavailable.length ? `No answer from: ${spam.unavailable.join(', ')}` : '', `Checked ${new Date(spam.checkedAt).toLocaleString()}`].filter(Boolean).join('\n');
  return <span className={`spam-badge ${spam.listed.length ? 'listed' : checked ? 'clean' : ''}`} title={title} aria-label={spam.listed.length ? `Listed in ${spam.listed.length} spam databases` : `Not listed in ${checked} spam databases`}>
    {spam.listed.length ? <AlertCircle size={11}/> : <CheckCircle2 size={11}/>}
    {spam.listed.length ? `In ${spam.listed.length} spam ${spam.listed.length === 1 ? 'list' : 'lists'}` : checked ? `Clean in ${checked} spam lists` : 'Spam lists unavailable'}
  </span>;
}

/** A draft check does not save a proxy. Changing any field invalidates its old result immediately. */
export default function ProxyVerification({ input, invalid }: { input: Input; invalid: boolean }) {
  const ready = !invalid && !!input.host.trim() && !/[\s\/@?#]/.test(input.host) && Number.isInteger(input.port) && input.port > 0 && input.port <= 65535;
  const key = ready ? JSON.stringify(input) : '';
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ key: string; retry: number; phase: 'waiting' | 'checking' | 'done'; result?: ProxyCheck }>({ key: '', retry: 0, phase: 'waiting' });
  useEffect(() => {
    if (!key || !window.orbis) return;
    let current = true;
    setState({ key, retry, phase: 'waiting' });
    const timer = setTimeout(async () => {
      if (!current) return;
      setState({ key, retry, phase: 'checking' });
      try {
        const result = await window.orbis!.invoke('proxy.preview', JSON.parse(key)) as ProxyCheck;
        if (current) setState({ key, retry, phase: 'done', result });
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
        if (current) setState({ key, retry, phase: 'done', result: { status: 'error', error: message } });
      }
    }, 850);
    return () => { current = false; clearTimeout(timer); };
  }, [key, retry]);
  if (!key) return null;
  if (!window.orbis) return <div className="proxy-preview neutral">Open the desktop app to verify this proxy.</div>;
  const result = state.key === key && state.retry === retry ? state.result : undefined;
  const pending = !result;
  const success = result?.status === 'healthy';
  return <div className={`proxy-preview ${pending ? 'pending' : success ? 'healthy' : 'error'}`} role="status" aria-live="polite" aria-label="Proxy verification result" data-testid="proxy-preview-result">
    <div className="proxy-preview-heading">{pending ? <Loader2 size={15} className="spin"/> : success ? <CheckCircle2 size={15}/> : <AlertCircle size={15}/>}<strong>{pending ? state.key === key && state.phase === 'checking' ? 'Checking connection through this proxy…' : 'Waiting to verify this proxy…' : success ? 'Connection verified' : 'Connection check failed'}</strong><button type="button" className="icon-button" aria-label="Verify proxy again" disabled={pending} onClick={() => setRetry(value => value + 1)}><RefreshCw size={13}/></button></div>
    {success && result && <><div className="proxy-preview-details"><span><Globe2 size={14}/><code>{result.ip}</code></span>{location(result) && <span><MapPin size={14}/>{location(result)}</span>}{result.timezone && <span><Clock3 size={14}/>{result.timezone}</span>}</div><small>{result.latency} ms · {location(result) ? 'IP location' : 'IP verified; location details unavailable'}{result.organization && ` · ${result.organization}`}</small></>}
    {!pending && !success && <p>{result?.error || 'The proxy did not return a verified IP address. Check the address, credentials, and connection.'}</p>}
  </div>;
}
