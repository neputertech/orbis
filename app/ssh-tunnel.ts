import net from 'node:net';
import { Client, type ConnectConfig } from 'ssh2';
import type { ProxyRecord } from '../shared/types';

export interface SshTunnel { port: number; url: string; close(): Promise<void> }

/**
 * Opens an SSH connection and serves it to Chromium as a local, loopback-only
 * SOCKS5 proxy. Every browser connection becomes an SSH `direct-tcpip` channel,
 * which is the same thing `ssh -D` does. A dropped SSH session is reconnected on
 * the next browser connection.
 */
export async function openSshTunnel(proxy: ProxyRecord, options: { readyTimeout?: number } = {}): Promise<SshTunnel> {
  if (proxy.protocol !== 'ssh') throw new Error('Not an SSH proxy');
  const config: ConnectConfig = {
    host: proxy.host, port: proxy.port, username: proxy.username || 'root',
    readyTimeout: options.readyTimeout ?? 15000, keepaliveInterval: 15000, keepaliveCountMax: 3,
    // Like Dolphin and most proxy tools, Orbis does not pin SSH host keys.
    hostVerifier: () => true,
  };
  if (proxy.privateKey) { config.privateKey = proxy.privateKey; if (proxy.password) config.passphrase = proxy.password; }
  else if (proxy.password) { config.password = proxy.password; config.tryKeyboard = true; }
  let client: Client | null = null; let connecting: Promise<Client> | null = null; let closed = false;
  const connect = (): Promise<Client> => {
    if (client) return Promise.resolve(client);
    if (connecting) return connecting;
    connecting = new Promise<Client>((resolve, reject) => {
      const next = new Client();
      next.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => finish(prompts.map(() => proxy.password || '')));
      next.once('ready', () => { client = next; connecting = null; resolve(next); });
      next.once('error', error => { connecting = null; if (client === next) client = null; reject(new Error(`SSH connection failed: ${error.message}`)); });
      next.once('close', () => { if (client === next) client = null; });
      next.connect(config);
    });
    return connecting;
  };
  await connect();
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => {});
    void handleSocks(socket, async (host, port) => {
      const ssh = await connect();
      return new Promise((resolve, reject) => ssh.forwardOut('127.0.0.1', 0, host, port, (error, stream) => error ? reject(error) : resolve(stream)));
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  const port = (server.address() as net.AddressInfo).port;
  return {
    port, url: `socks5://127.0.0.1:${port}`,
    close: async () => {
      if (closed) return; closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      client?.end(); client = null;
    },
  };
}

/** A minimal SOCKS5 server (no authentication, CONNECT only) bound to loopback. */
async function handleSocks(socket: net.Socket, open: (host: string, port: number) => Promise<NodeJS.ReadWriteStream & { destroy?(): void }>): Promise<void> {
  // One persistent listener collects bytes until the handshake is done, so nothing is lost between reads.
  let buffer = Buffer.alloc(0); let waiter: (() => void) | null = null; let ended = false;
  const onData = (chunk: Buffer) => { buffer = Buffer.concat([buffer, chunk]); if (buffer.length > 4096) socket.destroy(); waiter?.(); };
  const onClose = () => { ended = true; waiter?.(); };
  socket.on('data', onData); socket.once('close', onClose);
  const read = async (count: number): Promise<Buffer> => {
    while (buffer.length < count) { if (ended) throw new Error('closed'); await new Promise<void>(resolve => { waiter = resolve; }); waiter = null; }
    const out = buffer.subarray(0, count); buffer = buffer.subarray(count); return out;
  };
  const reply = (code: number) => socket.write(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
  try {
    const [version, methods] = await read(2); if (version !== 5) throw new Error('Not SOCKS5');
    await read(methods); socket.write(Buffer.from([5, 0]));
    const [, command, , type] = await read(4);
    let host: string;
    if (type === 1) host = [...await read(4)].join('.');
    else if (type === 3) host = (await read((await read(1))[0])).toString('utf8');
    else if (type === 4) { const raw = await read(16); host = Array.from({ length: 8 }, (_, i) => raw.readUInt16BE(i * 2).toString(16)).join(':'); }
    else { reply(8); socket.end(); return; }
    const port = (await read(2)).readUInt16BE(0);
    if (command !== 1) { reply(7); socket.end(); return; }
    let stream;
    try { stream = await open(host, port); } catch { reply(5); socket.end(); return; }
    reply(0);
    socket.off('data', onData); socket.off('close', onClose);
    if (buffer.length) stream.write(buffer);
    socket.pipe(stream).pipe(socket);
    stream.on('error', () => socket.destroy()); socket.once('close', () => stream.destroy?.());
  } catch { socket.destroy(); }
}
