import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import type { SynchronizerState } from '../shared/types';

const WORLD = 'orbis-sync';
const BINDING = '__orbisSyncEmit';

/**
 * Runs in an isolated world of every master page (invisible to the page's own
 * scripts) and reports user input to Orbis through a binding that exists only
 * in that world.
 */
const CAPTURE = `(() => {
  if (globalThis.__orbisSyncInstalled || window !== window.top) return; globalThis.__orbisSyncInstalled = true;
  // Orbis adds the binding to this world right after it is created; queue until it exists.
  const queue = []; let waiting = 0;
  const flush = () => { if (typeof ${BINDING} !== 'function') { if (!waiting) waiting = setTimeout(() => { waiting = 0; flush(); }, 30); return; } while (queue.length) { try { ${BINDING}(queue.shift()); } catch {} } };
  const emit = (event) => { if (queue.length > 500) queue.shift(); queue.push(JSON.stringify(event)); flush(); };
  const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  let lastMove = 0, scrollTimer = 0;
  addEventListener('mousedown', e => emit({ t: 'down', x: e.clientX, y: e.clientY, b: e.button, c: e.detail || 1, m: mods(e) }), true);
  addEventListener('mouseup', e => emit({ t: 'up', x: e.clientX, y: e.clientY, b: e.button, c: e.detail || 1, m: mods(e) }), true);
  addEventListener('mousemove', e => { const now = Date.now(); if (now - lastMove < 40) return; lastMove = now; emit({ t: 'move', x: e.clientX, y: e.clientY, m: mods(e) }); }, true);
  addEventListener('wheel', e => emit({ t: 'wheel', x: e.clientX, y: e.clientY, dx: e.deltaX, dy: e.deltaY, m: mods(e) }), { capture: true, passive: true });
  addEventListener('keydown', e => emit({ t: 'kd', k: e.key, c: e.code, kc: e.keyCode, l: e.location, m: mods(e), r: e.repeat }), true);
  addEventListener('keyup', e => emit({ t: 'ku', k: e.key, c: e.code, kc: e.keyCode, l: e.location, m: mods(e) }), true);
  addEventListener('paste', e => { const text = e.clipboardData && e.clipboardData.getData('text'); if (text) emit({ t: 'paste', text }); }, true);
  addEventListener('scroll', () => { clearTimeout(scrollTimer); scrollTimer = setTimeout(() => emit({ t: 'scroll', x: scrollX, y: scrollY }), 180); }, true);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') emit({ t: 'focus' }); });
})();`;

interface Capture { t: string; x?: number; y?: number; b?: number; c?: number | string; m?: number; dx?: number; dy?: number; k?: string; kc?: number; l?: number; r?: boolean; text?: string }
const BUTTONS = ['left', 'middle', 'right'] as const;

export interface WorkArea { x: number; y: number; width: number; height: number }

/** Mirrors input from one master profile window to follower profile windows. */
export class Synchronizer {
  private state: SynchronizerState = { running: false, masterId: null, followerIds: [], events: 0 };
  private cleanup: Array<() => void> = [];
  private followerSessions = new WeakMap<Page, Promise<CDPSession>>();
  private pressed = 0;
  constructor(private getContext: (id: string) => BrowserContext | undefined, private notify: () => void) {}
  status(): SynchronizerState { return { ...this.state, followerIds: [...this.state.followerIds] }; }

  async start(masterId: string, followerIds: string[]): Promise<SynchronizerState> {
    if (this.state.running) await this.stop();
    const master = this.getContext(masterId); if (!master) throw new Error('Open the master profile first');
    const followers = followerIds.filter(id => id !== masterId);
    if (!followers.length) throw new Error('Choose at least one other profile to follow the master');
    for (const id of followers) if (!this.getContext(id)) throw new Error('Open every follower profile first');
    this.state = { running: true, masterId, followerIds: followers, events: 0, startedAt: new Date().toISOString() };
    const onPage = (page: Page) => { void this.watchMaster(page).catch(() => {}); };
    master.on('page', onPage); this.cleanup.push(() => master.off('page', onPage));
    const onClose = () => { void this.stop('The master profile was closed'); };
    master.on('close', onClose); this.cleanup.push(() => master.off('close', onClose));
    for (const page of master.pages()) await this.watchMaster(page);
    this.notify(); return this.status();
  }

