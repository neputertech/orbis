import { build } from 'esbuild';
import path from 'node:path';
await build({ entryPoints: ['app/main.ts'], outfile: 'dist-electron/main.cjs', bundle: true, platform: 'node', format: 'cjs', target: 'node22', alias: { 'pe-library':path.resolve('node_modules/pe-library/dist/index.js'),resedit:path.resolve('node_modules/resedit/dist/index.js') }, external: ['electron', 'playwright-core', 'proxy-chain', 'adm-zip', 'ssh2'], sourcemap: true });
await build({ entryPoints: ['app/preload.ts'], outfile: 'dist-electron/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'], target: 'node22' });
