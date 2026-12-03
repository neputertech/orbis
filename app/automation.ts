import { randomInt, randomUUID } from 'node:crypto';
import type { BrowserContext, Page } from 'playwright-core';
import type { AutomationJob } from '../shared/types';

export class StopError extends Error { constructor() { super('Stopped'); } }

/** Waits, but ends early with StopError when the job is stopped. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new StopError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, Math.max(0, ms));
    const abort = () => { clearTimeout(timer); reject(new StopError()); };
    signal.addEventListener('abort', abort, { once: true });
  });
}

export interface JobHandle { job: AutomationJob; signal: AbortSignal; log(message: string, level?: 'info' | 'success' | 'error'): void; progress(done: number, current?: string): void }

/** Runs automation jobs in the background and keeps the last 50 with their logs. */
export class JobManager {
  private jobs: AutomationJob[] = [];
  private controllers = new Map<string, AbortController>();
  constructor(private notify: () => void) {}
  list(): AutomationJob[] { return structuredClone(this.jobs); }
  activeFor(profileId: string): AutomationJob | undefined { return this.jobs.find(j => j.profileId === profileId && j.status === 'running'); }
  get(id: string): AutomationJob | undefined { return this.jobs.find(j => j.id === id); }
  start(init: Pick<AutomationJob, 'kind' | 'profileId' | 'name' | 'total'> & { scenarioId?: string }, run: (handle: JobHandle) => Promise<void>, after?: (job: AutomationJob) => Promise<void> | void): AutomationJob {
    const job: AutomationJob = { id: randomUUID(), ...init, status: 'running', done: 0, startedAt: new Date().toISOString(), log: [] };
    const controller = new AbortController(); this.controllers.set(job.id, controller);
    this.jobs.unshift(job); if (this.jobs.length > 50) this.jobs.splice(50).forEach(j => this.controllers.get(j.id)?.abort());
    let lastNotify = 0;
    const touch = (force = false) => { const now = Date.now(); if (force || now - lastNotify > 400) { lastNotify = now; this.notify(); } };
    const handle: JobHandle = {
      job, signal: controller.signal,
      log: (message, level = 'info') => { job.log.push({ at: new Date().toISOString(), level, message: message.slice(0, 2000) }); if (job.log.length > 1000) job.log.splice(0, job.log.length - 1000); touch(level !== 'info'); },
      progress: (done, current) => { job.done = done; job.current = current; touch(); },
    };
    void (async () => {
      try { await run(handle); job.status = controller.signal.aborted ? 'stopped' : 'done'; }
      catch (error: any) {
        if (error instanceof StopError || controller.signal.aborted) job.status = 'stopped';
        else { job.status = 'error'; job.error = String(error?.message ?? error).slice(0, 1000); handle.log(job.error, 'error'); }
      }
      job.finishedAt = new Date().toISOString(); job.current = undefined; this.controllers.delete(job.id);
      try { await after?.(job); } catch {}
      this.notify();
    })();
    this.notify(); return job;
  }
  stop(id: string): boolean { const controller = this.controllers.get(id); if (!controller) return false; controller.abort(); return true; }
  stopAll(): void { for (const controller of this.controllers.values()) controller.abort(); }
  clear(): void { this.jobs = this.jobs.filter(j => j.status === 'running'); this.notify(); }
}

export interface RobotOptions { imageless: boolean; minSeconds: number; maxSeconds: number }

/** Scrolls like a reader: a few wheel turns of varying size with pauses between them. */
export async function humanScroll(page: Page, signal: AbortSignal): Promise<void> {
  const viewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => ({ width: 1280, height: 800 }));
  await page.mouse.move(randomInt(80, Math.max(81, viewport.width - 80)), randomInt(80, Math.max(81, viewport.height - 80)), { steps: randomInt(5, 15) }).catch(() => {});
  const turns = randomInt(3, 8);
  for (let i = 0; i < turns; i++) {
    await page.mouse.wheel(0, randomInt(i === turns - 1 ? -600 : 180, 700)).catch(() => {});
    await pause(randomInt(350, 1400), signal);
  }
}

/** Cookie Robot: visits each site in the profile's own browser so the sites set their cookies. */
export async function runCookieRobot(context: BrowserContext, urls: string[], options: RobotOptions, handle: JobHandle): Promise<void> {
  let ok = 0;
  for (let i = 0; i < urls.length; i++) {
    if (handle.signal.aborted) throw new StopError();
    const url = urls[i]; handle.progress(i, url);
    let page: Page | undefined;
    try {
      page = await context.newPage();
      if (options.imageless) await page.route('**/*', route => ['image', 'media', 'font'].includes(route.request().resourceType()) ? route.abort('blockedbyclient') : route.fallback());
      const before = (await context.cookies()).length;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
      await humanScroll(page, handle.signal);
      await pause(randomInt(options.minSeconds * 1000, options.maxSeconds * 1000 + 1), handle.signal);
      const after = (await context.cookies()).length; ok++;
      handle.log(`Visited ${new URL(url).host} · ${after} cookies in the profile${after > before ? ` (+${after - before})` : ''}`, 'success');
    } catch (error: any) {
      if (error instanceof StopError) throw error;
      if (handle.signal.aborted) throw new StopError();
      if (/has been closed/i.test(String(error?.message))) throw new Error('The profile was closed during the run');
      handle.log(`${url}: ${String(error?.message ?? error).split('\n')[0]}`, 'error');
    } finally { await page?.close().catch(() => {}); }
    handle.progress(i + 1);
  }
  handle.log(`Finished: ${ok} of ${urls.length} sites visited`, ok ? 'success' : 'error');
  if (!ok) throw new Error('No site could be opened. Check the profile’s proxy and the URLs.');
}
