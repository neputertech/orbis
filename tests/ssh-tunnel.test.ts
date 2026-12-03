import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import ssh2 from 'ssh2';
import { openSshTunnel } from '../app/ssh-tunnel';
import { parseProxyInput } from '../shared/proxy-input';
import type { ProxyRecord } from '../shared/types';

const { Server, utils } = ssh2 as any;

async function sshServer(password: string) {
  const hostKey = utils.generateKeyPairSync('ed25519').private;
  const server = new Server({ hostKeys: [hostKey] }, (client: any) => {
    client.on('authentication', (ctx: any) => ctx.method === 'password' && ctx.username === 'alice' && ctx.password === password ? ctx.accept() : ctx.reject(['password']));
    client.on('ready', () => client.on('tcpip', (accept: any, _reject: any, info: any) => {
      const stream = accept(); const upstream = net.connect(info.destPort, info.destIP);
      stream.pipe(upstream).pipe(stream); upstream.on('error', () => stream.destroy());
    }));
    client.on('error', () => {});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port as number, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

function socksGet(port: number, targetPort: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1'); let stage = 0; let body = '';
    socket.on('error', reject);
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])));
    socket.on('data', chunk => {
      if (stage === 0) { stage = 1; const host = Buffer.from('127.0.0.1'); const portBytes = Buffer.alloc(2); portBytes.writeUInt16BE(targetPort); socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, portBytes])); }
      else if (stage === 1) { if (chunk[1] !== 0) { reject(new Error(`SOCKS reply ${chunk[1]}`)); socket.destroy(); return; } stage = 2; socket.write('GET / HTTP/1.1\r\nHost: target\r\nConnection: close\r\n\r\n'); }
      else body += chunk.toString();
    });
    socket.on('end', () => resolve(body));
  });
}

const record = (port: number, password: string): ProxyRecord => ({ id: 'ssh', name: 'SSH', protocol: 'ssh', host: '127.0.0.1', port, username: 'alice', password, hasPassword: true, createdAt: '', lastCheck: { status: 'unchecked' } });

test('SSH proxies tunnel browser connections through a loopback SOCKS5 server', { timeout: 30000 }, async () => {
  const target = http.createServer((_req, res) => res.end('through-ssh')); await new Promise<void>(r => target.listen(0, '127.0.0.1', r));
  const ssh = await sshServer('s3cret');
  try {
    const tunnel = await openSshTunnel(record(ssh.port, 's3cret'));
    try { assert.match(await socksGet(tunnel.port, (target.address() as net.AddressInfo).port), /through-ssh/); }
    finally { await tunnel.close(); }
    await assert.rejects(openSshTunnel(record(ssh.port, 'wrong'), { readyTimeout: 5000 }), /SSH connection failed/);
  } finally { await ssh.close(); target.close(); }
});

test('SSH proxy addresses parse with or without a port', () => {
  assert.deepEqual(parseProxyInput('ssh://root:pw@vps.example'), { protocol: 'ssh', host: 'vps.example', port: 22, username: 'root', password: 'pw' });
  assert.equal(parseProxyInput('vps.example:2222:root:pw', 'ssh').protocol, 'ssh');
});

test('spam-list lookups reverse the IP and classify answers', async () => {
  const { checkSpamLists, reverseName } = await import('../app/ip-reputation');
  assert.equal(reverseName('203.0.113.7', 'bl.spamcop.net'), '7.113.0.203.bl.spamcop.net');
  assert.equal(reverseName('2001:db8::1', 'x.test'), '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.x.test');
  const result = await checkSpamLists('203.0.113.7', async name => {
    if (name.endsWith('bl.spamcop.net')) return ['127.0.0.2'];
    if (name.endsWith('zen.spamhaus.org')) return ['127.255.255.254'];
    if (name.endsWith('dnsbl.dronebl.org')) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  });
  assert.deepEqual(result.listed, ['SpamCop']);
  assert.deepEqual(result.unavailable, ['DroneBL', 'Spamhaus ZEN']);
  assert.equal(result.clean, 5); assert.equal(result.total, 8);
});
