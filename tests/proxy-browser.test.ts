import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { BasicConstraintsExtension, SubjectAlternativeNameExtension, X509CertificateGenerator } from '@peculiar/x509';
import { BrowserManager } from '../app/browser';
import type { ProxyRecord, Vault } from '../shared/types';

const vault: Vault = { encrypt: value => Buffer.from(value).toString('base64'), decrypt: value => Buffer.from(value, 'base64').toString() };
const listen = async (server: net.Server) => { await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); return (server.address() as net.AddressInfo).port; };
const stop = (server: net.Server) => new Promise<void>(resolve => server.close(() => resolve()));
const record = (port: number, protocol: ProxyRecord['protocol'] = 'http', password = 'fixture-secret'): ProxyRecord => ({ id: randomUUID(), name: 'QA only', protocol, host: '127.0.0.1', port, username: 'tester', password, hasPassword: true, createdAt: '', lastCheck: { status: 'unchecked' } });
function manager(urls: string[]) {
  const dataDir = path.resolve('.test-data/proxy-browser-' + randomUUID()); fs.mkdirSync(dataDir, { recursive: true });
  return new BrowserManager({ dataDir, resourceDir: path.resolve('runtime'), vault, proxyCheckUrls: urls, onChange() {}, onClosed: async () => {} });
}

test('real Chromium proxy checks return geography, fall back to IP-only, reject credentials and never connect directly', { timeout: 120000 }, async () => {
  let received = 0, routed = 0;
  const origin = http.createServer((req, res) => {
    received++; res.setHeader('Content-Type', 'application/json');
    if (req.url === '/unavailable') { res.writeHead(429); res.end('{}'); return; }
    res.end(JSON.stringify(req.url === '/ip' ? { ip: '192.0.2.9' } : { ip: '192.0.2.9', country: 'NP', city: 'Kathmandu', region: 'Bagmati Province', timezone: 'Asia/Kathmandu', org: 'AS123 QA network' }));
  });
  const originPort = await listen(origin), base = `http://127.0.0.1:${originPort}`;
  const proxy = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('tester:fixture-secret').toString('base64')) { res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="fixture"' }); res.end(); return; }
    const target = new URL(req.url!);
    if (target.hostname !== '127.0.0.1' || Number(target.port) !== originPort) { res.writeHead(502); res.end(); return; }
    routed++;
    const upstream = http.request(target, response => { res.writeHead(response.statusCode!, response.headers); response.pipe(res); });
    upstream.on('error', () => { res.writeHead(502); res.end(); }); upstream.end();
  });
  proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
  const proxyPort = await listen(proxy);
  try {
    const good = await manager([base + '/details']).checkProxy(record(proxyPort));
    assert.equal(good.status, 'healthy', good.error); assert.equal(good.ip, '192.0.2.9'); assert.equal(good.city, 'Kathmandu');
    assert.equal(good.country, 'Nepal'); assert.equal(good.timezone, 'Asia/Kathmandu'); assert.ok(routed > 0);
    const fallback = await manager([base + '/unavailable', base + '/ip']).checkProxy(record(proxyPort));
    assert.equal(fallback.status, 'healthy', fallback.error); assert.equal(fallback.ip, '192.0.2.9'); assert.equal(fallback.city, undefined);
    const before = received;
    const rejected = await manager([base + '/details']).checkProxy(record(proxyPort, 'http', 'incorrect-secret'));
    assert.equal(rejected.status, 'error'); assert.ok(!rejected.error?.includes('incorrect-secret')); assert.equal(received, before, 'A failed proxy must never bypass to a direct request');
    const unavailable = net.createServer(); const closed = await listen(unavailable); await stop(unavailable);
    const refused = await manager([base + '/details']).checkProxy(record(closed));
    assert.equal(refused.status, 'error'); assert.equal(received, before, 'A refused proxy must not use a direct connection');
  } finally { proxy.closeAllConnections(); origin.closeAllConnections(); await stop(proxy); await stop(origin); }
});

async function bytes(socket: net.Socket, length: number): Promise<Buffer> {
  for (;;) {
    const value = socket.read(length); if (value) return value;
    if (socket.destroyed || socket.readableEnded) throw new Error('SOCKS fixture disconnected');
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => { socket.off('readable', ready); socket.off('error', failed); socket.off('end', ended); error ? reject(error) : resolve(); };
      const ready = () => done(), failed = (error: Error) => done(error), ended = () => done(new Error('SOCKS fixture ended'));
      socket.once('readable', ready); socket.once('error', failed); socket.once('end', ended);
    });
  }
}

