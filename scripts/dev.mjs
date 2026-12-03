import { spawn } from 'node:child_process';
import { build } from 'esbuild';
await import('./build-electron.mjs');
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit', windowsHide: true });
for (let attempt = 0; attempt < 100; attempt++) { try { await fetch('http://127.0.0.1:5173'); break; } catch { await new Promise(r => setTimeout(r, 150)); } }
const electronPath = (await import('electron')).default;
const desktop = spawn(electronPath, ['.'], { stdio: 'inherit', windowsHide: true, env: { ...process.env, ORBIS_DEV_URL: 'http://127.0.0.1:5173' } });
desktop.on('exit', code => { server.kill(); process.exit(code ?? 0); });
process.on('SIGINT', () => { desktop.kill(); server.kill(); });
