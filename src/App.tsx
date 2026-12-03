import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Activity, Bot, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, BookOpen,
  Check, CheckCircle2, ChevronDown, ChevronRight, Cloud, CloudDownload, CloudUpload,
  Code2, Copy, Download, Ellipsis, ExternalLink, Eye, EyeOff, FileJson, Folder,
  FolderOpen, Globe2, HardDrive, HelpCircle, Layers3, Link2, Loader2, LockKeyhole,
  Minus, Monitor, Plus, Puzzle, RefreshCw, Search, Settings2, ShieldCheck,
  SlidersHorizontal, Sparkles, Square, Terminal, Trash2, Upload, X, Play,
  AlertCircle, Circle, CheckSquare, RotateCcw, Zap, Network, CircleHelp,
} from 'lucide-react';
import type { Activity as ActivityRecord, ExtensionRecord, FolderRecord, Platform, Profile, ProxyRecord, RemoteProfile, RuntimeInfo, Snapshot, SyncConfig } from '../shared/types';
import { BehaviorSettings, DeleteFolderModal, FolderModal, HistoryModal, LinkManager, MoveToFolderModal, PasswordModal, StatusManager } from './components/Library';
import { parseProxyInput, PROXY_PROTOCOLS, type ProxyProtocol } from '../shared/proxy-input';
import ProfileWorkspace from './components/ProfileWorkspace';
import ProfileModal from './components/ProfileEditor';
import CommandPalette from './components/CommandPalette';
import ProxyVerification, { ProxySummary, SpamBadge } from './components/ProxyVerification';
import ExtensionModal from './components/ExtensionModal';
import {CopyProfiles,BulkProfiles} from './components/ProfileActions';
import AutomationView, { CookieRobotModal, type AutomationTab } from './components/Automation';
import { RunScenarioModal, ScenarioEditorModal, ScenariosPanel } from './components/ScenarioEditor';
import type { Scenario } from '../shared/scenario';

export type Page = 'profiles' | 'proxies' | 'extensions' | 'automation' | 'sync' | 'api' | 'settings' | 'trash' | 'activity';
export type ModalKind = { type: 'profile'; profile?: Profile;templateId?:string;initialTab?:string } | {type:'profile-copy';profile:Profile} | {type:'profile-bulk';ids:string[]} | { type: 'proxy'; proxy?: ProxyRecord; quick?: string } | { type: 'proxy-import'; text?: string } | {type:'extension';extension?:ExtensionRecord;assignmentOnly?:boolean} | { type: 'sync' } | { type: 'confirm'; title: string; text: string; action: () => Promise<void>; actionLabel?: string }
  | { type: 'folder'; folder?: FolderRecord } | { type: 'folder-delete'; folder: FolderRecord } | { type: 'move-folder'; ids: string[] }
  | { type: 'password'; profile: Profile; mode: 'set' | 'remove' | 'unlock'; then?: () => void } | { type: 'history'; profile: Profile } | { type: 'robot'; ids: string[] } | { type: 'scenario-edit'; scenario?: Scenario } | { type: 'scenario-run'; scenario?: Scenario; ids: string[] } | null;
