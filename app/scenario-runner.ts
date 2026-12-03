import fs from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { describeStep, type Scenario, type ScenarioStep } from '../shared/scenario';
import { pause, StopError, type JobHandle } from './automation';

class BreakLoop {}
class EndScenario { constructor(public success: boolean, public message: string) {} }

export interface ScenarioEnvironment {
  context: BrowserContext; profile: { id: string; name: string }; filesDir: string; handle: JobHandle;
  variables?: Record<string, string>;
  updateProfile(change: { status?: string; notes?: string; notesMode?: 'append' | 'replace'; tags?: string[] }): Promise<void>;
}

const FIRST = ['James', 'Mary', 'John', 'Linda', 'Michael', 'Sarah', 'David', 'Emma', 'Daniel', 'Olivia', 'Lucas', 'Sophia', 'Liam', 'Mia', 'Noah', 'Ava', 'Ethan', 'Chloe', 'Leo', 'Grace'];
const LAST = ['Smith', 'Johnson', 'Brown', 'Taylor', 'Miller', 'Wilson', 'Moore', 'Clark', 'Walker', 'Young', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Hill', 'Turner', 'Parker'];
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const pick = <T>(list: T[]) => list[randomInt(list.length)];
const fileLocks = new Map<string, Promise<unknown>>();
async function withFile<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const previous = fileLocks.get(file) ?? Promise.resolve(); let release!: () => void;
  const current = new Promise<void>(r => { release = r; }); fileLocks.set(file, previous.then(() => current));
  await previous.catch(() => {}); try { return await fn(); } finally { release(); if (fileLocks.get(file) === current) fileLocks.delete(file); }
}
/** A password with at least one lowercase letter, capital, digit and symbol, shuffled. */
export function password(length: number): string {
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%&*?'];
  const chars = sets.map(set => set[randomInt(set.length)]);
  while (chars.length < Math.max(4, length)) { const set = pick(sets); chars.push(set[randomInt(set.length)]); }
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}
export function spin(text: string): string {
  let out = text, guard = 0;
  while (/\{[^{}]*\|[^{}]*\}/.test(out) && guard++ < 1000) out = out.replace(/\{([^{}]*\|[^{}]*)\}/, (_m, body: string) => pick(body.split('|')));
  return out;
}
export function jsonPath(value: unknown, pathText: string): unknown {
  return pathText.split('.').filter(Boolean).reduce<any>((node, key) => node == null ? undefined : node[/^\d+$/.test(key) ? Number(key) : key], value);
}
export function safeFile(dir: string, name: string): string {
  const clean = name.trim(); if (!clean || path.isAbsolute(clean) || clean.split(/[\\/]/).includes('..')) throw new Error('Use a file name inside the scenario files folder');
  const full = path.resolve(dir, clean); if (!full.startsWith(path.resolve(dir) + path.sep)) throw new Error('Use a file name inside the scenario files folder'); return full;
}

