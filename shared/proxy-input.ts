export type ProxyProtocol = 'http' | 'https' | 'socks4' | 'socks5' | 'ssh';
export const PROXY_PROTOCOLS: readonly ProxyProtocol[] = ['http', 'https', 'socks4', 'socks5', 'ssh'];
export interface ParsedProxyInput { protocol: ProxyProtocol; host: string; port: number; username: string; password: string }

/** Parse provider clipboard formats identically in the UI and desktop service. */
export function parseProxyInput(value: string, defaultProtocol: ProxyProtocol = 'http'): ParsedProxyInput {
  if (typeof value !== 'string' || value.length > 8192 || /[\r\n\0]/.test(value)) throw new Error('Paste one proxy per line.');
  const input = value.trim();
  if (!input) throw new Error('Paste a proxy address.');
  if (!PROXY_PROTOCOLS.includes(defaultProtocol)) throw new Error('Choose HTTP, HTTPS, SOCKS4, SOCKS5, or SSH.');
  let result: ParsedProxyInput;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input);
  // Try host:port:user:password first: passwords may contain @ or colons.
  const raw = !hasScheme && /^(\[[^\]]+\]|[^\s:/@]+):([0-9]+)(?::([^:]*):(.*))?$/.exec(input);
  if (raw) {
    result = { protocol: defaultProtocol, host: raw[1].replace(/^\[|\]$/g, ''), port: Number(raw[2]), username: raw[3] || '', password: raw[4] || '' };
  } else {
    try {
      const url = new URL(hasScheme ? input : `${defaultProtocol}://${input}`);
      const protocol = url.protocol.slice(0, -1).toLowerCase();
      const authority = input.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0];
      // SSH addresses may omit the port (22).
      const port = /:([0-9]+)$/.exec(authority.split('@').pop() || '')?.[1] ?? (protocol === 'ssh' ? '22' : undefined);
      if (!(PROXY_PROTOCOLS as readonly string[]).includes(protocol) || !port || (url.pathname && url.pathname !== '/') || url.search || url.hash) throw new Error();
      result = { protocol: protocol as ProxyProtocol, host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(port), username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
    } catch { throw new Error('Use host:port, host:port:username:password, or protocol://username:password@host:port.'); }
  }
  if (!result.host || /[\s\/@?#]/.test(result.host) || result.host.length > 255) throw new Error('Enter a valid proxy hostname or IP address.');
  if (!Number.isInteger(result.port) || result.port < 1 || result.port > 65535) throw new Error('Proxy port must be between 1 and 65535.');
  if (result.username.length > 1000 || result.password.length > 2000) throw new Error('Proxy credentials are too long.');
  if(result.protocol==='socks4'&&result.password)throw new Error('SOCKS4 supports a user ID, not a password');
  return result;
}