export type Action = (command: string, payload?: any, message?: string) => Promise<{ ok: boolean; value?: any }>;
const EMPTY: Snapshot = {
  profiles: [], proxies: [], extensions: [], runtime: [], activity: [],
  settings: { browserPath: '', apiEnabled: true, apiPort: 38473, launchOnStartup: false, theme: 'dark', sync: { provider: 'none', folder: '', url: '', hasToken: false, hasPassphrase: false, autoSync: false, lastSyncAt: null } },
  app: { version: '0.4.0', dataDir: '', browserPath: '', browserAvailable: false, apiPort: 38473, apiRunning: false, platform: 'win32' },
};
const NAV: { id: Page; name: string; icon: typeof Layers3 }[] = [
  { id: 'profiles', name: 'Browser profiles', icon: Layers3 }, { id: 'proxies', name: 'Proxies', icon: Network },
  { id: 'extensions', name: 'Extensions', icon: Puzzle }, { id: 'automation', name: 'Automation', icon: Bot }, { id: 'sync', name: 'Cloud sync', icon: Cloud },
  { id: 'api', name: 'Developer API', icon: Code2 },
];
const COLORS = ['#ed6868', '#9d8adc', '#c99b65', '#659cd1', '#c47d9b', '#65aaa7', '#98a674'];
const relativeTime = (value?: string | null) => {
  if (!value) return 'Never opened';
  const sec = Math.max(0, (Date.now() - new Date(value).getTime()) / 1000);
  if (sec < 60) return 'Just now'; if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`; if (sec < 604800) return `${Math.floor(sec / 86400)}d ago`;
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const initials = (value: string) => value.split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase();
const profileSynced = (profile: Profile, runtime?: RuntimeInfo) => !!profile.syncedAt && profile.syncedAt >= profile.updatedAt && runtime?.status !== 'running' && !runtime?.error;

function OrbitLogo({ small = false }: { small?: boolean }) {
  return <svg className={small ? 'orbit-logo small' : 'orbit-logo'} viewBox="0 0 128 128" fill="none" aria-hidden="true"><g stroke="currentColor" strokeWidth="7"><ellipse cx="64" cy="64" rx="39" ry="23" transform="rotate(-38 64 64)"/><ellipse cx="64" cy="64" rx="39" ry="23" transform="rotate(38 64 64)"/></g><circle cx="64" cy="64" r="8" fill="currentColor"/><circle cx="98" cy="41" r="7" fill="currentColor"/></svg>;
}
/** Copies text through the desktop app (web clipboard permission is denied in the workspace window). */
export async function copyText(text: string): Promise<void> {
  if (window.orbis?.copyText) return window.orbis.copyText(text);
  await navigator.clipboard.writeText(text);
}
export function Spinner() { return <Loader2 size={15} className="spin" aria-hidden="true"/>; }
function Pill({ children, tone = '' }: { children: ReactNode; tone?: string }) { return <span className={`pill ${tone}`}>{children}</span>; }
function EmptyState({ icon: Icon, title, children, action }: { icon: typeof Layers3; title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="empty-state"><div className="empty-orbit"><span/><span/><div><Icon size={25} strokeWidth={1.5}/></div><i/></div><h3>{title}</h3><p>{children}</p>{action}</div>;
}
export function Field({ label, children, hint, required }: { label: string; children: ReactNode; hint?: ReactNode; required?: boolean }) {
  return <label className="field"><span className="field-label">{label}{required && <i> *</i>}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Toggle({ checked, onChange, label, description, disabled = false }: { checked: boolean; onChange(v: boolean): void; label: string; description?: string; disabled?: boolean }) {
  return <div className="toggle-row"><div><span>{label}</span>{description && <p>{description}</p>}</div><button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={`toggle ${checked ? 'on' : ''}`}><span/></button></div>;
}
export function Modal({ title, subtitle, children, close, wide = false }: { title: string; subtitle?: string; children: ReactNode; close(): void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement;
    const target = ref.current?.querySelector<HTMLElement>('input, select, textarea') ?? ref.current?.querySelector<HTMLElement>('button'); target?.focus();
    const handle = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Tab') {
        const nodes = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? [])].filter(n => n.offsetParent !== null);
        if (!nodes.length) return;
        if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1)?.focus(); }
        if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0].focus(); }
      }
    };
    document.addEventListener('keydown', handle); return () => { document.removeEventListener('keydown', handle); before?.focus(); };
  }, [close]);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}><div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={`modal ${wide ? 'wide' : ''}`}><div className="modal-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="icon-button" aria-label="Close dialog" onClick={close}><X size={19}/></button></div>{children}</div></div>;
}

export default function App() {
  const [data, setData] = useState<Snapshot>(EMPTY);
  const [page, setPage] = useState<Page>('profiles');
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<ModalKind>(null);
  const [loading, setLoading] = useState(!!window.orbis);
  const [loadError, setLoadError] = useState('');
  const [pending, setPending] = useState(new Set<string>());
  const [toasts, setToasts] = useState<{ id: number; message: string; error: boolean }[]>([]);
  const [groupFilter, setGroupFilter] = useState('');
  const [commandOpen, setCommandOpen] = useState(false);
  const [automationTab, setAutomationTab] = useState<AutomationTab>('scenarios');
  const searchRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const desktop = !!window.orbis;
  const toast = useCallback((message: string, error = false) => {
    const id = Date.now() + Math.random(); setToasts(a => [...a.slice(-3), { id, message, error }]);
    setTimeout(() => setToasts(a => a.filter(t => t.id !== id)), error ? 9000 : 4500);
  }, []);
  const refresh = useCallback(async () => {
    if (!window.orbis) return;
    try { const result = await window.orbis.invoke('bootstrap'); setData(result); setLoadError(''); }
    catch (e) { setLoadError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); return window.orbis?.onChange(() => { void refresh(); }); }, [refresh]);
  useEffect(() => { const cb = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!modal) setCommandOpen(value => !value); } }; window.addEventListener('keydown', cb); return () => window.removeEventListener('keydown', cb); }, [modal]);
  useEffect(() => { document.documentElement.dataset.theme = data.settings.theme; }, [data.settings.theme]);
  useEffect(() => { document.documentElement.style.setProperty('--text-scale', String((data.settings.textScale ?? 100) / 100)); document.documentElement.dataset.density = data.settings.listDensity ?? 'comfortable'; }, [data.settings.textScale, data.settings.listDensity]);
  const act: Action = async (command, payload, successMessage) => {
    if (!window.orbis) { toast('Open Orbis on your desktop to use this feature.', true); return { ok: false }; }
    const key = `${command}:${payload?.id ?? ''}`;
    if (pending.has(key)) return { ok: false };
    setPending(a => new Set(a).add(key));
    try {
      const value = await window.orbis.invoke(command, payload); await refresh();
      if (successMessage && value !== null && !(typeof value?.imported === 'number' && value.imported === 0)) toast(successMessage); return { ok: true, value };
    } catch (e) { toast((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': Error: /, ''), true); return { ok: false }; }
    finally { setPending(a => { const next = new Set(a); next.delete(key); return next; }); }
  };
  const close = useCallback(() => setModal(null), []);
  const active = data.profiles.filter(p => !p.deletedAt);
  const running = data.runtime.filter(r => r.status === 'running').length;
  const navigate = (id: Page) => { setPage(id); setQuery(''); setGroupFilter(''); mainRef.current?.scrollTo({ top: 0 }); };
  const title = page === 'trash' ? 'Trash' : page === 'activity' ? 'Activity log' : page === 'settings' ? 'Settings' : NAV.find(n => n.id === page)?.name ?? '';
  const subtitles: Record<Page, string> = {
    profiles: 'Independent browser sessions. Everything within reach.', proxies: 'Paste, verify, and assign a connection to each profile.', extensions: 'One library. The right tools in every profile.', automation: 'Scenarios, the synchronizer and Cookie Robot — let profiles do the repetitive work.',
    sync: 'Your sessions, securely available across devices.', api: 'Connect your scripts and tools to Orbis.', settings: 'Browser, appearance, and workspace preferences.',
    trash: 'Archived profiles stay here until you restore them.', activity: 'A clear view of what happens in your workspace.',
  };

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand" aria-label="Orbis"><OrbitLogo/></div>
      <nav aria-label="Main navigation">{NAV.map(({ id, name, icon: Icon }) => <button aria-label={name} title={name} aria-current={page === id ? 'page' : undefined} className={`nav-item ${page === id ? 'selected' : ''}`} key={id} onClick={() => navigate(id)}><Icon size={21}/><span>{({profiles:'Profiles',proxies:'Proxies',extensions:'Extensions',automation:'Automate',sync:'Sync',api:'API'} as Record<string,string>)[id]}</span>{id === 'profiles' && active.length > 0 && <em>{active.length}</em>}{id === 'sync' && data.settings.sync.provider !== 'none' && <i className="nav-dot"/>}{id === 'automation' && (data.jobs ?? []).some(j => j.status === 'running') && <i className="nav-dot"/>}</button>)}</nav>
      <div className="sidebar-spacer"/>
      <div className="sidebar-bottom-links"><button aria-label="Activity log" title="Activity log" className={`nav-item ${page === 'activity' ? 'selected' : ''}`} onClick={() => navigate('activity')}><Activity size={20}/><span>Activity</span></button><button aria-label="Trash" title="Trash" className={`nav-item ${page === 'trash' ? 'selected' : ''}`} onClick={() => navigate('trash')}><Trash2 size={20}/><span>Trash</span>{data.profiles.some(p => p.deletedAt) && <em>{data.profiles.filter(p => p.deletedAt).length}</em>}</button><button aria-label="Settings" title="Settings" className={`nav-item ${page === 'settings' ? 'selected' : ''}`} onClick={() => navigate('settings')}><Settings2 size={20}/><span>Settings</span></button></div>
      <div className="sidebar-footer" title={`Orbis v${data.app.version}`}><span className="user-avatar">O</span></div>
    </aside>
    <div className="main-shell">
      <div className="titlebar"><div className="breadcrumb"><strong className="titlebar-brand">orbis</strong><span className="titlebar-slash">/</span><span>Personal workspace</span><ChevronRight size={12}/><span className="titlebar-page">{title}</span></div><div className="titlebar-right"><button className="command-trigger" aria-label="Open command search" onClick={() => setCommandOpen(true)}><Search size={14}/><span>Search anything</span><kbd>Ctrl K</kbd></button>{desktop && <div className="window-controls"><button aria-label="Minimize window" onClick={() => window.orbis?.window('minimize')}><Minus size={14}/></button><button aria-label="Maximize window" onClick={() => window.orbis?.window('maximize')}><Square size={11}/></button><button className="close-window" aria-label="Close window" onClick={() => window.orbis?.window('close')}><X size={15}/></button></div>}</div></div>
      <main className="main-content" ref={mainRef}>
        {!desktop && <div className="connection-banner"><Monitor size={16}/><span><strong>Desktop connection required.</strong> This is a preview. Open the Orbis desktop app to create and launch profiles.</span></div>}
        {loadError && <div className="connection-banner error"><AlertCircle size={16}/><span>{loadError}</span><button onClick={() => void refresh()}>Retry</button></div>}
        <div className="page-heading"><div><h1>{title}{page === 'profiles' && <span className="heading-count">{active.length}</span>}</h1><p>{subtitles[page]}</p></div><div className="heading-actions">
          {page === 'profiles' && <><button className="button secondary" onClick={() => setModal({type:'profile',initialTab:'smart'})}><Upload size={15}/>Import</button><QuickProfile data={data} act={act}/><button className="button primary" data-testid="new-profile" onClick={() => setModal({ type: 'profile' })}><Plus size={17}/>New profile</button></>}
          {page === 'trash' && data.profiles.some(p => p.deletedAt) && <button className="button danger" onClick={() => setModal({ type: 'confirm', title: 'Empty Trash?', text: `Permanently delete ${data.profiles.filter(p => p.deletedAt).length} profiles and their browser data from this device. This cannot be undone.`, actionLabel: 'Delete permanently', action: async () => { if ((await act('trash.empty', undefined, 'Trash emptied')).ok) setModal(null); } })}><Trash2 size={15}/>Empty Trash</button>}
          {page === 'proxies' && <><button className="button secondary" onClick={() => setModal({ type: 'proxy-import' })}><Upload size={15}/>Bulk import</button><button className="button primary" onClick={() => setModal({ type: 'proxy' })}><Plus size={17}/>Add proxy</button></>}
          {page === 'extensions' && <button className="button primary" onClick={() => setModal({type:'extension'})}><Plus size={17}/>Add extension</button>}
          {page === 'sync' && <><button className="button secondary" onClick={() => setModal({ type: 'sync' })}><Settings2 size={15}/>Configure sync</button><button className="button primary" disabled={data.settings.sync.provider === 'none' || pending.has('sync.all:')} onClick={() => void act('sync.all', undefined, 'Workspace synchronized')}>{pending.has('sync.all:') ? <Spinner/> : <RefreshCw size={16}/>}Sync now</button></>}
        </div></div>
        {loading ? <div className="loading"><Spinner/><span>Opening your workspace…</span></div> : <>
          {page === 'profiles' && <ProfileWorkspace data={data} query={query} setQuery={setQuery} searchRef={searchRef} act={act} pending={pending} setModal={setModal} groupFilter={groupFilter} setGroupFilter={setGroupFilter} onProxies={() => navigate('proxies')}/>}
          {page === 'trash' && <ProfileWorkspace data={data} query={query} setQuery={setQuery} searchRef={searchRef} act={act} pending={pending} setModal={setModal} groupFilter={groupFilter} setGroupFilter={setGroupFilter} trash onProxies={() => navigate('proxies')}/>}
          {page === 'proxies' && <ProxiesView data={data} query={query} setQuery={setQuery} act={act} pending={pending} setModal={setModal}/>}
          {page === 'extensions' && <ExtensionsView data={data} act={act} setModal={setModal}/>}
          {page === 'automation' && <AutomationView data={data} act={act} setModal={setModal} tab={automationTab} setTab={setAutomationTab} scenarios={<ScenariosPanel data={data} act={act} setModal={setModal}/>}/>}
          {page === 'sync' && <SyncView data={data} act={act} pending={pending} configure={() => setModal({ type: 'sync' })} setModal={setModal}/>}
          {page === 'api' && <ApiView data={data} act={act} toast={toast}/>}
          {page === 'settings' && <SettingsView data={data} act={act}/>}
          {page === 'activity' && <ActivityView activity={data.activity}/>}
        </>}
      </main>
      <footer className="statusbar"><div><span className={`status-dot ${desktop && !loadError ? 'green' : ''}`}/>{desktop ? loadError ? 'Connection issue' : 'Workspace ready' : 'Preview mode'}<span className="status-divider"/><span>{running} running</span></div><div><span><HardDrive size={12}/>Local storage</span><span className="status-divider"/><span><ShieldCheck size={12}/>Independent sessions</span><span className="status-divider"/><span>v{data.app.version}</span></div></footer>
    </div>
    <div className="toast-stack" aria-live="polite">{toasts.map(t => <div key={t.id} className={`toast ${t.error ? 'error' : ''}`}>{t.error ? <AlertCircle size={18}/> : <CheckCircle2 size={18}/>}<span>{t.message}</span><button aria-label="Dismiss notification" onClick={() => setToasts(a => a.filter(x => x.id !== t.id))}><X size={14}/></button></div>)}</div>
    {commandOpen && <CommandPalette data={data} navigate={navigate} setModal={setModal} act={act} close={() => setCommandOpen(false)}/>}
    {modal?.type === 'profile' && <ProfileModal key={`${modal.profile?.id??'new'}-${modal.templateId??''}`} data={data} profile={modal.profile} preset={data.templates?.find(t=>t.id===modal.templateId)?.profile} templateId={modal.templateId} chooseTemplate={id=>setModal({type:'profile',templateId:id})} initialTab={modal.initialTab} act={act} close={close}/>}
    {modal?.type === 'profile-copy' && <CopyProfiles profile={modal.profile} act={act} close={close}/>}
    {modal?.type === 'profile-bulk' && <BulkProfiles ids={modal.ids} data={data} act={act} close={close}/>}
    {modal?.type === 'proxy' && <ProxyModal proxy={modal.proxy} initialQuick={modal.quick} act={act} close={close} bulk={text => setModal({type:'proxy-import',text})}/>}
    {modal?.type === 'proxy-import' && <ProxyImportModal initialText={modal.text} act={act} close={close} single={quick => setModal({type:'proxy',quick})}/>}
    {modal?.type === 'extension' && <ExtensionModal extension={modal.extension} assignmentOnly={modal.assignmentOnly} act={act} close={close}/>}
    {modal?.type === 'sync' && <SyncModal config={data.settings.sync} act={act} close={close}/>}
    {modal?.type === 'confirm' && <ConfirmModal title={modal.title} text={modal.text} action={modal.action} actionLabel={modal.actionLabel} close={close}/>}
    {modal?.type === 'folder' && <FolderModal folder={modal.folder} act={act} close={close}/>}
    {modal?.type === 'folder-delete' && <DeleteFolderModal folder={modal.folder} count={data.profiles.filter(p => !p.deletedAt && p.group === modal.folder.name).length} act={act} close={close}/>}
    {modal?.type === 'move-folder' && <MoveToFolderModal ids={modal.ids} data={data} act={act} close={close}/>}
    {modal?.type === 'password' && <PasswordModal profile={modal.profile} mode={modal.mode} then={modal.then} act={act} close={close}/>}
    {modal?.type === 'history' && <HistoryModal profile={modal.profile} act={act} close={close}/>}
    {modal?.type === 'robot' && <CookieRobotModal data={data} ids={modal.ids} act={act} close={close}/>}
    {modal?.type === 'scenario-edit' && <ScenarioEditorModal scenario={modal.scenario} act={act} close={close}/>}
    {modal?.type === 'scenario-run' && <RunScenarioModal data={data} scenario={modal.scenario} ids={modal.ids} act={act} close={close}/>}
  </div>;
}

/** One-click profile with a random native fingerprint; remembers the last operating system. */
function QuickProfile({ data, act }: { data: Snapshot; act: Action }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  const os = data.settings.quickProfileOs ?? 'windows';
  const labels: Record<string, string> = { windows: 'Windows 10', windows11: 'Windows 11', macos: 'macOS', linux: 'Linux' };
  useEffect(() => { if (!open) return; const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('pointerdown', away); return () => document.removeEventListener('pointerdown', away); }, [open]);
  const create = (choice: string) => { setOpen(false); void act('profile.quick', { os: choice === 'windows11' ? 'windows' : choice, windows11: choice === 'windows11' }, 'Quick profile created'); };
  return <div className="split-button" ref={ref}><button className="button secondary" onClick={() => create(os)} title={`Create a profile with a random ${labels[os]} fingerprint`}><Zap size={15}/>Quick profile</button><button className="button secondary split-toggle" aria-label="Choose quick profile operating system" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronDown size={14}/></button>
    {open && <div className="dropdown-menu split-menu" role="menu">{Object.entries(labels).map(([id, label]) => <button key={id} role="menuitem" onClick={() => create(id)}>{label}{id === os && <Check size={13} className="menu-check"/>}</button>)}</div>}
  </div>;
}

function SearchInput({ query, setQuery, inputRef, placeholder = 'Search profiles, tags, or notes…' }: { query: string; setQuery(v: string): void; inputRef?: React.RefObject<HTMLInputElement | null>; placeholder?: string }) {
  return <div className="search-box"><Search size={16}/><input ref={inputRef} aria-label={placeholder} placeholder={placeholder} value={query} onChange={e => setQuery(e.target.value)}/>{query && <button aria-label="Clear search" onClick={() => setQuery('')}><X size={13}/></button>}</div>;
}


function ProxiesView({ data, query, setQuery, act, pending, setModal }: { data: Snapshot; query: string; setQuery(v: string): void; act: Action; pending: Set<string>; setModal(v: ModalKind): void }) {
  const rows = data.proxies.filter(p => `${p.name} ${p.host} ${p.username}`.toLowerCase().includes(query.toLowerCase()));
  return <><div className="info-strip"><div className="info-strip-icon"><Network size={22}/></div><div><strong>A connection for every profile.</strong><p>Save a proxy once, assign it wherever you need it. Credentials are kept in your device’s secure storage.</p></div><Pill tone="neutral">HTTP · HTTPS · SOCKS4 · SOCKS5 · SSH</Pill></div><section className="panel"><div className="list-panel-header"><SearchInput query={query} setQuery={setQuery} placeholder="Search proxy names or hosts…"/><button className="button secondary small" disabled={!data.proxies.length || data.proxies.some(p => ['queued', 'checking'].includes(p.lastCheck.status))} onClick={async () => { for (const p of data.proxies) await act('proxy.check', { id: p.id }); }}><RefreshCw size={14}/>Check all proxies</button></div><div className="table-scroll"><table className="data-table"><thead><tr><th>PROXY NAME</th><th>CONNECTION</th><th>STATUS</th><th>PROFILES</th><th className="actions-th">ACTIONS</th></tr></thead><tbody>{rows.map(p => <tr key={p.id}><td><div className="profile-identity"><span className="proxy-avatar"><Network size={19}/></span><div><button className="profile-name" onClick={() => setModal({ type: 'proxy', proxy: p })}>{p.name || p.host}</button><div className="profile-meta">{p.username ? <><LockKeyhole size={10}/>Authenticated</> : 'No authentication'}</div></div></div></td><td><span className="mono">{p.host}:{p.port}</span><div className="proxy-protocol">{p.protocol.toUpperCase()}</div></td><td>{p.lastCheck.status === 'healthy' ? <><Pill tone="green"><CheckCircle2 size={12}/>Connected · {p.lastCheck.latency}ms</Pill>{p.lastCheck.ip && <ProxySummary check={p.lastCheck}/>}<SpamBadge check={p.lastCheck}/></> : p.lastCheck.status === 'error' ? <span title={p.lastCheck.error}><Pill tone="red"><AlertCircle size={12}/>Connection failed</Pill></span> : <Pill>{p.lastCheck.status === 'queued' ? 'Queued' : p.lastCheck.status === 'checking' ? 'Checking…' : 'Not checked'}</Pill>}</td><td><span className="count-tag">{data.profiles.filter(x => x.proxyId === p.id && !x.deletedAt).length}</span></td><td><div className="table-row-buttons"><button className="button secondary small" disabled={pending.has(`proxy.check:${p.id}`) || ['queued', 'checking'].includes(p.lastCheck.status)} aria-label={`Check ${p.name || p.host}`} onClick={() => void act('proxy.check', { id: p.id })}>{pending.has(`proxy.check:${p.id}`) ? <Spinner/> : <Zap size={13}/>}Check</button>{p.hasRotationUrl&&<button className="button secondary small" aria-label={`Rotate IP ${p.name||p.host}`} disabled={pending.has(`proxy.rotate:${p.id}`)||data.runtime.some(r=>r.status==='running'&&data.profiles.some(profile=>profile.id===r.id&&profile.proxyId===p.id))} onClick={()=>void act('proxy.rotate',{id:p.id},'IP rotation requested and connection rechecked')}><RotateCcw size={13}/>New IP</button>}<button className="icon-button" aria-label={`Edit ${p.name || p.host}`} onClick={() => setModal({ type: 'proxy', proxy: p })}><Settings2 size={15}/></button><button className="icon-button danger-hover" aria-label={`Remove ${p.name || p.host}`} onClick={() => setModal({ type: 'confirm', title: 'Remove this proxy?', text: 'Unassign this proxy from all profiles, including profiles in Trash, before removing it.', actionLabel: 'Remove proxy', action: async () => { if ((await act('proxy.remove', { id: p.id }, 'Proxy removed')).ok) setModal(null); } })}><Trash2 size={15}/></button></div></td></tr>)}</tbody></table></div>{!rows.length && <EmptyState icon={Network} title={query ? 'No matching proxies' : 'Bring your own connection'}>{query ? 'Try searching for another host or proxy name.' : 'Add a proxy to your library, check its connection, then assign it to a profile.'}{!query && <button className="button primary" onClick={() => setModal({ type: 'proxy' })}><Plus size={16}/>Add your first proxy</button>}</EmptyState>}<div className="table-footer"><span>{data.proxies.length} saved proxies</span><span><LockKeyhole size={12}/>Credentials stay in secure storage</span></div></section><div className="tip-line"><CircleHelp size={15}/><span>Have a list? Bulk import accepts <code>host:port</code>, <code>host:port:user:password</code>, and proxy URLs.</span></div></>;
}

function ProxyModal({ proxy, initialQuick = '', act, close, bulk }: { proxy?: ProxyRecord; initialQuick?: string; act: Action; close(): void; bulk(text: string): void }) {
  const [initial] = useState(() => { try { return initialQuick ? parseProxyInput(initialQuick) : null; } catch { return null; } });
  const [name, setName] = useState(proxy?.name ?? '');
  const [protocol, setProtocol] = useState<ProxyProtocol>(initial?.protocol ?? proxy?.protocol ?? 'http');
  const [host, setHost] = useState(initial?.host ?? proxy?.host ?? '');
  const [port, setPort] = useState(String(initial?.port ?? proxy?.port ?? ''));
  const [username, setUsername] = useState(initial?.username ?? proxy?.username ?? '');
  const [password, setPassword] = useState(initial?.password ?? '');
  const [quick, setQuick] = useState(initialQuick);
  const [quickError, setQuickError] = useState('');
  const [parsed, setParsed] = useState(!!initial);
  const [showPass, setShowPass] = useState(false);
  const [showQuick, setShowQuick] = useState(false);
  const [rotationUrl,setRotationUrl]=useState('');
  const [privateKey,setPrivateKey]=useState('');
  const [keyDirty,setKeyDirty]=useState(false);
  const [rotationDirty,setRotationDirty]=useState(false);
  const [verify, setVerify] = useState(true);
  const [saving, setSaving] = useState(false);
  const fillQuick = (value: string) => {
    if (value.split(/\r?\n/).filter(line => line.trim()).length > 1) { bulk(value); return; }
    setQuick(value); setQuickError(''); setParsed(false);
    if (!value.trim()) return;
    try {
      const input = parseProxyInput(value, protocol);
      setProtocol(input.protocol); setHost(input.host); setPort(String(input.port)); setUsername(input.username); setPassword(input.password); setParsed(true);
    } catch (error) { setQuickError(error instanceof Error ? error.message : 'Paste a complete proxy address.'); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (quickError) return; setSaving(true);
    const result = await act('proxy.save', { ...(proxy ? { id: proxy.id } : {}), name: name.trim(), protocol, host: host.trim(), port: Number(port), username, ...(password || !proxy || parsed ? { password } : {}), ...(rotationDirty?{rotationUrl}:{}), ...(protocol === 'ssh' && keyDirty ? { privateKey } : {}), verify }, verify ? 'Proxy saved. Connection verification started.' : 'Proxy saved');
    setSaving(false); if (result.ok) close();
  };
  return <Modal title={proxy ? 'Edit proxy' : 'Add a proxy'} subtitle="Paste a proxy. Orbis fills the details and checks the connection." close={close}>
    {!proxy && <div className="modal-tabs" role="tablist" aria-label="Proxy input mode"><button type="button" role="tab" aria-selected="true" className="active">Add proxy</button><button type="button" role="tab" aria-selected="false" onClick={() => bulk(quick)}>Bulk import</button></div>}
    <form onSubmit={submit}><div className="modal-body">
      <Field label="Quick input" hint="Paste host:port:username:password or a proxy URL. Multiple lines open Bulk import.">
        <div className="password-field quick-proxy-field"><input aria-label="Quick proxy input" type={showQuick ? 'text' : 'password'} value={quick} onChange={event => fillQuick(event.target.value)} onPaste={event => { event.preventDefault(); fillQuick(event.clipboardData.getData('text')); }} placeholder="Paste your proxy here" maxLength={8192} autoComplete="off" spellCheck={false}/><button type="button" className="icon-button" aria-label={showQuick ? 'Hide quick input' : 'Show quick input'} onClick={() => setShowQuick(!showQuick)}>{showQuick ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
      </Field>
      {parsed && <div className="quick-proxy-parsed">Format recognized · fields filled automatically.</div>}
      {quickError && <div className="form-error" role="alert"><AlertCircle size={14}/>{quickError}</div>}
      <ProxyVerification input={{ ...(proxy ? { id: proxy.id } : {}), protocol, host: host.trim(), port: Number(port), username, ...(password || !proxy || parsed ? { password } : {}), ...(protocol === 'ssh' && keyDirty ? { privateKey } : {}) }} invalid={!!quickError}/>
      <Field label="Protocol"><div className="segmented">{PROXY_PROTOCOLS.map(value => <button key={value} type="button" className={protocol === value ? 'active' : ''} aria-pressed={protocol === value} onClick={() => { setProtocol(value); if (value === 'ssh' && !port) setPort('22'); }}>{value.toUpperCase()}</button>)}</div></Field>
      <div className="form-grid host-port"><Field label="Host" required><input aria-label="Proxy host" placeholder="proxy.example.com" value={host} onChange={event => setHost(event.target.value)} required/></Field><Field label="Port" required><input aria-label="Proxy port" type="number" min="1" max="65535" placeholder="8080" value={port} onChange={event => setPort(event.target.value)} required/></Field></div>
      <div className="form-grid"><Field label="Username"><input aria-label="Proxy username" value={username} onChange={event => setUsername(event.target.value)} autoComplete="off" placeholder="Optional"/></Field><Field label="Password" hint={proxy?.hasPassword ? (parsed ? 'Quick input replaces stored credentials.' : 'Leave empty to keep the saved password.') : undefined}><div className="password-field"><input aria-label="Proxy password" type={showPass ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" placeholder={proxy?.hasPassword ? '•••••••• (saved)' : 'Optional'}/><button type="button" className="icon-button" aria-label={showPass ? 'Hide password' : 'Show password'} onClick={() => setShowPass(!showPass)}>{showPass ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div></Field></div>
      {protocol === 'ssh' && <Field label="SSH private key" hint={proxy?.hasPrivateKey ? 'Stored securely. Leave empty to keep it; type a new key to replace it. With a key, the password unlocks the key.' : 'Optional. Paste an OpenSSH or PEM key instead of a password; the password then unlocks the key.'}><textarea className="mono" aria-label="SSH private key" rows={3} value={privateKey} spellCheck={false} autoComplete="off" placeholder={proxy?.hasPrivateKey ? 'Stored securely' : '-----BEGIN OPENSSH PRIVATE KEY-----'} onChange={e => { setPrivateKey(e.target.value); setKeyDirty(true); }}/></Field>}
      <Field label="IP rotation URL" hint={proxy?.hasRotationUrl?'Stored securely. Leave unchanged to keep it, or clear the field to remove it.':'Optional URL supplied by your proxy provider.'}><input aria-label="IP rotation URL" type="password" value={rotationUrl} autoComplete="off" placeholder={proxy?.hasRotationUrl?'Stored securely':'https://provider.example/rotate?token=...'} onChange={e=>{setRotationUrl(e.target.value);setRotationDirty(true);}}/></Field>
      <Field label="Proxy name" hint="Optional. We’ll use the host and port if you leave it empty."><input aria-label="Proxy name" placeholder="e.g. London · Dedicated" value={name} onChange={event => setName(event.target.value)} maxLength={120}/></Field>
      <div className="form-divider"/><Toggle label="Verify after saving" checked={verify} onChange={setVerify} description="Check the connection automatically and show its exit IP and latency."/>
    </div><div className="modal-footer"><span><LockKeyhole size={12}/>Credentials encrypted</span><button type="button" className="button secondary" onClick={close}>Cancel</button><button className="button primary" disabled={saving || !!quickError}>{saving ? <Spinner/> : verify ? <Zap size={15}/> : <Plus size={15}/>} {proxy ? verify ? 'Save & verify' : 'Save proxy' : verify ? 'Add & verify' : 'Add proxy'}</button></div></form>
  </Modal>;
}
function ProxyImportModal({ initialText = '', act, close, single }: { initialText?: string; act: Action; close(): void; single(quick: string): void }) {
  const [text, setText] = useState(initialText);
  const [protocol, setProtocol] = useState<ProxyProtocol>('http');
  const [verify, setVerify] = useState(true);
  const [saving, setSaving] = useState(false);
  const lines = text.split(/\r?\n/).map((value, index) => ({ value: value.trim(), line: index + 1 })).filter(item => item.value);
  const rows = lines.slice(0, 1001).map(item => { try { return { ...item, proxy: parseProxyInput(item.value, protocol), error: '' }; } catch (error) { return { ...item, proxy: null, error: error instanceof Error ? error.message : 'Invalid proxy' }; } });
  const invalid = rows.filter(row => row.error);
  return <Modal title="Import proxies" subtitle="Paste your list. Preview the results, then import and verify." close={close}>
    <div className="modal-tabs" role="tablist" aria-label="Proxy input mode"><button type="button" role="tab" aria-selected="false" onClick={() => single(lines[0]?.value || '')}>Add proxy</button><button type="button" role="tab" aria-selected="true" className="active">Bulk import</button></div>
    <form onSubmit={async event => { event.preventDefault(); setSaving(true); const result = await act('proxy.import', { text, protocol, verify }, verify ? 'Proxies imported. Connections are being verified.' : 'Proxies imported'); setSaving(false); if (result.ok) close(); }}><div className="modal-body">
      <Field label="Proxy list" required hint="One per line: host:port, host:port:user:password, user:password@host:port, or a proxy URL."><textarea className="mono" aria-label="Proxy list" rows={6} maxLength={1048576} required value={text} onChange={event => setText(event.target.value)} spellCheck={false} placeholder={'proxy.example.com:8080:user:password\nsocks5://user:password@proxy.example.com:1080'}/></Field>
      <Field label="Default protocol" hint="Addresses with a protocol prefix use their own protocol."><select aria-label="Default proxy protocol" value={protocol} onChange={event => setProtocol(event.target.value as ProxyProtocol)}><option value="http">HTTP</option><option value="https">HTTPS</option><option value="socks4">SOCKS4</option><option value="socks5">SOCKS5</option><option value="ssh">SSH</option></select></Field>
      {lines.length > 1000 ? <div className="form-error" role="alert">Import at most 1,000 proxies at a time.</div> : invalid.length ? <div className="form-error" role="alert"><AlertCircle size={14}/><span>Line {invalid[0].line}: {invalid[0].error}{invalid.length > 1 && ` (${invalid.length} invalid lines)`}</span></div> : rows.length > 0 && <div className="proxy-import-preview"><div className="quick-proxy-feedback" role="status"><CheckCircle2 size={14}/>{rows.length} {rows.length === 1 ? 'proxy' : 'proxies'} recognized</div><table><thead><tr><th>Protocol</th><th>Address</th><th>Authentication</th></tr></thead><tbody>{rows.slice(0, 4).map(row => <tr key={row.line}><td>{row.proxy!.protocol.toUpperCase()}</td><td>{row.proxy!.host}:{row.proxy!.port}</td><td>{row.proxy!.username || row.proxy!.password ? 'Yes' : 'None'}</td></tr>)}</tbody></table>{rows.length > 4 && <small>And {rows.length - 4} more</small>}</div>}
      <Toggle label="Verify after importing" checked={verify} onChange={setVerify} description="Checks run in the background, two at a time. Duplicates are skipped."/>
    </div><div className="modal-footer"><span>{lines.length} lines</span><button type="button" className="button secondary" onClick={close}>Cancel</button><button className="button primary" disabled={saving || !lines.length || !!invalid.length || lines.length > 1000}>{saving ? <Spinner/> : <Upload size={15}/>} {verify ? 'Import & verify' : 'Import proxies'}</button></div></form>
  </Modal>;
}

function ExtensionsView({ data, act, setModal }: { data: Snapshot; act: Action; setModal(v: ModalKind): void }) {
  return <><div className="info-strip"><div className="info-strip-icon violet"><Puzzle size={23}/></div><div><strong>Your browser, with your toolkit.</strong><p>Install from the Chrome Web Store, an archive or an unpacked folder, then assign it to your profiles.</p></div><Pill>Manifest V3</Pill></div>{data.extensions.length ? <div className="extension-grid">{data.extensions.map(ext => <article className="extension-card" key={ext.id}><div className="extension-card-top"><div className="extension-icon"><Puzzle size={26} strokeWidth={1.4}/></div><button className="icon-button danger-hover" aria-label={`Remove ${ext.name}`} onClick={() => setModal({ type: 'confirm', title: `Remove ${ext.name}?`, text: 'Unassign this extension from all profiles before removing it. The library copy will no longer be available for new profiles.', actionLabel: 'Remove extension', action: async () => { if ((await act('extension.remove', { id: ext.id }, 'Extension removed')).ok) setModal(null); } })}><Trash2 size={15}/></button></div><h3>{ext.name}</h3><span className="extension-version">Version {ext.version} · Manifest V{ext.manifestVersion}</span><p>{ext.description || 'An extension from your local library.'}</p><div className="extension-permissions" title={ext.permissions.join(', ')}><ShieldCheck size={13}/>{ext.permissions.length} declared {ext.permissions.length === 1 ? 'permission' : 'permissions'}</div><div className="editor-inline-actions"><button className="button secondary small" aria-label={`Update ${ext.name}`} onClick={()=>setModal({type:'extension',extension:ext})}>Update</button><button className="button secondary small" aria-label={`Assign ${ext.name}`} onClick={()=>setModal({type:'extension',extension:ext,assignmentOnly:true})}>Assign by type</button></div><div className="extension-card-footer"><span>{data.profiles.filter(p => !p.deletedAt && p.extensionIds.includes(ext.id)).length} profiles</span><label className="inline-checkbox"><input type="checkbox" checked={ext.defaultEnabled} onChange={e => void act('extension.update', { id: ext.id, defaultEnabled: e.target.checked })}/>New profiles</label></div></article>)}</div> : <section className="panel"><EmptyState icon={Puzzle} title="Good tools make a great browser">Keep your favorite extensions in one library and add them to the profiles where they belong.<button className="button primary" onClick={() => setModal({type:'extension'})}><FolderOpen size={16}/>Add an extension</button></EmptyState></section>}<div className="two-column-notes"><div><FolderOpen size={20}/><h3>Choose an extension source</h3><p>Use a Web Store URL, a ZIP or signed CRX3 archive, or a folder containing manifest.json.</p></div><div><Layers3 size={20}/><h3>Choose where it belongs</h3><p>Use the Extensions tab when creating or editing a profile. Enable “New profiles” to select an extension by default.</p></div></div></>;
}

function SyncView({ data, act, pending, configure, setModal }: { data: Snapshot; act: Action; pending: Set<string>; configure(): void; setModal(v: ModalKind): void }) {
  const [remote, setRemote] = useState<RemoteProfile[] | null>(null); const config = data.settings.sync; const connected = config.provider !== 'none';
  const loadRemote = async () => { const result = await act('sync.list'); if (result.ok) setRemote(Array.isArray(result.value) ? result.value : result.value?.profiles ?? []); };
  const dirtyLocal = (id: string) => { const local = data.profiles.find(p => p.id === id); return !!local && (!local.syncedAt || local.updatedAt > local.syncedAt || !!local.deletedAt); };
  const download = async (profile: RemoteProfile) => {
    if (dirtyLocal(profile.id)) {
      setModal({ type: 'confirm', title: 'Keep your local changes', text: `“${profile.name}” has local changes. Orbis will preserve its current configuration and browser session as a separate local profile, then replace the original with the remote snapshot. Stop the profile from Orbis first to save its latest session.`, actionLabel: 'Keep local copy & download', action: async () => { if ((await act('sync.pull', { id: profile.id, preserveLocal: true }, 'Local copy preserved and remote profile restored')).ok) setModal(null); } });
      return;
    }
    await act('sync.pull', { id: profile.id }, 'Remote profile restored');
  };
  const profiles = data.profiles.filter(p => !p.deletedAt && p.syncEnabled);
  return <><div className="sync-hero"><div className="sync-hero-visual"><div className="sync-orbit"><Monitor size={24}/><span/><Cloud size={30}/></div></div><div className="sync-hero-content"><Pill tone={connected ? 'green' : ''}>{connected ? <CheckCircle2 size={12}/> : <Circle size={10}/>} {connected ? 'Storage connected' : 'Ready when you are'}</Pill><h2>Your profiles,<br/>across devices.</h2><p>Connect your own storage. Orbis encrypts profile snapshots<br/>on this device before uploading them.</p>{!connected && <button className="button primary" onClick={configure}><Link2 size={16}/>Connect your storage<ArrowRight size={15}/></button>}</div><div className="sync-features"><div><LockKeyhole size={18}/><span><strong>Encrypted snapshots</strong><small>Protected with your passphrase</small></span></div><div><RefreshCw size={18}/><span><strong>Sync on close</strong><small>A fresh snapshot after each session</small></span></div><div><HardDrive size={18}/><span><strong>Your storage, your choice</strong><small>Sync folder or your own server</small></span></div></div></div>
    {connected && <div className="connection-card"><span className="connection-card-icon">{config.provider === 'folder' ? <Folder size={22}/> : <Cloud size={22}/>}</span><div><strong>{config.provider === 'folder' ? 'Synchronized folder' : 'Orbis sync server'}</strong><span className="mono">{config.provider === 'folder' ? config.folder : config.url}</span></div><div className="connection-meta"><span>Last synchronized</span><strong>{config.lastSyncAt ? relativeTime(config.lastSyncAt) : 'Not yet'}</strong></div><button className="button secondary small" onClick={configure}>Manage<Settings2 size={13}/></button></div>}
    <section className="panel"><div className="section-heading"><div><h2>Profiles in sync<span>{profiles.length}</span></h2><p>Stop profiles from Orbis to save the latest session before syncing.</p></div><button className="button secondary small" disabled={!connected || pending.has('sync.list:')} onClick={() => void loadRemote()}>{pending.has('sync.list:') ? <Spinner/> : <CloudDownload size={14}/>}Browse remote profiles</button></div>{profiles.length ? <div className="sync-profile-list">{profiles.map(p => <div className="sync-profile-row" key={p.id}><span className="profile-avatar" style={{ background: `${p.color}15`, color: p.color }}>{initials(p.name)}</span><div><strong>{p.name}</strong><small>{p.syncedAt ? `Last upload ${relativeTime(p.syncedAt)}` : 'Waiting for its first snapshot'}</small></div><Pill tone={profileSynced(p, data.runtime.find(r => r.id === p.id)) ? 'green' : ''}>{profileSynced(p, data.runtime.find(r => r.id === p.id)) ? 'Synced' : 'Pending'}</Pill><button className="button secondary small" disabled={!connected || data.runtime.some(r => r.id === p.id && ['running', 'starting', 'stopping'].includes(r.status)) || pending.has(`sync.push:${p.id}`)} onClick={() => void act('sync.push', { id: p.id }, 'Profile uploaded')}>{pending.has(`sync.push:${p.id}`) ? <Spinner/> : <CloudUpload size={14}/>}Upload</button></div>)}</div> : <div className="compact-empty"><Cloud size={29}/><h3>No profiles selected for sync</h3><p>Turn on “Sync this profile” when creating or editing a profile.</p></div>}</section>
    {remote !== null && <section className="panel remote-panel"><div className="section-heading"><div><h2>Remote snapshots<span>{remote.length}</span></h2><p>Download a snapshot to continue working on this device.</p></div><button className="icon-button" aria-label="Refresh remote snapshots" onClick={() => void loadRemote()}><RefreshCw size={15}/></button></div>{remote.length ? remote.map(r => <div className="sync-profile-row" key={r.id}><span className="remote-icon"><Cloud size={20}/></span><div><strong>{r.name || r.id}</strong><small>{relativeTime(r.updatedAt)} · {r.size ? `${(r.size / 1024).toFixed(1)} KB` : 'Encrypted snapshot'}</small></div><button className="button secondary small" disabled={pending.has(`sync.pull:${r.id}`)} onClick={() => void download(r)}>{pending.has(`sync.pull:${r.id}`) ? <Spinner/> : <CloudDownload size={14}/>} {dirtyLocal(r.id) ? 'Keep local copy & download' : 'Download'}</button></div>) : <div className="compact-empty"><Cloud size={26}/><p>No remote snapshots yet. Upload a profile to get started.</p></div>}</section>}
    <div className="tip-line"><LockKeyhole size={15}/><span>Your passphrase stays on your device. Use the same passphrase and storage on another device to restore profiles.</span></div>
  </>;
}
function SyncModal({ config, act, close }: { config: SyncConfig; act: Action; close(): void }) {
  const [provider, setProvider] = useState(config.provider === 'none' ? 'folder' : config.provider); const [folder, setFolder] = useState(config.folder); const [url, setUrl] = useState(config.url); const [token, setToken] = useState(''); const [passphrase, setPassphrase] = useState(''); const [autoSync, setAutoSync] = useState(config.autoSync); const [saving, setSaving] = useState(false);
  return <Modal title="Connect your storage" subtitle="Your profile snapshots are encrypted before they sync." close={close}><form onSubmit={async e => { e.preventDefault(); setSaving(true); const result = await act('sync.configure', { provider, folder, url, ...(token ? { token } : {}), ...(passphrase ? { passphrase } : {}), autoSync }, 'Sync settings saved'); setSaving(false); if (result.ok) close(); }}><div className="modal-body"><div className="provider-choices"><button type="button" className={provider === 'folder' ? 'selected' : ''} onClick={() => setProvider('folder')}><Folder size={22}/><strong>Sync folder</strong><span>OneDrive, Dropbox, Syncthing…</span>{provider === 'folder' && <CheckCircle2 size={15}/>}</button><button type="button" className={provider === 'server' ? 'selected' : ''} onClick={() => setProvider('server')}><Cloud size={22}/><strong>Sync server</strong><span>Your own Orbis server</span>{provider === 'server' && <CheckCircle2 size={15}/>}</button></div>{provider === 'folder' ? <Field label="Folder path" hint="Choose a folder managed by your cloud drive or folder sync app."><div className="input-with-button"><input aria-label="Sync folder path" value={folder} onChange={e => setFolder(e.target.value)} required placeholder="Choose your synchronized folder"/><button type="button" className="button secondary" aria-label="Choose sync folder" onClick={async () => { const result = await act('sync.choose-folder'); if (result.ok) { const path = typeof result.value === 'string' ? result.value : result.value?.folder; if (path) setFolder(path); } }}><FolderOpen size={16}/></button></div></Field> : <><Field label="Server URL" hint="Use HTTPS for a remote server. Local testing supports http://127.0.0.1."><input aria-label="Sync server URL" value={url} onChange={e => setUrl(e.target.value)} type="url" required placeholder="https://sync.example.com"/></Field><Field label="Server token" hint={config.hasToken ? 'Leave empty to keep your saved token.' : 'Use the token configured on your Orbis sync server.'}><input aria-label="Sync server token" type="password" value={token} onChange={e => setToken(e.target.value)} placeholder={config.hasToken ? '•••••••• (saved)' : 'Server access token'} required={!config.hasToken} autoComplete="new-password"/></Field></>}
    {provider==='folder'&&<p className="editor-hint">Lease files protect a shared folder. Cloud-drive replicas can deliver files late; use the Orbis sync server for coordinated leases across computers.</p>}
    <Field label="Encryption passphrase" hint={config.hasPassphrase ? 'Leave empty to keep your current passphrase. Use the same passphrase on every device.' : 'Choose a strong passphrase. You’ll need it to restore snapshots on another device.'}><input aria-label="Sync encryption passphrase" type="password" minLength={12} value={passphrase} onChange={e => setPassphrase(e.target.value)} placeholder={config.hasPassphrase ? '•••••••• (saved)' : 'At least 12 characters'} required={!config.hasPassphrase} autoComplete="new-password"/></Field><div className="form-divider"/><Toggle label="Automatically sync on close" description="Upload a new snapshot when a cloud-enabled profile closes." checked={autoSync} onChange={setAutoSync}/><div className="neutral-note"><LockKeyhole size={17}/><p>Keep your encryption passphrase somewhere safe. Orbis cannot recover it for you.</p></div></div><div className="modal-footer">{config.provider !== 'none' ? <button type="button" className="text-button danger-text" onClick={async () => { if ((await act('sync.configure', { provider: 'none' }, 'Sync disconnected')).ok) close(); }}>Disconnect</button> : <span/>}<button type="button" className="button secondary" onClick={close}>Cancel</button><button className="button primary" disabled={saving}>{saving ? <Spinner/> : <Link2 size={15}/>}Save connection</button></div></form></Modal>;
}

function ApiView({ data, act, toast }: { data: Snapshot; act: Action; toast(message: string, error?: boolean): void }) {
  const [token, setToken] = useState(''); const [show, setShow] = useState(false); const [language, setLanguage] = useState('curl'); const [rotating, setRotating] = useState(false);
  const endpoint = `http://127.0.0.1:${data.app.apiPort || data.settings.apiPort}`;
  const copy = async (value: string) => { try { await copyText(value); toast('Copied to clipboard'); } catch { toast('Could not access the clipboard.', true); } };
  const examples: Record<string, string> = {
    curl: `curl "${endpoint}/v1/profiles" \\\n  -H "Authorization: Bearer YOUR_API_TOKEN"\n\n# Launch a profile and get its DevTools endpoint\ncurl -X POST "${endpoint}/v1/profiles/PROFILE_ID/start" \\\n  -H "Authorization: Bearer YOUR_API_TOKEN"`,
    javascript: `const response = await fetch(\n  '${endpoint}/v1/profiles/PROFILE_ID/start',\n  {\n    method: 'POST',\n    headers: { Authorization: 'Bearer YOUR_API_TOKEN' }\n  }\n);\nconst { data } = await response.json();\n\n// Connect Playwright using the returned endpoint\nconst browser = await chromium.connectOverCDP(data.endpoint, { noDefaults: true });`,
    python: `import requests\nfrom playwright.sync_api import sync_playwright\n\nbase = '${endpoint}'\nheaders = {'Authorization': 'Bearer YOUR_API_TOKEN'}\n\nprofiles = requests.get(f'{base}/v1/profiles', headers=headers)\nprint(profiles.json())\n\nresult = requests.post(\n    f'{base}/v1/profiles/PROFILE_ID/start',\n    headers=headers\n)\nresult.raise_for_status()\n\n# Playwright 1.60+: keep existing browser preferences\nwith sync_playwright() as p:\n    browser = p.chromium.connect_over_cdp(\n        result.json()["data"]["endpoint"], no_defaults=True\n    )\n    print(browser.contexts[0].pages)`,
  };
  return <><div className="api-hero"><div className="api-hero-icon"><Code2 size={31}/></div><div><Pill tone={data.app.apiRunning ? 'green' : ''}><span className={`status-dot ${data.app.apiRunning ? 'green' : ''}`}/>{data.app.apiRunning ? 'Local API is running' : 'Local API is offline'}</Pill><h2>Your browser. Your workflow.</h2><p>Create profiles, manage connections, and launch browser sessions from your own tools.</p></div><div className="api-local-tag"><LockKeyhole size={15}/><span>Localhost only</span></div></div>{data.app.apiError && <div role="alert" className="connection-banner error"><AlertCircle size={16}/><span>{data.app.apiError}</span></div>}<div className="api-grid"><section className="panel api-connection"><div className="section-heading"><div><h2>Connection details</h2><p>Orbis must be open to use the local API.</p></div></div><div className="settings-section-body"><Field label="API base URL"><div className="readonly-copy"><code>{endpoint}</code><button className="icon-button" aria-label="Copy API URL" onClick={() => void copy(endpoint)}><Copy size={15}/></button></div></Field><Field label="Access token" hint="Treat this token like a password. It grants access to your local profiles."><div className="readonly-copy"><code>{show && token ? token : '••••••••••••••••••••••••••••••••'}</code><button className="icon-button" aria-label={show ? 'Hide API token' : 'Reveal API token'} onClick={async () => { if (!token) { const r = await act('api.token'); if (r.ok) { setToken(typeof r.value === 'string' ? r.value : r.value?.token ?? ''); setShow(true); } } else setShow(!show); }}>{show ? <EyeOff size={15}/> : <Eye size={15}/>}</button><button className="icon-button" aria-label="Copy API token" onClick={async () => { if (token) await copy(token); else { const r = await act('api.token'); if (r.ok) { const t = typeof r.value === 'string' ? r.value : r.value?.token ?? ''; setToken(t); await copy(t); } } }}><Copy size={15}/></button></div></Field><button className="text-button" disabled={rotating} onClick={async () => { setRotating(true); const r = await act('api.rotate', undefined, 'API token rotated. Update any scripts using your previous token.'); if (r.ok) setToken(typeof r.value === 'string' ? r.value : r.value?.token ?? ''); setRotating(false); }}><RefreshCw size={13}/>Rotate token</button><div className="form-divider"/><Toggle label="Enable local API" description="Listen for authenticated requests on this computer." checked={data.settings.apiEnabled} onChange={v => void act('settings.save', { apiEnabled: v }, v ? 'Local API enabled' : 'Local API disabled')}/></div></section><section className="panel api-routes"><div className="section-heading"><div><h2>At a glance</h2><p>Small endpoints. Plenty of possibilities.</p></div><Terminal size={18}/></div><div className="route-list">{[['GET', '/v1/profiles', 'List browser profiles'], ['POST', '/v1/profiles', 'Create a profile'], ['PATCH', '/v1/profiles/:id', 'Update a profile'], ['POST', '/v1/profiles/:id/start', 'Launch a browser session'], ['POST', '/v1/profiles/:id/stop', 'Close a browser session'], ['GET', '/v1/proxies', 'List saved proxies']].map(([method, route, description]) => <div key={route + method}><span className={`method ${method.toLowerCase()}`}>{method}</span><code>{route}</code><small>{description}</small></div>)}</div></section></div><section className="panel code-panel"><div className="code-heading"><div><Terminal size={17}/><h2>A quick start</h2></div><div className="code-language-tabs">{[['curl', 'cURL'], ['javascript', 'JavaScript'], ['python', 'Python']].map(([id, label]) => <button key={id} className={language === id ? 'active' : ''} onClick={() => setLanguage(id)}>{label}</button>)}<button className="code-copy" aria-label="Copy API example" onClick={() => void copy(examples[language])}><Copy size={14}/></button></div></div><pre><code>{examples[language]}</code></pre></section><McpPanel data={data} act={act} copy={copy}/><DolphinApiPanel data={data} act={act} copy={copy}/><div className="tip-line"><ShieldCheck size={15}/><span>Requests require a Bearer token. The API binds to 127.0.0.1 and accepts connections from this computer.</span></div></>;
}
/** MCP server so AI agents (Claude and others) can manage profiles. */
function McpPanel({ data, act, copy }: { data: Snapshot; act: Action; copy(value: string): Promise<void> }) {
  const [port, setPort] = useState(String(data.settings.mcpPort ?? 28771));
  useEffect(() => setPort(String(data.settings.mcpPort ?? 28771)), [data.settings.mcpPort]);
  const url = `http://127.0.0.1:${data.app.mcpPort || data.settings.mcpPort || 28771}/mcp`;
  const access = data.settings.mcpAccess ?? 'read';
  const claudeCode = `claude mcp add --transport http orbis ${url} --header "Authorization: Bearer YOUR_ORBIS_API_TOKEN"`;
  const json = `{\n  "mcpServers": {\n    "orbis": {\n      "type": "http",\n      "url": "${url}",\n      "headers": { "Authorization": "Bearer YOUR_ORBIS_API_TOKEN" }\n    }\n  }\n}`;
  const levels: Array<[typeof access, string, string]> = [['read', 'Read only', 'List and inspect profiles, proxies, folders, tags and runs.'], ['write', 'Read and write', 'Also create and edit profiles, start and stop browsers, add and check proxies, run Cookie Robot and scenarios.'], ['full', 'Full control', 'Also delete profiles and proxies and import or export cookies.']];
  return <section className="panel"><div className="section-heading"><div><h2>MCP server for AI agents</h2><p>Let Claude or another MCP client manage your profiles in plain language. It uses the same Orbis API token.</p></div><span className={`pill ${data.app.mcpRunning ? 'green' : ''}`}>{data.app.mcpRunning ? 'Running' : 'Off'}</span></div><div className="settings-section-body">
    {data.app.mcpError && <div role="alert" className="connection-banner error"><AlertCircle size={16}/><span>{data.app.mcpError}</span></div>}
    <Toggle label="Enable MCP server" description="Streamable HTTP on 127.0.0.1. Agents can only reach it from this computer." checked={data.settings.mcpEnabled === true} onChange={v => void act('settings.save', { mcpEnabled: v }, v ? 'MCP server enabled' : 'MCP server disabled')}/>
    <Field label="Access level"><div className="segmented">{levels.map(([id, label]) => <button key={id} type="button" className={access === id ? 'active' : ''} aria-pressed={access === id} onClick={() => void act('settings.save', { mcpAccess: id }, `MCP access: ${label}`)}>{label}</button>)}</div></Field>
    <p className="editor-hint">{levels.find(l => l[0] === access)![2]}</p>
    <form className="port-form" onSubmit={e => { e.preventDefault(); void act('settings.save', { mcpPort: Number(port) }, 'Port updated'); }}><Field label="Port"><input aria-label="MCP server port" type="number" min={1024} max={65535} value={port} onChange={e => setPort(e.target.value)}/></Field><button className="button secondary" disabled={String(data.settings.mcpPort ?? 28771) === port}>Save port</button><div className="readonly-copy"><code>{url}</code><button className="icon-button" aria-label="Copy MCP server URL" onClick={e => { e.preventDefault(); void copy(url); }}><Copy size={14}/></button></div></form>
    <div className="code-heading"><div><Terminal size={15}/><h2>Claude Code</h2></div><button className="code-copy" aria-label="Copy Claude Code command" onClick={() => void copy(claudeCode)}><Copy size={14}/></button></div><pre className="code-block"><code>{claudeCode}</code></pre>
    <div className="code-heading"><div><FileJson size={15}/><h2>Other MCP clients (JSON config)</h2></div><button className="code-copy" aria-label="Copy MCP JSON config" onClick={() => void copy(json)}><Copy size={14}/></button></div><pre className="code-block"><code>{json}</code></pre>
  </div></section>;
}/** Dolphin{anty}-compatible routes so existing automation scripts work with Orbis. */
function DolphinApiPanel({ data, act, copy }: { data: Snapshot; act: Action; copy(value: string): Promise<void> }) {
  const [port, setPort] = useState(String(data.settings.dolphinApiPort ?? 3001));
  useEffect(() => setPort(String(data.settings.dolphinApiPort ?? 3001)), [data.settings.dolphinApiPort]);
  const base = `http://localhost:${data.app.dolphinApiPort || data.settings.dolphinApiPort || 3001}`;
  const example = `import requests\nfrom playwright.sync_api import sync_playwright\n\nBASE = '${base}'\n# Same flow as Dolphin{anty}: log in once with your Orbis API token\nrequests.post(f'{BASE}/v1.0/auth/login-with-token', json={'token': 'YOUR_ORBIS_API_TOKEN'})\n\nprofiles = requests.get(f'{BASE}/browser_profiles?limit=50').json()['data']\nprofile_id = profiles[0]['id']\n\nstart = requests.get(f'{BASE}/v1.0/browser_profiles/{profile_id}/start?automation=1').json()\nws = f"ws://127.0.0.1:{start['automation']['port']}{start['automation']['wsEndpoint']}"\n\nwith sync_playwright() as p:\n    browser = p.chromium.connect_over_cdp(ws)\n    page = browser.contexts[0].pages[0]\n    page.goto('https://example.com')\n\nrequests.get(f'{BASE}/v1.0/browser_profiles/{profile_id}/stop')`;
  const routes: [string, string, string][] = [['POST', '/v1.0/auth/login-with-token', 'Authorize this computer'], ['GET', '/v1.0/browser_profiles/:id/start?automation=1', 'Start, returns port + wsEndpoint'], ['GET', '/v1.0/browser_profiles/:id/stop', 'Stop a profile'], ['POST', '/v1.0/browser_profiles/start', 'Temporary profile'], ['GET POST PATCH DELETE', '/browser_profiles', 'Profiles, bulk, mass, trash restore'], ['GET POST PATCH DELETE', '/browser_profiles/statuses', 'Statuses and bulk status'], ['GET POST PATCH DELETE', '/folders', 'Folders, order, attach/detach'], ['GET POST PATCH DELETE', '/proxy', 'Proxies'], ['GET POST DELETE', '/extensions', 'Web Store and ZIP extensions'], ['GET POST PATCH DELETE', '/homepages · /bookmarks', 'Start pages and bookmarks'], ['POST', '/v1.0/cookies/import · /v1.0/export-cookies', 'Cookies'], ['GET POST', '/v1.0/local-storage/…', 'Local storage'], ['GET', '/fingerprints/fingerprint · useragent · webglList', 'Fingerprint helpers']];
  return <section className="panel"><div className="section-heading"><div><h2>Dolphin{'{anty}'}-compatible API</h2><p>Run scripts written for Dolphin by changing only the base URL and token. Cookie Robot routes work; team and transfer routes return “not supported”.</p></div><span className={`pill ${data.app.dolphinApiRunning ? 'green' : ''}`}>{data.app.dolphinApiRunning ? 'Running' : 'Off'}</span></div><div className="settings-section-body">
    {data.app.dolphinApiError && <div role="alert" className="connection-banner error"><AlertCircle size={16}/><span>{data.app.dolphinApiError}</span></div>}
    <Toggle label="Enable Dolphin-compatible API" description="Uses the same Orbis token. Dolphin itself uses port 3001, so choose another port while both apps run." checked={data.settings.dolphinApiEnabled === true} onChange={v => void act('settings.save', { dolphinApiEnabled: v }, v ? 'Dolphin-compatible API enabled' : 'Dolphin-compatible API disabled')}/>
    <form className="port-form" onSubmit={e => { e.preventDefault(); void act('settings.save', { dolphinApiPort: Number(port) }, 'Port updated'); }}><Field label="Port"><input aria-label="Dolphin-compatible API port" type="number" min={1024} max={65535} value={port} onChange={e => setPort(e.target.value)}/></Field><button className="button secondary" disabled={String(data.settings.dolphinApiPort ?? 3001) === port}>Save port</button><div className="readonly-copy"><code>{base}</code><button className="icon-button" aria-label="Copy Dolphin-compatible base URL" onClick={e => { e.preventDefault(); void copy(base); }}><Copy size={14}/></button></div></form>
    <div className="route-list">{routes.map(([method, route, description]) => <div key={route}><span className={`method ${method.split(' ')[0].toLowerCase()}`}>{method}</span><code>{route}</code><small>{description}</small></div>)}</div>
    <div className="code-heading"><div><Terminal size={15}/><h2>Python example</h2></div><button className="code-copy" aria-label="Copy Dolphin-compatible example" onClick={() => void copy(example)}><Copy size={14}/></button></div><pre className="code-block"><code>{example}</code></pre>
  </div></section>;
}