/** Runs a scenario in a profile's browser. Each step logs to the run; failures follow the step's “on failure” choice. */
export async function runScenario(scenario: Scenario, env: ScenarioEnvironment): Promise<void> {
  const { context, handle } = env; const vars: Record<string, string> = { ...scenario.variables, ...env.variables };
  let page: Page = context.pages().find(p => !p.isClosed()) ?? await context.newPage();
  let lastOpened: Page = page; const onPage = (p: Page) => { lastOpened = p; }; context.on('page', onPage);
  let mouse = { x: randomInt(100, 500), y: randomInt(100, 400) }; let executed = 0;
  const system = (name: string, loop: { index: number; item: string }) => {
    const now = new Date();
    return ({ profile_id: env.profile.id, profile_name: env.profile.name, loop_index: String(loop.index), item: loop.item, date: now.toISOString().slice(0, 10), time: now.toTimeString().slice(0, 8).replaceAll(':', '-'), timestamp: String(now.getTime()) } as Record<string, string>)[name];
  };
  let loopState = { index: 0, item: '' };
  const fill = (value: unknown) => String(value ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, name: string) => vars[name] ?? system(name, loopState) ?? '');
  const num = (value: unknown, fallback = 0) => { const n = Number(fill(value)); return Number.isFinite(n) ? n : fallback; };
  const current = () => { if (page.isClosed()) page = context.pages().filter(p => !p.isClosed()).at(-1) ?? page; return page; };
  const locate = (p: ScenarioStep['params']): Locator => {
    const selector = fill(p.selector); if (!selector) throw new Error('Choose an element');
    if (p.by === 'xpath') return current().locator(`xpath=${selector}`).first();
    if (p.by === 'text') return current().getByText(selector).first();
    return current().locator(selector).first();
  };
  /** Moves the mouse along a slightly curved path with a variable number of steps. */
  const moveTo = async (x: number, y: number) => {
    const p = current(); const from = mouse; const distance = Math.hypot(x - from.x, y - from.y);
    const cx = (from.x + x) / 2 + randomInt(-80, 81) * Math.min(1, distance / 400), cy = (from.y + y) / 2 + randomInt(-60, 61) * Math.min(1, distance / 400);
    const steps = Math.max(6, Math.min(40, Math.round(distance / 25)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, e = t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      await p.mouse.move((1 - e) ** 2 * from.x + 2 * (1 - e) * e * cx + e ** 2 * x, (1 - e) ** 2 * from.y + 2 * (1 - e) * e * cy + e ** 2 * y);
      if (i % 4 === 0) await pause(randomInt(4, 14), handle.signal);
    }
    mouse = { x, y };
  };
  const pointIn = async (locator: Locator, timeout: number) => {
    await locator.waitFor({ state: 'visible', timeout }); await locator.scrollIntoViewIfNeeded({ timeout });
    const box = await locator.boundingBox(); if (!box) throw new Error('The element has no visible area');
    return { x: box.x + box.width * (0.3 + Math.random() * 0.4), y: box.y + box.height * (0.3 + Math.random() * 0.4) };
  };
  const wheel = async (total: number) => {
    let left = total;
    while (Math.abs(left) > 0) { const step = Math.sign(left) * Math.min(Math.abs(left), randomInt(90, 260)); await current().mouse.wheel(0, step); left -= step; await pause(randomInt(40, 160), handle.signal); }
  };
  const condition = async (p: ScenarioStep['params']): Promise<boolean> => {
    const value = fill(p.value); const variable = vars[String(p.variable ?? '')] ?? '';
    let result: boolean;
    switch (p.condition) {
      case 'element_exists': result = await locate(p).count() > 0; break;
      case 'element_visible': result = await locate(p).isVisible(); break;
      case 'url_contains': result = current().url().includes(value); break;
      case 'text_contains': result = (await current().locator('body').innerText().catch(() => '')).includes(value); break;
      case 'equals': result = variable === value; break;
      case 'contains': result = variable.includes(value); break;
      case 'not_empty': result = variable.trim() !== ''; break;
      case 'greater': result = Number(variable) > Number(value); break;
      default: throw new Error('Unknown condition');
    }
    return p.negate === true || p.negate === 'true' ? !result : result;
  };

  async function step(s: ScenarioStep): Promise<void> {
    const p = s.params; const timeout = Math.max(1, num(p.timeout, 30)) * 1000; const pg = current(); pg.setDefaultTimeout(timeout);
    switch (s.type) {
      case 'open_url': await pg.goto(fill(p.url), { waitUntil: (['load', 'domcontentloaded', 'networkidle'].includes(String(p.waitUntil)) ? p.waitUntil : 'load') as any, timeout }); break;
      case 'new_tab': { page = await context.newPage(); await page.bringToFront().catch(() => {}); const url = fill(p.url); if (url) await page.goto(url, { waitUntil: 'load', timeout }); break; }
      case 'switch_tab': {
        const pages = context.pages().filter(x => !x.isClosed());
        const next = p.mode === 'last' ? (lastOpened.isClosed() ? pages.at(-1) : lastOpened) : p.mode === 'url' ? pages.find(x => x.url().includes(fill(p.url))) : pages[num(p.index, 1) - 1];
        if (!next) throw new Error('No matching tab'); page = next; await page.bringToFront(); break;
      }
      case 'close_tab': { const closing = current(); const others = context.pages().filter(x => x !== closing && !x.isClosed()); if (!others.length) await context.newPage(); await closing.close(); page = context.pages().filter(x => !x.isClosed()).at(-1)!; await page.bringToFront().catch(() => {}); break; }
      case 'reload': await pg.reload({ timeout }); break;
      case 'go_back': await pg.goBack({ timeout }); break;
      case 'click': {
        const target = p.by === 'coordinates' ? { x: num(p.x), y: num(p.y) } : await pointIn(locate(p), timeout);
        await moveTo(target.x, target.y); await pause(randomInt(60, 220), handle.signal);
        await pg.mouse.click(target.x, target.y, { button: (['left', 'right', 'middle'].includes(String(p.button)) ? p.button : 'left') as any, clickCount: Number(p.clicks) === 2 ? 2 : 1, delay: randomInt(40, 130) });
        break;
      }
      case 'hover': { const target = await pointIn(locate(p), timeout); await moveTo(target.x, target.y); break; }
      case 'scroll': {
        if (p.mode === 'by') await wheel(num(p.pixels, 800));
        else if (p.mode === 'element') { const loc = locate(p); for (let i = 0; i < 40 && !(await loc.isVisible().catch(() => false) && await loc.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }).catch(() => false)); i++) { const box = await loc.boundingBox().catch(() => null); await wheel(box ? Math.max(-1500, Math.min(1500, box.y - 200)) : 600); } await loc.scrollIntoViewIfNeeded({ timeout }); }
        else { for (let i = 0; i < 200; i++) { const done = await pg.evaluate(top => top ? scrollY <= 0 : innerHeight + scrollY >= document.documentElement.scrollHeight - 2, p.mode === 'top'); if (done) break; await wheel(p.mode === 'top' ? -randomInt(400, 900) : randomInt(400, 900)); } }
        break;
      }
      case 'select_option': { const loc = locate(p); const value = fill(p.value); await loc.selectOption(value, { timeout }).catch(() => loc.selectOption({ label: value }, { timeout })); break; }
      case 'upload_file': await locate(p).setInputFiles(safeFile(env.filesDir, fill(p.file)), { timeout }); break;
      case 'type_text': {
        if (p.target !== 'focused') { const loc = locate(p); const target = await pointIn(loc, timeout); await moveTo(target.x, target.y); await pg.mouse.click(target.x, target.y, { delay: randomInt(40, 120) }); if (p.clear !== false && p.clear !== 'false') await loc.fill(''); }
        const min = Math.max(0, num(p.minDelay, 60)), max = Math.max(min, num(p.maxDelay, 180));
        for (const char of fill(p.text)) { if (char === '\n') await pg.keyboard.press('Enter'); else await pg.keyboard.type(char); await pause(randomInt(min, max + 1), handle.signal); }
        break;
      }
      case 'press_key': for (let i = 0; i < Math.max(1, Math.min(100, num(p.times, 1))); i++) { await pg.keyboard.press(fill(p.key)); await pause(randomInt(50, 160), handle.signal); } break;
      case 'wait': { const min = Math.max(0, num(p.min, 1)), max = Math.max(min, num(p.max, min)); await pause(randomInt(Math.round(min * 1000), Math.round(max * 1000) + 1), handle.signal); break; }
      case 'wait_element': await locate(p).waitFor({ state: (['visible', 'attached', 'hidden'].includes(String(p.state)) ? p.state : 'visible') as any, timeout }); break;
      case 'wait_url': { const part = fill(p.contains); await pg.waitForURL(url => url.href.includes(part), { timeout }); break; }
      case 'set_variable': { const name = String(p.variable); const value = fill(p.value); vars[name] = p.mode === 'append' ? (vars[name] ?? '') + value : p.mode === 'add' ? String(Number(vars[name] ?? 0) + Number(value)) : value; break; }
      case 'get_text': vars[String(p.variable)] = (await locate(p).innerText({ timeout })).trim(); break;
      case 'get_attribute': vars[String(p.variable)] = await locate(p).getAttribute(fill(p.attribute), { timeout }) ?? ''; break;
      case 'get_url': vars[String(p.variable)] = pg.url(); break;
      case 'random': {
        const length = Math.max(1, Math.min(256, num(p.length, 12)));
        const value = p.kind === 'number' ? String(randomInt(Math.floor(num(p.min, 1)), Math.floor(num(p.max, 100)) + 1))
          : p.kind === 'first_name' ? pick(FIRST) : p.kind === 'last_name' ? pick(LAST)
          : p.kind === 'email' ? `${pick(FIRST).toLowerCase()}.${pick(LAST).toLowerCase()}${randomInt(10, 9999)}@${fill(p.domain) || 'gmail.com'}`
          : p.kind === 'password' ? password(length)
          : p.kind === 'pick' ? (() => { const lines = fill(p.list).split(/\r?\n/).map(l => l.trim()).filter(Boolean); if (!lines.length) throw new Error('Add lines to choose from'); return pick(lines); })()
          : Array.from({ length }, () => ALNUM[randomInt(ALNUM.length)]).join('');
        vars[String(p.variable)] = value; break;
      }
      case 'spintax': vars[String(p.variable)] = spin(fill(p.text)); break;
      case 'eval_js': {
        const code = fill(p.code); const result = await pg.evaluate(/\breturn\b/.test(code) ? `(async () => { ${code} })()` : code);
        if (p.variable) vars[String(p.variable)] = typeof result === 'string' ? result : JSON.stringify(result ?? ''); break;
      }
      case 'screenshot': { const file = safeFile(env.filesDir, fill(p.file || '{{profile_name}}-{{timestamp}}.png').replace(/[<>:"|?*]/g, '_')); await fs.mkdir(path.dirname(file), { recursive: true }); await pg.screenshot({ path: file, fullPage: p.fullPage === true || p.fullPage === 'true' }); handle.log(`Saved screenshot ${path.basename(file)}`); break; }
      case 'read_file': {
        const file = safeFile(env.filesDir, fill(p.file));
        vars[String(p.variable)] = await withFile(file, async () => {
          const content = await fs.readFile(file, 'utf8').catch(() => { throw new Error(`File ${path.basename(file)} was not found in the scenario files folder`); });
          const lines = content.split(/\r?\n/).filter(l => l.trim() !== '');
          if (p.mode === 'all') return content;
          if (!lines.length) throw new Error(`File ${path.basename(file)} has no lines left`);
          if (p.mode === 'line') { const line = lines[num(p.line, 1) - 1]; if (line === undefined) throw new Error('That line number does not exist'); return line; }
          if (p.mode === 'random') return pick(lines);
          const [first, ...rest] = lines; await fs.writeFile(file, rest.join('\n') + (rest.length ? '\n' : '')); return first;
        });
        break;
      }
      case 'write_file': { const file = safeFile(env.filesDir, fill(p.file)); await fs.mkdir(path.dirname(file), { recursive: true }); await withFile(file, () => p.append === false || p.append === 'false' ? fs.writeFile(file, fill(p.text)) : fs.appendFile(file, fill(p.text) + '\n')); break; }
      case 'http_request': {
        const headers: Record<string, string> = {}; for (const line of fill(p.headers).split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
        const response = await context.request.fetch(fill(p.url), { method: String(p.method || 'GET'), headers, ...(fill(p.body) ? { data: fill(p.body) } : {}), timeout, failOnStatusCode: false });
        let body = await response.text();
        if (p.jsonPath) { const value = jsonPath(JSON.parse(body), fill(p.jsonPath)); body = typeof value === 'string' ? value : JSON.stringify(value ?? ''); }
        if (p.variable) vars[String(p.variable)] = body; if (p.statusVariable) vars[String(p.statusVariable)] = String(response.status());
        handle.log(`HTTP ${p.method || 'GET'} ${new URL(fill(p.url)).host} → ${response.status()}`); break;
      }
      case 'log': handle.log(fill(p.message)); break;
      case 'break': throw new BreakLoop();
      case 'stop': throw new EndScenario(p.result !== 'error', fill(p.message));
      case 'set_status': await env.updateProfile({ status: fill(p.status) }); break;
      case 'set_notes': await env.updateProfile({ notes: fill(p.text), notesMode: p.mode === 'replace' ? 'replace' : 'append' }); break;
      case 'add_tags': await env.updateProfile({ tags: fill(p.tags).split(',').map(t => t.trim()).filter(Boolean) }); break;
      case 'if': await block((await condition(p)) ? s.children ?? [] : s.elseChildren ?? []); break;
      case 'loop': {
        const max = Math.max(1, Math.min(100000, num(p.max, 1000))); const saved = loopState;
        const items = p.mode === 'lines' ? (vars[String(p.list)] ?? '').split(/\r?\n/).filter(l => l.trim() !== '') : [];
        try {
          for (let i = 0; i < max; i++) {
            if (p.mode === 'count' && i >= num(p.count, 1)) break;
            if (p.mode === 'lines' && i >= items.length) break;
            if (p.mode === 'while_element' && await locate(p).count() === 0) break;
            loopState = { index: i + 1, item: items[i] ?? '' };
            try { await block(s.children ?? []); } catch (error) { if (error instanceof BreakLoop) break; throw error; }
          }
        } finally { loopState = saved; }
        break;
      }
      default: throw new Error(`Unknown block “${s.type}”`);
    }
  }

  async function block(steps: ScenarioStep[]): Promise<void> {
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]; if (s.disabled) continue;
      if (handle.signal.aborted) throw new StopError();
      if (++executed > 100000) throw new Error('The scenario ran more than 100,000 steps; it was stopped to protect the profile');
      const label = describeStep(s); const retries = Math.max(0, Math.min(10, Number(s.retries ?? 0)));
      let attempt = 0;
      for (;;) {
        try { await step(s); break; }
        catch (error: any) {
          if (error instanceof BreakLoop || error instanceof EndScenario || error instanceof StopError || handle.signal.aborted) throw error;
          const message = String(error?.message ?? error).split('\n')[0];
          if (/has been closed/i.test(message)) throw new Error('The profile’s browser was closed during the run');
          if (attempt++ < retries) { handle.log(`${label}: ${message} — retrying (${attempt}/${retries})`, 'error'); await pause(1000, handle.signal); continue; }
          if (s.onError === 'continue') { handle.log(`${label}: ${message} — continuing`, 'error'); break; }
          if (s.onError === 'goto') { const target = steps.findIndex(x => x.id === s.gotoStep); if (target >= 0) { handle.log(`${label}: ${message} — jumping to “${describeStep(steps[target])}”`, 'error'); i = target - 1; break; } }
          throw new Error(`${label}: ${message}`);
        }
      }
      if (steps === scenario.steps) handle.progress(i + 1, label);
    }
  }

  try {
    handle.log(`Running “${scenario.name}” in ${env.profile.name}`);
    await block(scenario.steps);
    handle.log('Scenario finished', 'success');
  } catch (error) {
    if (error instanceof EndScenario) { handle.log(error.message || (error.success ? 'Scenario stopped by a Stop block' : 'Scenario ended with a failure'), error.success ? 'success' : 'error'); if (!error.success) throw new Error(error.message || 'Stopped by a failure Stop block'); return; }
    if (error instanceof BreakLoop) return;
    throw error;
  } finally { context.off('page', onPage); }
}