test('SOCKS5 authentication routes real browser verification and rejects the wrong password', { timeout: 90000 }, async () => {
  let received = 0;
  const origin = http.createServer((_req, res) => { received++; res.setHeader('Content-Type', 'application/json'); res.end('{"ip":"192.0.2.11","country":"GB","city":"London","timezone":"Europe/London"}'); });
  const originPort = await listen(origin);
  const sockets = new Set<net.Socket>();
  const proxy = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    socket.setTimeout(12000, () => socket.destroy());
    void (async () => {
      const greeting = await bytes(socket, 2); assert.equal(greeting[0], 5);
      const methods = await bytes(socket, greeting[1]); if (!methods.includes(2)) throw new Error('Expected authentication');
      socket.write(Buffer.from([5, 2])); const auth = await bytes(socket, 2);
      const username = (await bytes(socket, auth[1])).toString(), size = (await bytes(socket, 1))[0], password = (await bytes(socket, size)).toString();
      if (username !== 'tester' || password !== 'fixture-secret') { socket.end(Buffer.from([1, 1])); return; }
      socket.write(Buffer.from([1, 0])); const request = await bytes(socket, 4); assert.equal(request[1], 1);
      let host = '';
      if (request[3] === 1) host = [...await bytes(socket, 4)].join('.');
      else if (request[3] === 3) host = (await bytes(socket, (await bytes(socket, 1))[0])).toString();
      else throw new Error('Unexpected address type');
      const port = (await bytes(socket, 2)).readUInt16BE();
      if (host !== '127.0.0.1' || port !== originPort) throw new Error('Outside fixture destination');
      const upstream = net.createConnection({ host, port }); sockets.add(upstream); upstream.on('close', () => sockets.delete(upstream));
      upstream.on('error', () => socket.destroy()); await once(upstream, 'connect');
      socket.setTimeout(0); socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      socket.on('close', () => upstream.destroy()); upstream.on('close', () => socket.destroy()); socket.pipe(upstream).pipe(socket);
    })().catch(() => socket.destroy());
  });
  const proxyPort = await listen(proxy), checker = manager([`http://127.0.0.1:${originPort}/`]);
  try {
    const good = await checker.checkProxy(record(proxyPort, 'socks5')); assert.equal(good.status, 'healthy', good.error); assert.equal(good.timezone, 'Europe/London');
    const before = received, bad = await checker.checkProxy(record(proxyPort, 'socks5', 'wrong-secret'));
    assert.equal(bad.status, 'error'); assert.equal(received, before);
  } finally { for (const socket of sockets) socket.destroy(); origin.closeAllConnections(); await stop(proxy); await stop(origin); }
});

test('HTTPS proxies validate their TLS certificate and route requests with an explicitly trusted test CA', { timeout: 90000 }, async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const certificate = await X509CertificateGenerator.createSelfSigned({ name: 'CN=Orbis QA only', keys, signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    notBefore: new Date(Date.now() - 60000), notAfter: new Date(Date.now() + 3600000), extensions: [new BasicConstraintsExtension(true, undefined, true), new SubjectAlternativeNameExtension([{ type: 'ip', value: '127.0.0.1' }])] });
  const cert = certificate.toString('pem'), der = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');
  const key = '-----BEGIN PRIVATE KEY-----\n' + der.match(/.{1,64}/g)!.join('\n') + '\n-----END PRIVATE KEY-----';
  let requests = 0;
  const proxy = https.createServer({ key, cert }, (req, res) => {
    if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('tester:fixture-secret').toString('base64')) { res.writeHead(407); res.end(); return; }
    requests++; res.setHeader('Content-Type', 'application/json'); res.end('{"ip":"192.0.2.12","country":"US","city":"Chicago","timezone":"America/Chicago"}');
  });
  const proxyPort = await listen(proxy), checker = manager(['http://fixture.example/json']);
  const original = tls.getCACertificates('default');
  try {
    const untrusted = await checker.checkProxy(record(proxyPort, 'https')); assert.equal(untrusted.status, 'error'); assert.equal(requests, 0);
    // Only this test process trusts this ephemeral CA; Windows and Chromium trust settings are untouched.
    tls.setDefaultCACertificates([...original, cert]);
    const trusted = await checker.checkProxy(record(proxyPort, 'https')); assert.equal(trusted.status, 'healthy', trusted.error);
    assert.equal(trusted.city, 'Chicago'); assert.ok(requests >= 1);
  } finally { tls.setDefaultCACertificates(original); proxy.closeAllConnections(); await stop(proxy); }
});

test('SOCKS4 routes real traffic with its user ID and rejects a different user without direct fallback',{timeout:60000},async()=>{
  let received=0;const origin=http.createServer((_req,res)=>{received++;res.setHeader('Content-Type','application/json');res.end('{"ip":"192.0.2.14"}');});const originPort=await listen(origin);
  const sockets=new Set<net.Socket>();
  const proxy=net.createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));let data=Buffer.alloc(0);const parse=(chunk:Buffer)=>{data=Buffer.concat([data,chunk]);if(data.length<9)return;const end=data.indexOf(0,8);if(end<0)return;socket.removeListener('data',parse);
    const port=data.readUInt16BE(2),host=[...data.subarray(4,8)].join('.'),user=data.subarray(8,end).toString();if(data[0]!==4||data[1]!==1||user!=='tester'||host!=='127.0.0.1'||port!==originPort){socket.end(Buffer.from([0,91,0,0,0,0,0,0]));return;}
    const upstream=net.createConnection({host,port});sockets.add(upstream);upstream.on('close',()=>sockets.delete(upstream));upstream.on('error',()=>socket.destroy());upstream.on('connect',()=>{socket.write(Buffer.from([0,90,0,0,0,0,0,0]));if(data.length>end+1)upstream.write(data.subarray(end+1));socket.pipe(upstream).pipe(socket);});socket.on('close',()=>upstream.destroy());};socket.on('data',parse);socket.on('error',()=>{});
  });const proxyPort=await listen(proxy),checker=manager([`http://127.0.0.1:${originPort}/`]);
  try{const good=record(proxyPort,'socks4','');assert.equal((await checker.checkProxy(good)).status,'healthy');const before=received;const bad=await checker.checkProxy({...good,username:'wrong'});assert.equal(bad.status,'error');assert.equal(received,before);}
  finally{for(const socket of sockets)socket.destroy();origin.closeAllConnections();await stop(proxy);await stop(origin);}
});