function SettingsView({ data, act }: { data: Snapshot; act: Action }) {
  const [port, setPort] = useState(String(data.settings.apiPort));
  useEffect(() => setPort(String(data.settings.apiPort)), [data.settings.apiPort]);
  return <div className="settings-layout"><section className="panel"><div className="section-heading"><div><h2>Browser engine</h2><p>A Chromium browser powers every profile.</p></div><Globe2 size={20}/></div><div className="settings-section-body"><div className="engine-status"><span className="engine-icon"><Globe2 size={25}/></span><div><strong>{data.app.browserAvailable ? 'Chromium is ready' : 'Choose a Chromium browser'}</strong><p>{data.app.browserAvailable ? 'Your profiles are ready to launch.' : 'Use bundled Chromium or select an installed Chromium-compatible browser.'}</p></div><Pill tone={data.app.browserAvailable ? 'green' : ''}>{data.app.browserAvailable ? 'Available' : 'Required'}</Pill></div><Field label="Executable path"><div className="readonly-copy browser-path"><code>{data.settings.browserPath || data.app.browserPath || 'No browser selected'}</code><button className="button secondary small" onClick={() => void act('settings.choose-browser')}>Browse<FolderOpen size={14}/></button></div></Field><div className="neutral-note"><ShieldCheck size={17}/><p>Standard Chromium · isolated storage, proxy and locale settings. Engine-level fingerprint spoofing is not included.</p></div>{data.settings.browserPath && <button className="text-button" onClick={() => void act('settings.save', { browserPath: '' }, 'Using the bundled or detected browser')}>Use bundled / detected browser</button>}</div></section>
    <section className="panel"><div className="section-heading"><div><h2>Workspace preferences</h2><p>The details that make it feel like yours.</p></div><SlidersHorizontal size={19}/></div><div className="settings-section-body"><Toggle label="Launch Orbis at login" description="Have your workspace ready when you sign in." checked={data.settings.launchOnStartup} onChange={v => void act('settings.save', { launchOnStartup: v })}/><div className="form-divider"/><div className="appearance-row"><div><strong>Appearance</strong><p>Choose the look of your workspace.</p></div><div className="segmented"><button className={data.settings.theme === 'light' ? 'active' : ''} onClick={() => void act('settings.save', { theme: 'light' })}>Light</button><button className={data.settings.theme === 'dark' ? 'active' : ''} onClick={() => void act('settings.save', { theme: 'dark' })}>Dark</button></div></div></div></section>
    <section className="panel"><div className="section-heading"><div><h2>Local API</h2><p>A simple connection for your scripts and tools.</p></div><Code2 size={20}/></div><div className="settings-section-body"><Toggle label="Enable local API" description="Authenticated requests on 127.0.0.1." checked={data.settings.apiEnabled} onChange={v => void act('settings.save', { apiEnabled: v })}/><div className="form-divider"/><form className="port-form" onSubmit={e => { e.preventDefault(); void act('settings.save', { apiPort: Number(port) }, 'API port updated'); }}><Field label="API port"><input aria-label="API port" type="number" min={1024} max={65535} required value={port} onChange={e => setPort(e.target.value)}/></Field><button className="button secondary" type="submit" disabled={String(data.settings.apiPort) === port}>Save port</button><Pill tone={data.app.apiRunning ? 'green' : ''}>{data.app.apiRunning ? 'Running' : 'Offline'}</Pill></form></div></section>
    <DisplaySettings data={data} act={act}/>
    <BehaviorSettings data={data} act={act}/>
    <StatusManager data={data} act={act}/>
    <LinkManager kind="homepage" data={data} act={act}/>
    <LinkManager kind="bookmark" data={data} act={act}/>
    <section className="panel"><div className="section-heading"><div><h2>Storage & application</h2><p>Your workspace data lives on this device.</p></div><HardDrive size={20}/></div><div className="settings-section-body"><Field label="Workspace folder"><div className="readonly-copy browser-path"><code>{data.app.dataDir || 'Available in the desktop app'}</code><button className="button secondary small" onClick={() => void act('settings.open-data')}>Open folder<FolderOpen size={14}/></button></div></Field><div className="about-row"><div className="about-brand"><OrbitLogo small/><strong>orbis.</strong><Pill>v{data.app.version}</Pill></div><span>Built for a world of work.</span></div></div></section></div>;
}
const ZOOM_CHOICES = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
const TEXT_CHOICES: [number, string][] = [[90, 'Small'], [100, 'Default'], [110, 'Large'], [120, 'Larger'], [135, 'Largest']];
function DisplaySettings({ data, act }: { data: Snapshot; act: Action }) {
  const zoom = data.settings.uiZoom ?? 100, text = data.settings.textScale ?? 100, density = data.settings.listDensity ?? 'comfortable';
  const index = ZOOM_CHOICES.indexOf(zoom);
  const setZoom = (value: number) => void act('settings.save', { uiZoom: value });
  return <section className="panel"><div className="section-heading"><div><h2>Display</h2><p>Zoom, text size and list spacing for this workspace.</p></div><Monitor size={20}/></div><div className="settings-section-body">
    <div className="appearance-row"><div><strong>Interface zoom</strong><p>Scales everything. Shortcuts: Ctrl + = to zoom in, Ctrl + − to zoom out, Ctrl + 0 to reset.</p></div>
      <div className="zoom-control"><button className="icon-button" aria-label="Zoom out" disabled={zoom <= ZOOM_CHOICES[0]} onClick={() => setZoom(ZOOM_CHOICES[Math.max(0, (index < 0 ? 5 : index) - 1)])}>−</button>
        <label className="select-shell"><select aria-label="Interface zoom" value={zoom} onChange={e => setZoom(Number(e.target.value))}>{(ZOOM_CHOICES.includes(zoom) ? ZOOM_CHOICES : [...ZOOM_CHOICES, zoom].sort((a, b) => a - b)).map(z => <option key={z} value={z}>{z}%</option>)}</select><ChevronDown size={12}/></label>
        <button className="icon-button" aria-label="Zoom in" disabled={zoom >= ZOOM_CHOICES[ZOOM_CHOICES.length - 1]} onClick={() => setZoom(ZOOM_CHOICES[Math.min(ZOOM_CHOICES.length - 1, (index < 0 ? 5 : index) + 1)])}>+</button>
        <button className="text-button" disabled={zoom === 100} onClick={() => setZoom(100)}>Reset</button></div></div>
    <div className="form-divider"/>
    <div className="appearance-row"><div><strong>Text size</strong><p>Makes text larger or smaller without changing the layout scale.</p></div><div className="segmented">{TEXT_CHOICES.map(([value, label]) => <button key={value} className={text === value ? 'active' : ''} onClick={() => void act('settings.save', { textScale: value })}>{label}</button>)}</div></div>
    <div className="form-divider"/>
    <div className="appearance-row"><div><strong>Profile list spacing</strong><p>Compact fits more profiles on screen.</p></div><div className="segmented"><button className={density === 'comfortable' ? 'active' : ''} onClick={() => void act('settings.save', { listDensity: 'comfortable' })}>Comfortable</button><button className={density === 'compact' ? 'active' : ''} onClick={() => void act('settings.save', { listDensity: 'compact' })}>Compact</button></div></div>
  </div></section>;
}
function ActivityView({ activity }: { activity: ActivityRecord[] }) {
  const [filter, setFilter] = useState('all'); const rows = activity.filter(a => filter === 'all' || a.type === filter);
  const icons: Record<string, typeof Layers3> = { profile: Layers3, proxy: Network, extension: Puzzle, sync: Cloud, system: Monitor };
  return <section className="panel"><div className="list-panel-header"><div className="tabs"><button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All activity<span>{activity.length}</span></button></div><label className="select-shell"><select aria-label="Filter activity" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All events</option><option value="profile">Profiles</option><option value="proxy">Proxies</option><option value="extension">Extensions</option><option value="sync">Sync</option><option value="system">System</option></select><ChevronDown size={12}/></label></div>{rows.length ? <div className="activity-list">{rows.map(a => { const Icon = icons[a.type] ?? Activity; return <div className="activity-row" key={a.id}><span className={`activity-icon ${a.level}`}><Icon size={17}/></span><div><strong>{a.message}</strong><span>{a.type[0].toUpperCase() + a.type.slice(1)}</span></div><time title={new Date(a.createdAt).toLocaleString()}>{relativeTime(a.createdAt)}</time>{a.level === 'error' && <Pill tone="red">Error</Pill>}</div>; })}</div> : <EmptyState icon={Activity} title="A fresh start">Profile launches, updates, and sync events will appear here as you use your workspace.</EmptyState>}<div className="table-footer"><span>{rows.length} events</span><span>Most recent first</span></div></section>;
}
function ConfirmModal({ title, text, action, actionLabel = 'Confirm', close }: { title: string; text: string; action(): Promise<void>; actionLabel?: string; close(): void }) {
  const [busy, setBusy] = useState(false);
  return <Modal title={title} close={close}><div className="modal-body"><div className="confirm-icon"><AlertCircle size={26}/></div><p className="confirm-text">{text}</p></div><div className="modal-footer"><span/><button className="button secondary" disabled={busy} onClick={close}>Cancel</button><button className="button danger" disabled={busy} onClick={async () => { setBusy(true); try { await action(); } finally { setBusy(false); } }}>{busy && <Spinner/>}{actionLabel}</button></div></Modal>;
}