  async stop(error?: string): Promise<void> {
    if (!this.state.running) return;
    for (const fn of this.cleanup.splice(0)) { try { fn(); } catch {} }
    this.state = { ...this.state, running: false, stoppedAt: new Date().toISOString(), ...(error ? { error } : {}) };
    this.notify();
  }

  /** Places the master and follower windows side by side at the same size. */
  async arrange(ids: string[], area: WorkArea): Promise<void> {
    const pages = ids.map(id => this.getContext(id)?.pages()[0]).filter((p): p is Page => !!p);
    if (!pages.length) return;
    const columns = Math.ceil(Math.sqrt(pages.length)), rows = Math.ceil(pages.length / columns);
    const width = Math.floor(area.width / columns), height = Math.floor(area.height / rows);
    await Promise.all(pages.map(async (page, index) => {
      const session = await page.context().newCDPSession(page);
      try {
        const { windowId } = await session.send('Browser.getWindowForTarget');
        await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
        await session.send('Browser.setWindowBounds', { windowId, bounds: { left: area.x + (index % columns) * width, top: area.y + Math.floor(index / columns) * height, width, height } });
      } finally { await session.detach().catch(() => {}); }
    }));
  }

  private async watchMaster(page: Page): Promise<void> {
    if (!this.state.running) return;
    const session = await page.context().newCDPSession(page);
    const onBinding = (event: { name: string; payload: string }) => { if (event.name === BINDING) void this.replay(page, JSON.parse(event.payload)).catch(() => {}); };
    session.on('Runtime.bindingCalled', onBinding);
    await session.send('Page.enable');
    // The binding is added to each capture world by its execution context, so it never exists in the page's own world.
    const { frameTree } = await session.send('Page.getFrameTree'); const mainFrameId = frameTree.frame.id;
    const bind = (contextId: number) => session.send('Runtime.addBinding', { name: BINDING, executionContextId: contextId } as any).catch(() => {});
    const onContext = (event: { context: { id: number; name: string; auxData?: any } }) => { if (event.context.name === WORLD && event.context.auxData?.frameId === mainFrameId) void bind(event.context.id); };
    session.on('Runtime.executionContextCreated', onContext);
    await session.send('Runtime.enable');
    const { identifier } = await session.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE, worldName: WORLD });
    // The current document gets the capture script in a fresh isolated world.
    try {
      const { executionContextId } = await session.send('Page.createIsolatedWorld', { frameId: mainFrameId, worldName: WORLD });
      await bind(executionContextId);
      await session.send('Runtime.evaluate', { expression: CAPTURE, contextId: executionContextId });
    } catch {}
    // Keep followers on the master's address when a navigation did not come from replayed input (typed URL, back, forward).
    const onNavigate = (frame: import('playwright-core').Frame) => { if (frame === page.mainFrame()) setTimeout(() => void this.followNavigation(page).catch(() => {}), 1500); };
    page.on('framenavigated', onNavigate);
    const onClosePage = () => void this.forEachFollowerPage(page, async follower => { if (follower.context().pages().length > 1) await follower.close().catch(() => {}); }).catch(() => {});
    page.on('close', onClosePage);
    // A new master tab (Ctrl+T) gets a matching follower tab when the follower did not open one itself.
    const index = page.context().pages().indexOf(page);
    if (index > 0) setTimeout(() => void this.matchTabs(page).catch(() => {}), 1200);
    this.cleanup.push(() => {
      page.off('framenavigated', onNavigate); page.off('close', onClosePage); session.off('Runtime.bindingCalled', onBinding); session.off('Runtime.executionContextCreated', onContext);
      void session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
      void session.detach().catch(() => {});
    });
  }

  private followerPage(masterPage: Page, followerId: string): Page | undefined {
    const index = masterPage.context().pages().indexOf(masterPage);
    const pages = this.getContext(followerId)?.pages() ?? [];
    return pages[index] ?? pages[pages.length - 1];
  }
  private async forEachFollowerPage(masterPage: Page, fn: (page: Page, id: string) => Promise<void>): Promise<void> {
    const gone: string[] = [];
    await Promise.all(this.state.followerIds.map(async id => {
      if (!this.getContext(id)) { gone.push(id); return; }
      const page = this.followerPage(masterPage, id); if (page && !page.isClosed()) await fn(page, id).catch(() => {});
    }));
    if (gone.length) { this.state.followerIds = this.state.followerIds.filter(id => !gone.includes(id)); if (!this.state.followerIds.length) await this.stop('Every follower profile was closed'); else this.notify(); }
  }
  private session(page: Page): Promise<CDPSession> {
    let session = this.followerSessions.get(page);
    if (!session) { session = page.context().newCDPSession(page); this.followerSessions.set(page, session); page.once('close', () => this.followerSessions.delete(page)); }
    return session;
  }

  private async replay(master: Page, e: Capture): Promise<void> {
    if (!this.state.running) return;
    this.state.events++;
    if (e.t === 'focus') return this.forEachFollowerPage(master, page => page.bringToFront());
    if (e.t === 'scroll') return this.forEachFollowerPage(master, page => page.evaluate(([x, y]) => scrollTo(x, y), [e.x ?? 0, e.y ?? 0]).then(() => {}));
    if (e.t === 'paste') return this.forEachFollowerPage(master, async page => { await (await this.session(page)).send('Input.insertText', { text: e.text ?? '' }); });
    await this.forEachFollowerPage(master, async page => {
      const session = await this.session(page);
      const modifiers = e.m ?? 0;
      if (e.t === 'down' || e.t === 'up' || e.t === 'move') {
        const button = e.t === 'move' ? (this.pressed ? 'left' : 'none') : BUTTONS[e.b ?? 0] ?? 'left';
        if (e.t === 'down') this.pressed = 1; if (e.t === 'up') this.pressed = 0;
        await session.send('Input.dispatchMouseEvent', { type: e.t === 'down' ? 'mousePressed' : e.t === 'up' ? 'mouseReleased' : 'mouseMoved', x: e.x ?? 0, y: e.y ?? 0, button, buttons: this.pressed, clickCount: Number(e.c) || 1, modifiers });
      } else if (e.t === 'wheel') {
        await session.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: e.x ?? 0, y: e.y ?? 0, deltaX: e.dx ?? 0, deltaY: e.dy ?? 0, modifiers });
      } else if (e.t === 'kd' || e.t === 'ku') {
        const key = e.k ?? '';
        const text = e.t === 'ku' || modifiers & (2 | 4) ? '' : key.length === 1 ? key : key === 'Enter' ? '\r' : '';
        await session.send('Input.dispatchKeyEvent', {
          type: e.t === 'ku' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown', key, code: String(e.c ?? ''), windowsVirtualKeyCode: e.kc ?? 0, nativeVirtualKeyCode: e.kc ?? 0,
          location: e.l ?? 0, modifiers, autoRepeat: e.r === true, ...(text ? { text, unmodifiedText: text } : {}),
        });
      }
    });
    if (this.state.events % 25 === 0) this.notify();
  }

  private async followNavigation(master: Page): Promise<void> {
    if (!this.state.running || master.isClosed()) return;
    const target = new URL(master.url()); if (!['http:', 'https:'].includes(target.protocol)) return;
    await this.forEachFollowerPage(master, async page => {
      let current: URL | null = null; try { current = new URL(page.url()); } catch {}
      if (current && current.origin === target.origin && current.pathname === target.pathname) return;
      await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    });
  }
  private async matchTabs(master: Page): Promise<void> {
    if (!this.state.running || master.isClosed()) return;
    const count = master.context().pages().length;
    for (const id of this.state.followerIds) {
      const context = this.getContext(id); if (!context) continue;
      if (context.pages().length < count) { const page = await context.newPage(); if (/^https?:/.test(master.url())) await page.goto(master.url(), { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}); }
    }
  }
}
