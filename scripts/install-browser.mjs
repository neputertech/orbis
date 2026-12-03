import { spawn } from 'node:child_process';
import path from 'node:path';
const child = spawn(process.execPath, [path.resolve('node_modules/playwright-core/cli.js'), 'install', 'chromium', '--no-shell'], { stdio: 'inherit', windowsHide: true, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.resolve('runtime/browser') } });
child.on('exit', code => process.exit(code ?? 1));
