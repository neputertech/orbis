import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeftRight, Check, Cookie, Workflow, ChevronDown, Cloud, CloudUpload, Columns3, Copy, Ellipsis, Folder, FolderInput, Globe2, HardDrive, History, Layers3, Loader2, Lock, LockKeyhole, Network, PanelLeftClose, PanelLeftOpen, Pin, PinOff, Play, Plus, Puzzle, RefreshCw, RotateCcw, Search, Settings2, ShieldCheck, SlidersHorizontal, Square, Trash2, Unlock, X } from 'lucide-react';
import RichNote from './RichNote';
import { FolderPanel, PLATFORM_LABELS, StatusBadge } from './Library';
import type { Profile, ProxyRecord, RuntimeInfo, Snapshot } from '../../shared/types';
import { copyText, type Action, type ModalKind } from '../App';

interface Props {
  data: Snapshot; query: string; setQuery(value: string): void; searchRef: React.RefObject<HTMLInputElement | null>;
  act: Action; pending: Set<string>; setModal(value: ModalKind): void; groupFilter: string; setGroupFilter(value: string): void;
  trash?: boolean; onProxies(): void;
}
const NO_FOLDER = '\u0000none';
type Column = 'status' | 'folder' | 'tags' | 'proxy' | 'lastOpened' | 'created' | 'notes';
const COLUMNS: Record<Column, { label: string; width: string; min: number }> = {
  status: { label: 'Status', width: '104px', min: 104 }, notes: { label: 'Notes', width: 'minmax(96px, 190px)', min: 96 }, tags: { label: 'Tags', width: 'minmax(70px, 140px)', min: 70 },
  proxy: { label: 'Proxy', width: 'minmax(136px, 210px)', min: 136 }, folder: { label: 'Folder', width: '112px', min: 112 }, lastOpened: { label: 'Last opened', width: '86px', min: 86 }, created: { label: 'Created', width: '86px', min: 86 },
};
const DEFAULT_COLUMNS: Column[] = ['status', 'notes', 'tags', 'proxy'];
type EditField = 'status' | 'notes' | 'tags' | 'proxy';
const noteLine = (notes: string) => notes.split(/\r?\n/).map(line => line.replace(/[#*_>`]/g, '').replace(/^\s*-\s+/, '').trim()).find(Boolean) ?? '';
function checkLabel(check: ProxyRecord['lastCheck']): { text: string; tone: string } {
  if (check.status === 'healthy') return { text: check.ip || 'Working', tone: 'ok' };
  if (check.status === 'error') return { text: 'Not working', tone: 'bad' };
  if (check.status === 'checking' || check.status === 'queued') return { text: 'Checking…', tone: '' };
  return { text: 'Not checked', tone: '' };
}

/** Inline editor shown under a list cell (status, notes, tags or proxy). */
function InlineEditor({ profile, field, data, act, running, close }: { profile: Profile; field: EditField; data: Snapshot; act: Action; running: boolean; close(): void }) {
  const [notes, setNotes] = useState(profile.notes);
  const [tags, setTags] = useState<string[]>(profile.tags);
  const [tagInput, setTagInput] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (changes: Record<string, unknown>) => { setBusy(true); try { if ((await act('profile.meta', { id: profile.id, ...changes })).ok) close(); } finally { setBusy(false); } };
  const addTag = (value = tagInput) => { const next = value.split(',').map(t => t.trim()).filter(Boolean); if (next.length) setTags(current => [...new Set([...current, ...next])].slice(0, 30)); setTagInput(''); };
  if (field === 'status') return <div className="inline-editor-list" role="listbox" aria-label={`Status for ${profile.name}`}>
    <button role="option" aria-selected={!profile.status} disabled={busy} onClick={() => void save({ status: '' })}><span className="no-status">No status</span>{!profile.status && <Check size={13} />}</button>
    {(data.statuses ?? []).map(status => <button role="option" key={status.id} aria-selected={profile.status === status.name} disabled={busy} onClick={() => void save({ status: status.name })}><StatusBadge name={status.name} data={data} />{profile.status === status.name && <Check size={13} />}</button>)}
    {!(data.statuses ?? []).length && <p className="inline-editor-hint">Add statuses in Settings.</p>}
  </div>;
  if (field === 'notes') return <div className="inline-editor-form">
    <textarea aria-label={`Notes for ${profile.name}`} autoFocus rows={5} maxLength={10000} value={notes} onChange={e => setNotes(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save({ notes }); } }} placeholder="Write a note…" />
    <div className="inline-editor-actions"><span>Ctrl + Enter to save</span><button className="button secondary small" onClick={close}>Cancel</button><button className="button primary small" disabled={busy || notes === profile.notes} onClick={() => void save({ notes })}>Save</button></div>
  </div>;
  if (field === 'tags') {
    const known = [...new Set(data.profiles.flatMap(p => p.tags))].filter(t => !tags.includes(t) && t.toLowerCase().includes(tagInput.toLowerCase())).sort().slice(0, 8);
    return <div className="inline-editor-form">
      <div className="inline-tags">{tags.map(tag => <span className="tag" key={tag}>{tag}<button aria-label={`Remove tag ${tag}`} onClick={() => setTags(tags.filter(t => t !== tag))}><X size={10} /></button></span>)}{!tags.length && <span className="inline-editor-hint">No tags yet</span>}</div>
      <input aria-label={`Add tag to ${profile.name}`} autoFocus placeholder="Type a tag and press Enter" value={tagInput} onChange={e => setTagInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } else if (e.key === 'Backspace' && !tagInput && tags.length) setTags(tags.slice(0, -1)); }} />
      {known.length > 0 && <div className="inline-suggestions">{known.map(tag => <button key={tag} onClick={() => addTag(tag)}>+ {tag}</button>)}</div>}
      <div className="inline-editor-actions"><span /><button className="button secondary small" onClick={close}>Cancel</button><button className="button primary small" disabled={busy} onClick={() => { const pendingTag = tagInput.trim(); void save({ tags: pendingTag ? [...new Set([...tags, ...pendingTag.split(',').map(t => t.trim()).filter(Boolean)])] : tags }); }}>Save</button></div>
    </div>;
  }
  const proxies = data.proxies.filter(p => `${p.name} ${p.host} ${p.lastCheck.ip ?? ''} ${p.lastCheck.countryCode ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="inline-editor-form">
    {running && <p className="inline-editor-hint">Stop this profile to change its proxy.</p>}
    <input aria-label="Search proxies" autoFocus placeholder="Search proxies…" value={search} onChange={e => setSearch(e.target.value)} />
    <div className="inline-editor-list scroll" role="listbox" aria-label={`Proxy for ${profile.name}`}>
      <button role="option" aria-selected={!profile.proxyId} disabled={busy || running} onClick={() => void save({ proxyId: null })}><Globe2 size={13} /><span className="option-main">Direct connection</span>{!profile.proxyId && <Check size={13} />}</button>
      {proxies.map(p => { const check = checkLabel(p.lastCheck); return <button role="option" key={p.id} aria-selected={profile.proxyId === p.id} disabled={busy || running} onClick={() => void save({ proxyId: p.id })}><Network size={13} /><span className="option-main"><strong>{p.name}</strong><small>{p.protocol.toUpperCase()} · {p.host}:{p.port}</small></span><span className={`proxy-check-text ${check.tone}`}>{p.lastCheck.countryCode && <em className="country-code">{p.lastCheck.countryCode}</em>}{check.text}</span>{profile.proxyId === p.id && <Check size={13} />}</button>; })}
    </div>
  </div>;
}
type Sort = 'created' | 'name' | 'lastOpened' | 'status';
function stored<T>(key: string, fallback: T): T { try { const value = localStorage.getItem(key); return value ? JSON.parse(value) : fallback; } catch { return fallback; } }
const age = (value: string | null) => {
  if (!value) return 'Never opened';
  const seconds = Math.max(0, (Date.now() - Date.parse(value)) / 1000);
  if (seconds < 60) return 'Just now'; if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`; if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const initials = (name: string) => name.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase();
const synced = (profile: Profile, runtime?: RuntimeInfo) => !!profile.syncedAt && profile.updatedAt <= profile.syncedAt && !runtime?.error && runtime?.status !== 'running';

export default function ProfileWorkspace({ data, query, setQuery, searchRef, act, pending, setModal, groupFilter, setGroupFilter, trash = false, onProxies }: Props) {
  const [tab, setTab] = useState('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [tagFilter, setTagFilter] = useState(''), [platformFilter, setPlatformFilter] = useState(''), [proxyFilter, setProxyFilter] = useState('');
  const [sort, setSort] = useState<Sort>(() => stored('orbis.sort', 'created'));
  const [columns, setColumns] = useState<Column[]>(() => stored('orbis.columns.v2', DEFAULT_COLUMNS));
  const [editor, setEditor] = useState<{ id: string; field: EditField; x: number; y: number } | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const [foldersOpen, setFoldersOpen] = useState<boolean>(() => stored('orbis.folders.open', true));
  const [popover, setPopover] = useState<'filters' | 'columns' | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState('');
  const [quick, setQuick] = useState('');
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null), popoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => localStorage.setItem('orbis.sort', JSON.stringify(sort)), [sort]);
  useEffect(() => localStorage.setItem('orbis.columns.v2', JSON.stringify(columns)), [columns]);
  useEffect(() => {
    if (!editor) return;
    const close = (event: Event) => { if (!editorRef.current?.contains(event.target as Node)) setEditor(null); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setEditor(null); };
    // Scrolling with the wheel moves the cell away from the editor, so close it (focus-driven scrolling does not).
    const wheel = (event: Event) => { if (!editorRef.current?.contains(event.target as Node)) setEditor(null); };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', escape); document.addEventListener('wheel', wheel, { capture: true, passive: true });
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); document.removeEventListener('wheel', wheel, true); };
  }, [editor]);
  useEffect(() => localStorage.setItem('orbis.folders.open', JSON.stringify(foldersOpen)), [foldersOpen]);
  const all = data.profiles.filter(profile => trash ? !!profile.deletedAt : !profile.deletedAt);
  const runtimes = new Map(data.runtime.map(runtime => [runtime.id, runtime]));
  const tags = [...new Set(all.flatMap(p => p.tags))].sort();
  const filtersActive = [tagFilter, platformFilter, proxyFilter].filter(Boolean).length;
  const rows = all.filter(profile => (!groupFilter || (groupFilter === NO_FOLDER ? !profile.group : profile.group === groupFilter)) && (!statusFilter || profile.status === statusFilter)
    && (!tagFilter || profile.tags.includes(tagFilter)) && (!platformFilter || profile.platform === platformFilter)
    && (!proxyFilter || (proxyFilter === 'direct' ? !profile.proxyId : proxyFilter === 'any' ? !!profile.proxyId : profile.proxyId === proxyFilter))
    && (tab !== 'running' || runtimes.get(profile.id)?.status === 'running') && (tab !== 'cloud' || profile.syncEnabled) && (tab !== 'pinned' || profile.pinned)
    && `${profile.name} ${profile.tags.join(' ')} ${profile.notes} ${profile.group} ${profile.status || ''} ${profile.platform} ${profile.id}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'status' ? (a.status || '￿').localeCompare(b.status || '￿') : sort === 'lastOpened' ? (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '') : b.createdAt.localeCompare(a.createdAt)));
  const focus = rows.find(profile => profile.id === focusedId) || rows[0];
  const runtime = focus ? runtimes.get(focus.id) : undefined;
  const proxy = focus ? data.proxies.find(item => item.id === focus.proxyId) : undefined;
  const extensions = focus ? data.extensions.filter(item => focus.extensionIds.includes(item.id)) : [];
  const chosen = all.filter(profile => selected.has(profile.id));
  const live = (profile: Profile) => ['starting', 'running', 'stopping'].includes(runtimes.get(profile.id)?.status || '');
  const visibleColumns = trash ? (['folder', 'lastOpened'] as Column[]) : columns;
  // A fixed minimum width keeps every row's columns aligned when the list scrolls sideways.
  const grid = { gridTemplateColumns: ['20px', 'minmax(136px, 1fr)', ...visibleColumns.map(c => COLUMNS[c].width), trash ? '190px' : '114px'].join(' '), minWidth: 20 + 136 + visibleColumns.reduce((sum, c) => sum + COLUMNS[c].min, 0) + (trash ? 190 : 114) + 12 * (visibleColumns.length + 2) + 28 };
  useEffect(() => { setSelected(new Set()); setTab('all'); setMenu(null); }, [trash]);
  useEffect(() => { setSelected(new Set()); setMenu(null); }, [query, groupFilter, tab, statusFilter, tagFilter, platformFilter, proxyFilter]);
  useEffect(() => {
    if (!menu && !popover) return;
    const close = (event: Event) => { if (!menuRef.current?.contains(event.target as Node) && !popoverRef.current?.contains(event.target as Node)) { setMenu(null); setPopover(null); } };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setMenu(null); setPopover(null); } };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', escape);
    const scroll = () => setMenu(null); document.addEventListener('scroll', scroll, true);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('scroll', scroll, true); document.removeEventListener('keydown', escape); };
  }, [menu, popover]);
  const archive = (ids: string[]) => setModal({ type: 'confirm', title: ids.length === 1 ? 'Move profile to Trash?' : `Move ${ids.length} profiles to Trash?`, text: `The profile configurations and their browser data stay on this device. You can restore them from Trash${data.settings.trashRetentionHours ? ` for ${data.settings.trashRetentionHours >= 168 ? `${data.settings.trashRetentionHours / 24} days` : `${data.settings.trashRetentionHours} hours`}` : ''}.`, actionLabel: 'Move to Trash', action: async () => { if ((await act('profile.trash', { ids }, 'Moved to Trash')).ok) { setSelected(new Set()); setModal(null); } } });
  const purge = (ids: string[]) => setModal({ type: 'confirm', title: ids.length === 1 ? 'Delete profile permanently?' : `Delete ${ids.length} profiles permanently?`, text: 'Their configuration, browser data, cookies and saved credentials are removed from this device. This cannot be undone.', actionLabel: 'Delete permanently', action: async () => { if ((await act('profile.purge', { ids }, 'Deleted permanently')).ok) { setSelected(new Set()); setModal(null); } } });
  const toggle = (id: string) => setSelected(before => { const next = new Set(before); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const openQuick = (value = quick) => {
    const lines = value.split(/\r?\n/).filter(line => line.trim());
    setModal(lines.length > 1 ? { type: 'proxy-import', text: value } : { type: 'proxy', quick: value }); setQuick('');
  };
  /** Locked profiles ask for their password first, then continue the action. */
  const unlocked = (profile: Profile, then: () => void) => { if (profile.locked) setModal({ type: 'password', profile, mode: 'unlock', then }); else then(); };
  const launch = (profile: Profile, selectedPanel = false) => {
    const info = runtimes.get(profile.id); const running = info?.status === 'running';
    const stopping = info?.status === 'stopping' || pending.has(`profile.stop:${profile.id}`);
    const busy = ['starting', 'stopping'].includes(info?.status || '') || pending.has(`profile.start:${profile.id}`) || pending.has(`profile.stop:${profile.id}`);
    return <button className={`launch-button ${running ? 'running' : ''} ${selectedPanel ? 'inspector-launch' : ''}`} aria-label={selectedPanel ? `${running ? 'Stop' : 'Launch'} selected profile` : `${running ? 'Stop' : 'Launch'} ${profile.name}`} disabled={busy} onClick={() => running ? void act('profile.stop', { id: profile.id }) : unlocked(profile, () => void act('profile.start', { id: profile.id }))}>
      {busy ? <Loader2 size={14} className="spin" /> : running ? <Square size={12} fill="currentColor" /> : profile.locked ? <Lock size={12} /> : <Play size={13} fill="currentColor" />}{busy ? stopping ? 'Stopping' : 'Starting' : running ? 'Stop' : 'Launch'}
    </button>;
  };
  const openEditor = (event: React.MouseEvent<HTMLElement>, profile: Profile, field: EditField) => {
    event.stopPropagation(); const bounds = event.currentTarget.getBoundingClientRect();
    const width = field === 'status' ? 220 : 300, height = field === 'proxy' ? 360 : field === 'status' ? 260 : 230;
    const target = { id: profile.id, field, x: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 12)), y: bounds.bottom + height + 8 > window.innerHeight ? Math.max(8, bounds.top - height - 4) : bounds.bottom + 4 };
    if (editor?.id === profile.id && editor.field === field) { setEditor(null); return; }
    unlocked(profile, () => setEditor(target));
  };
  const proxyChecking = (id: string) => pending.has(`proxy.check:${id}`) || ['checking', 'queued'].includes(data.proxies.find(p => p.id === id)?.lastCheck.status ?? '');
  const checkVisibleProxies = async () => { for (const id of [...new Set(rows.map(p => p.proxyId).filter(Boolean) as string[])]) if (!proxyChecking(id)) void act('proxy.check', { id }); };
  const cell = (profile: Profile, column: Column) => {
    if (column === 'status') return trash ? <StatusBadge name={profile.status} data={data} /> : <button className="cell-edit" aria-label={`Change status of ${profile.name}`} onClick={e => openEditor(e, profile, 'status')}>{profile.status ? <StatusBadge name={profile.status} data={data} /> : <span className="no-status">No status</span>}</button>;
    if (column === 'notes' && !trash) { const line = noteLine(profile.notes); return <button className={`cell-edit note-chip ${line ? 'has-note' : ''}`} style={{ '--note-color': profile.noteColor || '#3b82f6' } as React.CSSProperties} title={profile.notes || 'Add a note'} aria-label={`Edit notes for ${profile.name}`} onClick={e => openEditor(e, profile, 'notes')}>{line || <span className="placeholder-link">notes</span>}</button>; }
    if (column === 'tags' && !trash) return <button className="cell-edit" aria-label={`Edit tags for ${profile.name}`} onClick={e => openEditor(e, profile, 'tags')}>{profile.tags.length ? <span className="cell-tags">{profile.tags.slice(0, 3).map(tag => <span className="tag" key={tag}>{tag}</span>)}{profile.tags.length > 3 && <span className="cell-muted">+{profile.tags.length - 3}</span>}</span> : <span className="placeholder-link">tags</span>}</button>;
    if (column === 'proxy' && !trash) {
      const assigned = data.proxies.find(item => item.id === profile.proxyId);
      if (!assigned) return <button className="cell-edit proxy-cell-direct" aria-label={`Choose proxy for ${profile.name}`} onClick={e => openEditor(e, profile, 'proxy')}><Globe2 size={13} /><span className="placeholder-link">Direct</span></button>;
      const check = checkLabel(assigned.lastCheck), checking = proxyChecking(assigned.id);
      return <div className="proxy-cell">
        <button className="cell-edit proxy-cell-name" title={`${assigned.protocol.toUpperCase()} · ${assigned.host}:${assigned.port}`} aria-label={`Change proxy for ${profile.name}`} onClick={e => openEditor(e, profile, 'proxy')}><ArrowLeftRight size={12} /><span>{assigned.name}</span></button>
        <div className="proxy-cell-sub">{assigned.lastCheck.countryCode && <em className="country-code" title={[assigned.lastCheck.city, assigned.lastCheck.region, assigned.lastCheck.country].filter(Boolean).join(', ')}>{assigned.lastCheck.countryCode}</em>}<span className={`proxy-check-text ${checking ? '' : check.tone}`} title={assigned.lastCheck.error || undefined}>{checking ? 'Checking…' : check.text}</span><button className="icon-button tiny" aria-label={`Check proxy ${assigned.name}`} title="Check proxy" disabled={checking} onClick={() => void act('proxy.check', { id: assigned.id })}>{checking ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />}</button></div>
      </div>;
    }
    if (column === 'folder') { const folder = data.folders?.find(f => f.name === profile.group); return profile.group ? <span className="cell-text">{folder?.icon ?? '📁'} {profile.group}</span> : <span className="cell-muted">—</span>; }
    if (column === 'tags') return profile.tags.length ? <span className="cell-tags">{profile.tags.slice(0, 3).map(tag => <span className="tag" key={tag}>{tag}</span>)}{profile.tags.length > 3 && <span className="cell-muted">+{profile.tags.length - 3}</span>}</span> : <span className="cell-muted">—</span>;
    if (column === 'proxy') { const assigned = data.proxies.find(item => item.id === profile.proxyId); return <div className="profile-row-proxy">{assigned ? <><Network size={13} /><div><strong>{assigned.name}</strong><span>{assigned.protocol.toUpperCase()}{assigned.lastCheck.status === 'healthy' && assigned.lastCheck.countryCode ? ` · ${assigned.lastCheck.countryCode}` : assigned.lastCheck.status === 'error' ? ' · failing' : ''}</span></div></> : <><Globe2 size={14} /><span>Direct</span></>}</div>; }
    if (column === 'lastOpened') return <span className="profile-row-date">{age(trash ? profile.deletedAt : profile.lastOpenedAt)}</span>;
    if (column === 'created') return <span className="profile-row-date">{new Date(profile.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' })}</span>;
    return <span className="cell-notes" title={profile.notes}>{profile.notes.replace(/[#*_>`-]/g, '').slice(0, 80) || '—'}</span>;
  };
  const menuProfile = all.find(profile => profile.id === menu?.id);
  const folderTitle = groupFilter === NO_FOLDER ? 'No folder' : groupFilter;
  return <div className={`profile-workbench ${trash ? 'trash-workbench' : ''} ${foldersOpen && !trash ? 'with-folders' : ''}`}>
    {foldersOpen && !trash && <FolderPanel data={data} active={groupFilter} setActive={setGroupFilter} act={act} edit={folder => setModal({ type: 'folder', folder })} remove={folder => setModal({ type: 'folder-delete', folder })} />}
    <div className="profile-list-column">
      <div className="workspace-tabs" role="tablist" aria-label="Filter profiles">
        {!trash && <button className="icon-button" aria-label={foldersOpen ? 'Hide folders' : 'Show folders'} title={foldersOpen ? 'Hide folders' : 'Show folders'} onClick={() => setFoldersOpen(!foldersOpen)}>{foldersOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}</button>}
        <button role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>{trash ? 'Archived profiles' : folderTitle || 'All profiles'}<span>{all.length}</span></button>
        {!trash && <><button role="tab" aria-selected={tab === 'running'} className={tab === 'running' ? 'active' : ''} onClick={() => setTab('running')}>Running<span>{all.filter(profile => runtimes.get(profile.id)?.status === 'running').length}</span></button><button role="tab" aria-selected={tab === 'pinned'} className={tab === 'pinned' ? 'active' : ''} onClick={() => setTab('pinned')}>Pinned<span>{all.filter(p => p.pinned).length}</span></button><button role="tab" aria-selected={tab === 'cloud'} className={tab === 'cloud' ? 'active' : ''} onClick={() => setTab('cloud')}>Cloud enabled</button></>}
        <span className="flex-spacer" /><button className="icon-button" aria-label="Refresh workspace" onClick={() => void act('bootstrap')}><RefreshCw size={15} /></button>
      </div>
      <div className="profile-search-toolbar">
        <label className="search-box"><Search size={17} /><input ref={searchRef} aria-label="Search profiles, tags, or notes" placeholder="Search profiles, tags, notes or ID…" value={query} onChange={event => setQuery(event.target.value)} />{query && <button aria-label="Clear search" onClick={() => setQuery('')}><X size={14} /></button>}</label>
        <label className="select-shell status-filter"><select aria-label="Filter by status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="">All statuses</option>{(data.statuses ?? []).map(status => <option key={status.id} value={status.name}>{status.name}</option>)}</select><ChevronDown size={12} /></label>
        {!foldersOpen && !trash && <label className="select-shell"><Folder size={15} /><select aria-label="Filter by group" value={groupFilter} onChange={event => setGroupFilter(event.target.value)}><option value="">All folders</option><option value={NO_FOLDER}>No folder</option>{(data.folders ?? []).map(folder => <option key={folder.id} value={folder.name}>{folder.icon} {folder.name}</option>)}</select><ChevronDown size={12} /></label>}
        <div className="toolbar-popover-anchor" ref={popover ? popoverRef : undefined}>
          <button className={`button secondary small ${filtersActive ? 'has-count' : ''}`} aria-expanded={popover === 'filters'} onClick={() => setPopover(popover === 'filters' ? null : 'filters')}><SlidersHorizontal size={13} />Filters{filtersActive > 0 && <em>{filtersActive}</em>}</button>
          {!trash && <button className="icon-button" aria-label="Choose columns" title="Columns and sorting" aria-expanded={popover === 'columns'} onClick={() => setPopover(popover === 'columns' ? null : 'columns')}><Columns3 size={15} /></button>}
          {popover === 'filters' && <div className="toolbar-popover" role="dialog" aria-label="Profile filters">
            <label>Tag<select aria-label="Filter by tag" value={tagFilter} onChange={e => setTagFilter(e.target.value)}><option value="">Any tag</option>{tags.map(t => <option key={t}>{t}</option>)}</select></label>
            <label>Profile type<select aria-label="Filter by profile type" value={platformFilter} onChange={e => setPlatformFilter(e.target.value)}><option value="">Any type</option>{Object.entries(PLATFORM_LABELS).filter(([k]) => k !== 'all').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label>Proxy<select aria-label="Filter by proxy" value={proxyFilter} onChange={e => setProxyFilter(e.target.value)}><option value="">Any connection</option><option value="any">Any proxy</option><option value="direct">Direct connection</option>{data.proxies.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            {filtersActive > 0 && <button className="text-button" onClick={() => { setTagFilter(''); setPlatformFilter(''); setProxyFilter(''); }}>Clear filters</button>}
          </div>}
          {popover === 'columns' && <div className="toolbar-popover" role="dialog" aria-label="Columns and sorting">
            <label>Sort by<select aria-label="Sort profiles" value={sort} onChange={e => setSort(e.target.value as Sort)}><option value="created">Newest first</option><option value="lastOpened">Last opened</option><option value="name">Name</option><option value="status">Status</option></select></label>
            <span className="popover-label">Columns</span>
            {(Object.keys(COLUMNS) as Column[]).map(column => <label key={column} className="inline-checkbox"><input type="checkbox" checked={columns.includes(column)} onChange={e => setColumns(current => e.target.checked ? (Object.keys(COLUMNS) as Column[]).filter(c => c === column || current.includes(c)) : current.filter(c => c !== column))} />{COLUMNS[column].label}</label>)}
            <button className="text-button" onClick={() => setColumns(DEFAULT_COLUMNS)}>Reset columns</button>
          </div>}
        </div>
      </div>
      {selected.size > 0 && <div className="bulk-bar"><span>{chosen.length} selected</span><button className="text-button" onClick={() => setSelected(new Set())}>Clear</button><span className="flex-spacer" />{trash ? <><button className="button secondary small" onClick={() => void act('profile.restore', { ids: chosen.map(profile => profile.id) }, 'Profiles restored')}><RotateCcw size={13} />Restore</button><button className="button danger small" onClick={() => purge(chosen.map(p => p.id))}><Trash2 size={13} />Delete permanently</button></> : <>
        <button className="button secondary small" onClick={async () => { for (const profile of chosen.filter(profile => !live(profile) && !profile.locked)) await act('profile.start', { id: profile.id }); }}><Play size={12} />Launch</button>
        <button className="button secondary small" onClick={async () => { for (const profile of chosen.filter(profile => runtimes.get(profile.id)?.status === 'running')) await act('profile.stop', { id: profile.id }); }}><Square size={11} />Stop</button>
        <button className="button secondary small" disabled={chosen.some(live)} onClick={() => setModal({ type: 'profile-bulk', ids: chosen.map(p => p.id) })}><Settings2 size={12} />Edit</button>
        <button className="button secondary small" onClick={() => setModal({ type: 'robot', ids: chosen.map(p => p.id) })}><Cookie size={12} />Cookie Robot</button>
        <button className="button secondary small" onClick={() => setModal({ type: 'scenario-run', ids: chosen.map(p => p.id) })}><Workflow size={12} />Run scenario</button>
        <button className="button secondary small" onClick={() => setModal({ type: 'move-folder', ids: chosen.map(p => p.id) })}><FolderInput size={12} />Folder</button>
        <button className="icon-button" aria-label={chosen.every(p => p.pinned) ? 'Unpin selected profiles' : 'Pin selected profiles'} title={chosen.every(p => p.pinned) ? 'Unpin' : 'Pin'} onClick={() => void act('profile.pin', { ids: chosen.map(p => p.id), pinned: !chosen.every(p => p.pinned) })}>{chosen.every(p => p.pinned) ? <PinOff size={15} /> : <Pin size={15} />}</button>
        <button className="icon-button" aria-label="Export selected profiles" title="Export configuration" onClick={() => void act('profile.export', { ids: chosen.map(profile => profile.id) })}><ArrowDownToLine size={15} /></button>
        <button className="icon-button danger-hover" aria-label="Archive selected profiles" disabled={chosen.some(live)} onClick={() => archive(chosen.map(profile => profile.id))}><Trash2 size={15} /></button>
      </>}</div>}
      <section className="profile-list" role="table" aria-label={trash ? 'Archived profiles' : 'Browser profiles'}>
        <div className="profile-list-head" role="row" style={grid}><span role="columnheader"><input type="checkbox" aria-label="Select all profiles" checked={rows.length > 0 && rows.every(profile => selected.has(profile.id))} onChange={() => setSelected(rows.every(profile => selected.has(profile.id)) ? new Set() : new Set(rows.map(profile => profile.id)))} /></span><span role="columnheader">Profile</span>{visibleColumns.map(c => <span key={c} role="columnheader" className={c === 'proxy' && !trash ? 'proxy-head' : undefined}>{trash && c === 'lastOpened' ? 'Archived' : COLUMNS[c].label}{c === 'proxy' && !trash && rows.some(p => p.proxyId) && <button className="icon-button tiny" aria-label="Check all proxies in this list" title="Check all proxies in this list" onClick={() => void checkVisibleProxies()}><RefreshCw size={11} /></button>}</span>)}<span className="profile-row-action" role="columnheader">Action</span></div>
        {rows.map(profile => { const info = runtimes.get(profile.id); return <div role="row" key={profile.id} data-testid={`profile-row-${profile.id}`} style={grid} className={`profile-row ${focus?.id === profile.id ? 'focused' : ''} ${selected.has(profile.id) ? 'row-selected' : ''}`}>
          <span role="cell"><input type="checkbox" aria-label={`Select ${profile.name}`} checked={selected.has(profile.id)} onChange={() => toggle(profile.id)} /></span>
          <div className="profile-identity" role="cell"><span className="profile-avatar" style={{ '--profile-color': profile.color } as React.CSSProperties}>{initials(profile.name)}</span><div className="profile-name-stack"><button className="profile-name" aria-label={profile.name} onClick={() => setFocusedId(profile.id)} onDoubleClick={() => !trash && unlocked(profile, () => setModal({ type: 'profile', profile }))}>{profile.pinned && <Pin size={11} className="row-pin" />}{profile.name}{profile.hasPassword && <LockKeyhole size={11} className="row-lock" aria-label={profile.locked ? 'Password protected, locked' : 'Password protected, unlocked'} />}</button><div className="profile-meta"><span>{PLATFORM_LABELS[profile.platform] ?? profile.platform}</span>{profile.fingerprint?.enabled && <span className="profile-fingerprint-indicator" title="Native fingerprint enabled"><ShieldCheck size={10} /></span>}{!visibleColumns.includes('tags') && profile.tags.slice(0, 2).map(tag => <span className="tag" key={tag}>{tag}</span>)}{profile.syncEnabled && <Cloud size={10} aria-label="Cloud sync" />}{info?.status === 'running' && <span className="inline-running">Running</span>}{info?.error && <span className="inline-attention">Needs attention</span>}</div></div></div>
          {visibleColumns.map(c => <div role="cell" key={c} className={`profile-cell cell-${c}`}>{cell(profile, c)}</div>)}
          <div role="cell" className="profile-row-actions">{trash ? <><button className="button secondary small" onClick={() => void act('profile.restore', { ids: [profile.id] }, 'Profile restored')}><RotateCcw size={13} />Restore</button><button className="icon-button danger-hover" aria-label={`Delete ${profile.name} permanently`} onClick={() => purge([profile.id])}><Trash2 size={14} /></button></> : <>{launch(profile)}<button className="icon-button" aria-label={`More actions for ${profile.name}`} aria-expanded={menu?.id === profile.id} onClick={event => { const bounds = event.currentTarget.getBoundingClientRect(); setMenu(menu?.id === profile.id ? null : { id: profile.id, x: Math.max(12, bounds.right - 220), y: Math.min(bounds.bottom + 6, window.innerHeight - 420) }); }}><Ellipsis size={18} /></button></>}</div>
        </div>; })}
        {!rows.length && <div className="profile-empty"><span className="empty-glyph">{trash ? <Trash2 size={28} /> : <Layers3 size={28} />}</span><h2>{query || groupFilter || tab !== 'all' || statusFilter || filtersActive ? 'No matching profiles' : trash ? 'Trash is empty' : 'Make room for your work'}</h2><p>{query || groupFilter || tab !== 'all' || statusFilter || filtersActive ? 'Try a different search, folder or filter.' : trash ? 'Archived profiles stay here until you restore or delete them.' : 'Create a profile with its own browsing session, proxy, and extensions.'}</p>{!trash && !query && !groupFilter && tab === 'all' && !statusFilter && !filtersActive && <button className="button primary" onClick={() => setModal({ type: 'profile' })}><Plus size={16} />Create your first profile</button>}</div>}
      </section>
      {!trash && <div className="quick-proxy-bar"><div className="quick-proxy-bar-label"><Network size={17} /><label htmlFor="profile-quick-proxy">Quick proxy</label><span>Paste once. Fill everything.</span></div><form onSubmit={event => { event.preventDefault(); openQuick(); }}><input id="profile-quick-proxy" aria-label="Quick proxy bar" type="password" autoComplete="off" placeholder="Paste a proxy address or a list" value={quick} onChange={event => setQuick(event.target.value)} onPaste={event => { const value = event.clipboardData.getData('text'); if (value.split(/\r?\n/).filter(line => line.trim()).length > 1) { event.preventDefault(); openQuick(value); } }} /><button className="button secondary" type="submit"><Plus size={15} />Add proxy</button></form></div>}
      <div className="profile-list-foot"><span>{rows.length} {rows.length === 1 ? 'profile' : 'profiles'}{folderTitle && ` in ${folderTitle}`}</span><span><ShieldCheck size={12} />Independent sessions</span></div>
    </div>
    <aside className="profile-inspector" aria-label="Selected profile details">
      {focus ? <>
        <div className="inspector-eyebrow">{trash ? 'Archived profile' : 'Selected profile'}{!trash && <button className="icon-button" disabled={live(focus)} aria-label={`Edit ${focus.name}`} onClick={() => unlocked(focus, () => setModal({ type: 'profile', profile: focus }))}><Settings2 size={15} /></button>}</div>
        <div className="inspector-title"><span className="profile-avatar" style={{ '--profile-color': focus.color } as React.CSSProperties}>{initials(focus.name)}</span><div><h2>{focus.name}</h2><span>{focus.group || 'No folder'}</span></div></div>
        <div className="inspector-session"><span className={`status-dot ${runtime?.status === 'running' ? 'green' : runtime?.error ? 'red' : ''}`} />{runtime?.error ? 'Session needs attention' : runtime?.status === 'running' ? 'Browser is running' : focus.locked ? 'Locked with a password' : 'Ready to launch'}</div>
        {runtime?.error && <div className="inspector-error">{runtime.error}</div>}
        {!trash && launch(focus, true)}
        <div className="inspector-section"><div className="inspector-section-heading">Configuration</div><dl><div><dt><Globe2 size={14} />Browser</dt><dd>{focus.fingerprint?.enabled ? 'Orbis native' : 'Standard Chromium'}</dd></div><div><dt><Network size={14} />Proxy</dt><dd>{proxy ? proxy.name : 'Direct connection'}</dd></div><div><dt><Puzzle size={14} />Extensions</dt><dd>{extensions.length ? `${extensions.length} enabled` : 'None'}</dd></div><div><dt>{focus.syncEnabled ? <Cloud size={14} /> : <HardDrive size={14} />}Storage</dt><dd>{focus.syncEnabled ? synced(focus, runtime) ? 'Cloud · synced' : 'Cloud · pending' : 'Local'}</dd></div><div><dt>Status</dt><dd>{focus.status ? <StatusBadge name={focus.status} data={data} /> : 'Not set'}</dd></div><div><dt>Language</dt><dd>{runtime?.environment?.language || (focus.fingerprint?.enabled && focus.fingerprint.languageMode === 'auto' ? 'Auto on launch' : focus.locale)}</dd></div><div><dt>Time zone</dt><dd>{runtime?.environment?.timezone || (focus.fingerprint?.enabled && focus.fingerprint.timezoneMode === 'auto' ? 'Auto on launch' : focus.timezone.replaceAll('_', ' '))}</dd></div></dl></div>
        {extensions.length > 0 && <div className="inspector-section"><div className="inspector-section-heading">Extensions</div>{extensions.map(extension => <div className="inspector-extension" key={extension.id}><Puzzle size={14} /><span>{extension.name}</span><small>{extension.version}</small></div>)}</div>}
        {focus.tags.length > 0 && <div className="inspector-section"><div className="inspector-section-heading">Tags</div><div className="inspector-tags">{focus.tags.map(tag => <span key={tag}>{tag}</span>)}</div></div>}
        {focus.notes && <div className="inspector-section"><div className="inspector-section-heading">Notes</div><RichNote text={focus.notes} format={focus.notesFormat} color={focus.noteColor} style={focus.noteStyle} /></div>}
        <div className="inspector-section"><div className="inspector-section-heading">Profile ID<button className="icon-button" aria-label="Copy profile ID" onClick={() => { void copyText(focus.id).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {}); }}>{copied ? <Check size={13} /> : <Copy size={13} />}</button></div><code className="inspector-id">{focus.id}</code></div>
        {!trash && <button className="button secondary inspector-sync" onClick={() => setModal({ type: 'history', profile: focus })}><History size={14} />History</button>}
        {!trash && focus.syncEnabled && <button className="button secondary inspector-sync" disabled={live(focus) || pending.has(`sync.push:${focus.id}`)} onClick={() => void act('sync.push', { id: focus.id }, 'Profile synchronized')}><CloudUpload size={14} />Sync profile</button>}
      </> : <div className="inspector-empty"><Layers3 size={25} /><h3>A space of its own</h3><p>Select a profile to see its connection, extensions, and session details.</p><div className="inspector-empty-rule" /><button className="text-button" onClick={onProxies}><Network size={14} />Set up your proxy library</button></div>}
    </aside>
    {editor && (() => { const target = all.find(p => p.id === editor.id); return target ? <div ref={editorRef} className={`dropdown-menu inline-editor inline-editor-${editor.field}`} role="dialog" aria-label={`Edit ${editor.field} for ${target.name}`} style={{ left: editor.x, top: editor.y }}><InlineEditor profile={target} field={editor.field} data={data} act={act} running={live(target)} close={() => setEditor(null)} /></div> : null; })()}
    {menu && menuProfile && <div ref={menuRef} className="dropdown-menu profile-context-menu" role="menu" style={{ left: menu.x, top: Math.max(12, menu.y) }}>
      <button role="menuitem" disabled={live(menuProfile)} onClick={() => { setMenu(null); unlocked(menuProfile, () => setModal({ type: 'profile', profile: menuProfile })); }}><Settings2 size={14} />Edit profile</button>
      <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'profile-copy', profile: menuProfile }); }}><Copy size={14} />Copy profile</button>
      <button role="menuitem" onClick={() => { setMenu(null); void act('profile.pin', { ids: [menuProfile.id], pinned: !menuProfile.pinned }); }}>{menuProfile.pinned ? <PinOff size={14} /> : <Pin size={14} />}{menuProfile.pinned ? 'Unpin' : 'Pin on top'}</button>
      <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'move-folder', ids: [menuProfile.id] }); }}><FolderInput size={14} />Move to folder</button>
      <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'history', profile: menuProfile }); }}><History size={14} />History</button>
      <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'robot', ids: [menuProfile.id] }); }}><Cookie size={14} />Cookie Robot</button>
      <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'scenario-run', ids: [menuProfile.id] }); }}><Workflow size={14} />Run scenario</button>
      <div className="menu-divider" />
      {menuProfile.hasPassword ? <>
        {menuProfile.locked ? <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'password', profile: menuProfile, mode: 'unlock' }); }}><Unlock size={14} />Unlock</button> : <button role="menuitem" onClick={() => { setMenu(null); void act('profile.lock', { id: menuProfile.id }, 'Profile locked'); }}><Lock size={14} />Lock now</button>}
        <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'password', profile: menuProfile, mode: 'set' }); }}><LockKeyhole size={14} />Change password</button>
        <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'password', profile: menuProfile, mode: 'remove' }); }}><LockKeyhole size={14} />Remove password</button>
      </> : <button role="menuitem" onClick={() => { setMenu(null); setModal({ type: 'password', profile: menuProfile, mode: 'set' }); }}><LockKeyhole size={14} />Set profile password</button>}
      <div className="menu-divider" />
      <button role="menuitem" onClick={() => { setMenu(null); void act('template.save', { profileId: menuProfile.id, name: menuProfile.name.slice(0, 100) }, 'Profile template saved'); }}><Layers3 size={14} />Save as template</button>
      <button role="menuitem" onClick={() => { setMenu(null); void act('profile.export', { ids: [menuProfile.id] }); }}><ArrowDownToLine size={14} />Export configuration</button>
      <div className="menu-divider" /><button role="menuitem" className="danger-text" disabled={live(menuProfile)} onClick={() => { setMenu(null); archive([menuProfile.id]); }}><Trash2 size={14} />Move to Trash</button>
    </div>}
  </div>;
}
