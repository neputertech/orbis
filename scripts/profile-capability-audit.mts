import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { randomUUID, randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { chromium } from 'playwright-core';
import { BrowserManager } from '../app/browser';
import type { Profile, Vault } from '../shared/types';

// Diagnostic baseline, not a fingerprint-protection test or a claim of Dolphin parity.
// Uses fresh directories and a local page. Never reads the user's running browser profiles.
const root = path.resolve('.test-data/profile-capabilities-' + randomUUID());
await fs.mkdir(root, { recursive: true });
const secret = randomBytes(32);
const vault: Vault = {
  encrypt(value) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', secret, iv); const bytes = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64'); },
  decrypt(value) { const data = Buffer.from(value, 'base64'), cipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12)); cipher.setAuthTag(data.subarray(12, 28)); return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(); },
};
const headers: Record<string, { userAgent: string; language: string }> = {};
const fixture = http.createServer((req, res) => {
  const key = new URL(req.url!, 'http://127.0.0.1').pathname;
  if (key === '/a' || key === '/b') headers[key] = { userAgent: req.headers['user-agent'] || '', language: req.headers['accept-language'] || '' };
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><meta charset="utf-8"><title>Orbis local profile capability audit</title><h1>Local profile capability audit</h1><p>This isolated diagnostic closes automatically.</p>');
});
await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;
const resourceDir = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Orbis', 'resources');
const browser = new BrowserManager({ dataDir: root, resourceDir, vault, onChange() {}, onClosed: async () => {} });
const make = (name: string, suffix: string, locale: string, timezone: string, userAgent = ''): Profile => ({
  id: randomUUID(), name, group: 'Isolated capability audit', tags: [], platform: 'general', color: '#ff6868', notes: '', proxyId: null, extensionIds: [],
  startupUrls: [base + suffix], locale, timezone, userAgent, syncEnabled: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  lastOpenedAt: null, deletedAt: null, revision: 1, syncRevision: null, syncedAt: null,
});
const profiles = [make('Capability audit A', '/a', 'en-US', 'Asia/Kathmandu'), make('Capability audit B', '/b', 'en-GB', 'Europe/London', 'Orbis-Capability-Audit/0.2.1')];
const results: any[] = [];
try {
  for (const [index, profile] of profiles.entries()) {
    const runtime = await browser.start(profile, null, [], { headless: !process.argv.includes('--headed') });
    const connection = await chromium.connectOverCDP(runtime.endpoint!, { noDefaults: true });
    const page = connection.contexts()[0].pages()[0];
    if (index === 0) await page.evaluate(() => { document.cookie = 'audit_marker=profile-a;max-age=3600;path=/'; localStorage.setItem('audit_marker', 'profile-a'); });
    const observed = await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 280; canvas.height = 70;
      const draw = canvas.getContext('2d')!; draw.fillStyle = '#e18d66'; draw.fillRect(5, 6, 160, 40); draw.fillStyle = '#31415a'; draw.font = '18px Arial'; draw.fillText('Orbis profile capability audit', 8, 32);
      const gl = document.createElement('canvas').getContext('webgl'); const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      const marker = document.createElement('div'); marker.style.cssText = 'position:absolute;left:12.5px;top:14.75px;width:113.375px;height:17.625px;transform:rotate(.1deg)'; document.body.append(marker);
      const rect = marker.getBoundingClientRect(); marker.remove();
      let audio: number[] | null = null;
      try { const context = new OfflineAudioContext(1, 512, 44100); const oscillator = context.createOscillator(); oscillator.type = 'triangle'; oscillator.frequency.value = 1000; oscillator.connect(context.destination); oscillator.start(); const buffer = await context.startRendering(); audio = [...buffer.getChannelData(0)]; } catch {}
      const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { toJSON(): any; getHighEntropyValues(values: string[]): Promise<any> } };
      const hints = nav.userAgentData ? { low: nav.userAgentData.toJSON(), high: await nav.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'platformVersion', 'fullVersionList']) } : null;
      let mediaDeviceKinds: string[] | null = null;
      try { mediaDeviceKinds = (await navigator.mediaDevices.enumerateDevices()).map(device => device.kind); } catch {}
      const worker = await new Promise<any>(resolve => {
        const url = URL.createObjectURL(new Blob([`postMessage({userAgent:navigator.userAgent,language:navigator.language,hardwareConcurrency:navigator.hardwareConcurrency,deviceMemory:navigator.deviceMemory,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone})`], { type: 'text/javascript' }));
        const target = new Worker(url);
        const timer = setTimeout(() => { target.terminate(); URL.revokeObjectURL(url); resolve({ error: 'Worker observation timed out' }); }, 5000);
        target.onmessage = event => { clearTimeout(timer); target.terminate(); URL.revokeObjectURL(url); resolve(event.data); };
        target.onerror = () => { clearTimeout(timer); target.terminate(); URL.revokeObjectURL(url); resolve({ error: 'Worker observation unavailable' }); };
      });
      return { userAgent: navigator.userAgent, clientHints: hints, platform: navigator.platform, language: navigator.language, languages: navigator.languages,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, hardwareConcurrency: navigator.hardwareConcurrency, deviceMemory: nav.deviceMemory,
        webdriver: navigator.webdriver, doNotTrack: navigator.doNotTrack, screen: { width: screen.width, height: screen.height, colorDepth: screen.colorDepth, pixelRatio: devicePixelRatio },
        canvasData: canvas.toDataURL(), webgl: gl ? { vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : null, renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null } : null,
        audioData: audio, clientRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, webgpuAvailable: 'gpu' in navigator,
        webRtcAvailable: typeof RTCPeerConnection !== 'undefined', mediaDeviceKinds, cookie: document.cookie, localStorageMarker: localStorage.getItem('audit_marker'), worker };
    });
    const { canvasData, audioData, ...properties } = observed;
    const normalized = { ...properties, canvasHash: createHash('sha256').update(canvasData).digest('hex'), audioHash: audioData ? createHash('sha256').update(Buffer.from(new Float32Array(audioData).buffer)).digest('hex') : null };
    results.push({ profile: { id: profile.id, locale: profile.locale, timezone: profile.timezone, userAgent: profile.userAgent || '(browser default)' }, headers: headers[index === 0 ? '/a' : '/b'], observed: normalized });
    await browser.stop(profile.id);
  }
  const properties = ['hardwareConcurrency', 'deviceMemory', 'screen', 'canvasHash', 'webgl', 'audioHash', 'clientRect', 'webgpuAvailable', 'webRtcAvailable', 'doNotTrack'];
  const comparison = Object.fromEntries(properties.map(key => [key, JSON.stringify(results[0].observed[key]) === JSON.stringify(results[1].observed[key])]));
  const report = { auditedAt: new Date().toISOString(), mode: process.argv.includes('--headed') ? 'headed' : 'headless', executable: browser.getExecutablePath(),
    scope: 'Two isolated direct-connection profiles on a local page. No Dolphin internals, public fingerprint checkers, real user sessions, public STUN servers, location prompts or device permissions were accessed.',
    results, sameBetweenProfiles: comparison, limitations: ['Matching samples are not a guarantee that all observable fingerprints match.', 'A differing value is not proof of deliberate fingerprint protection.', 'WebRTC API availability does not prove whether public IP leakage occurs.', 'Browser-reported CPU and memory values are not a physical hardware inventory.'] };
  await fs.mkdir(path.resolve('docs/qa'), { recursive: true }); await fs.writeFile(path.resolve('docs/qa/profile-capabilities-0.2.1.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ mode: report.mode, executable: report.executable, independentStorage: results[0].observed.localStorageMarker === 'profile-a' && results[1].observed.localStorageMarker === null,
    manualSettings: results.map(result => ({ language: result.observed.language, timezone: result.observed.timezone, userAgent: result.observed.userAgent, worker: result.observed.worker })),
    browserReported: { hardwareConcurrency: results[0].observed.hardwareConcurrency, deviceMemory: results[0].observed.deviceMemory, webdriver: results[0].observed.webdriver, webgl: results[0].observed.webgl }, sameBetweenProfiles: comparison }, null, 2));
} finally { await browser.closeAll(); fixture.closeAllConnections(); await new Promise<void>(resolve => fixture.close(() => resolve())); }
