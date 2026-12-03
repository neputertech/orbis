import { useEffect, useState, type FormEvent } from 'react';
import { Activity, Clock, Cloud, Cookie, Folder, FolderPlus, GripVertical, KeyRound, Lock, Pencil, Pin, PinOff, Play, Plus, Square, Trash2, Unlock, X } from 'lucide-react';
import { Field, Modal, Spinner, Toggle, type Action } from '../App';
import { STATUS_COLORS, type FolderRecord, type HistoryEntry, type LinkRecord, type LinkScope, type Profile, type Snapshot, type StatusColor } from '../../shared/types';

export const PLATFORM_LABELS: Record<string, string> = { all: 'All profiles', general: 'General', facebook: 'Facebook', google: 'Google', tiktok: 'TikTok', crypto: 'Crypto', onlyfans: 'OnlyFans', amazon: 'Amazon' };
const EMOJI = ['📁', '🚀', '💼', '🛒', '🎯', '🔥', '⭐', '💎', '🧪', '📣', '🌍', '🔒'];

export function StatusBadge({ name, data }: { name?: string; data: Snapshot }) {
  if (!name) return null;
  const color = STATUS_COLORS[(data.statuses?.find(s => s.name === name)?.color ?? 'blue') as StatusColor];
  return <span className="status-badge" style={{ '--status-color': color } as React.CSSProperties}><i />{name}</span>;
}

/** Folder sidebar (Dolphin-style): All profiles, pinned and ordered folders, drag to reorder. */
export function FolderPanel({ data, active, setActive, act, edit, remove }: { data: Snapshot; active: string; setActive(name: string): void; act: Action; edit(folder?: FolderRecord): void; remove(folder: FolderRecord): void }) {
  const [search, setSearch] = useState(''); const [dragging, setDragging] = useState<string | null>(null);
  const folders = data.folders ?? [], profiles = data.profiles.filter(p => !p.deletedAt);
  const visible = folders.filter(f => f.name.toLowerCase().includes(search.toLowerCase()));
  const drop = (target: string) => {
    if (!dragging || dragging === target) return;
    const ids = folders.map(f => f.id).filter(id => id !== dragging); ids.splice(ids.indexOf(target), 0, dragging);
    void act('folder.order', { ids }); setDragging(null);
  };
  return <aside className="folder-panel" aria-label="Folders">
    <div className="folder-panel-head"><span>Folders</span><button className="icon-button" aria-label="Create folder" title="Create folder" onClick={() => edit()}><FolderPlus size={15} /></button></div>
    {folders.length > 6 && <input className="folder-search" aria-label="Search folders" placeholder="Search folders" value={search} onChange={e => setSearch(e.target.value)} />}
    <button className={`folder-item ${active === '' ? 'active' : ''}`} onClick={() => setActive('')}><span className="folder-emoji">🗂️</span><span className="folder-name">All profiles</span><em>{profiles.length}</em></button>
    <button className={`folder-item ${active === '\u0000none' ? 'active' : ''}`} onClick={() => setActive('\u0000none')}><span className="folder-emoji">◻️</span><span className="folder-name">No folder</span><em>{profiles.filter(p => !p.group).length}</em></button>
    {visible.map(folder => <div key={folder.id} className={`folder-item-row ${dragging === folder.id ? 'dragging' : ''}`} draggable onDragStart={() => setDragging(folder.id)} onDragEnd={() => setDragging(null)} onDragOver={e => e.preventDefault()} onDrop={() => drop(folder.id)}>
      <button className={`folder-item ${active === folder.name ? 'active' : ''}`} onClick={() => setActive(folder.name)} onDoubleClick={() => edit(folder)}>
        <GripVertical size={11} className="folder-grip" /><span className="folder-emoji">{folder.icon || '📁'}</span><span className="folder-name">{folder.name}</span>{folder.pinned && <Pin size={10} className="folder-pin" />}<em>{profiles.filter(p => p.group === folder.name).length}</em>
      </button>
      <div className="folder-actions"><button className="icon-button" aria-label={`${folder.pinned ? 'Unpin' : 'Pin'} ${folder.name}`} onClick={() => void act('folder.save', { id: folder.id, pinned: !folder.pinned })}>{folder.pinned ? <PinOff size={12} /> : <Pin size={12} />}</button><button className="icon-button" aria-label={`Edit ${folder.name}`} onClick={() => edit(folder)}><Pencil size={12} /></button><button className="icon-button danger-hover" aria-label={`Delete ${folder.name}`} onClick={() => remove(folder)}><Trash2 size={12} /></button></div>
    </div>)}
    {!folders.length && <p className="folder-empty">Group profiles into folders. A profile belongs to one folder.</p>}
  </aside>;
}

export function FolderModal({ folder, act, close }: { folder?: FolderRecord; act: Action; close(): void }) {
  const [name, setName] = useState(folder?.name ?? ''), [icon, setIcon] = useState(folder?.icon ?? '📁'), [pinned, setPinned] = useState(folder?.pinned ?? false), [busy, setBusy] = useState(false);
  return <Modal title={folder ? 'Edit folder' : 'Create folder'} subtitle="Folders keep related profiles together." close={close}><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { if ((await act('folder.save', { ...(folder ? { id: folder.id } : {}), name, icon, pinned }, folder ? 'Folder updated' : 'Folder created')).ok) close(); } finally { setBusy(false); } }}><div className="modal-body">
    <Field label="Folder name" required><input aria-label="Folder name" value={name} maxLength={100} onChange={e => setName(e.target.value)} required placeholder="e.g. Client campaigns" /></Field>
    <Field label="Icon"><div className="emoji-picker">{EMOJI.map(value => <button type="button" key={value} aria-pressed={icon === value} onClick={() => setIcon(value)}>{value}</button>)}<input aria-label="Custom folder icon" value={icon} maxLength={8} onChange={e => setIcon(e.target.value)} /></div></Field>
    <Toggle label="Pin folder" description="Pinned folders stay at the top of the list." checked={pinned} onChange={setPinned} />
  </div><div className="modal-footer"><button type="button" className="button secondary" onClick={close}>Cancel</button><button className="button primary" disabled={busy || !name.trim()}>{busy && <Spinner />}{folder ? 'Save folder' : 'Create folder'}</button></div></form></Modal>;
}

export function DeleteFolderModal({ folder, count, act, close }: { folder: FolderRecord; count: number; act: Action; close(): void }) {
  const [busy, setBusy] = useState(false);
  const run = async (withProfiles: boolean) => { setBusy(true); try { if ((await act('folder.remove', { id: folder.id, withProfiles }, withProfiles ? 'Folder deleted and profiles moved to Trash' : 'Folder deleted')).ok) close(); } finally { setBusy(false); } };
  return <Modal title={`Delete “${folder.name}”?`} subtitle={`${count} profile${count === 1 ? '' : 's'} in this folder.`} close={close}><div className="modal-body"><p className="confirm-text">Delete only the folder and keep its profiles, or also move its profiles to Trash.</p></div><div className="modal-footer"><button className="button secondary" disabled={busy} onClick={close}>Cancel</button><button className="button secondary" disabled={busy} onClick={() => void run(false)}>Delete folder only</button><button className="button danger" disabled={busy || !count} onClick={() => void run(true)}>{busy && <Spinner />}Delete with profiles</button></div></Modal>;
}

export function MoveToFolderModal({ ids, data, act, close }: { ids: string[]; data: Snapshot; act: Action; close(): void }) {
  const folders = data.folders ?? []; const [target, setTarget] = useState(folders[0]?.id ?? ''), [busy, setBusy] = useState(false);
  return <Modal title="Move to folder" subtitle={`${ids.length} profile${ids.length === 1 ? '' : 's'}`} close={close}><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { const result = target ? await act('folder.attach', { id: target, profileIds: ids }, 'Moved to folder') : await act('folder.detach', { profileIds: ids }, 'Removed from folder'); if (result.ok) close(); } finally { setBusy(false); } }}><div className="modal-body">
    <Field label="Folder"><select aria-label="Target folder" value={target} onChange={e => setTarget(e.target.value)}><option value="">No folder</option>{folders.map(f => <option key={f.id} value={f.id}>{f.icon} {f.name}</option>)}</select></Field>
    {!folders.length && <p className="editor-hint">Create a folder from the folder panel first.</p>}
  </div><div className="modal-footer"><button type="button" className="button secondary" onClick={close}>Cancel</button><button className="button primary" disabled={busy}>{busy && <Spinner />}Move</button></div></form></Modal>;
}

export function PasswordModal({ profile, mode, act, close, then }: { profile: Profile; mode: 'set' | 'remove' | 'unlock'; act: Action; close(): void; then?(): void }) {
  const [current, setCurrent] = useState(''), [password, setPassword] = useState(''), [confirm, setConfirm] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const changing = mode === 'set' && profile.hasPassword;
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError('');
    if (mode === 'set' && password !== confirm) { setError('The passwords do not match.'); return; }
    setBusy(true);
    try {
      const result = mode === 'unlock' ? await act('profile.unlock', { id: profile.id, password: current }, 'Profile unlocked') : mode === 'remove' ? await act('profile.password.remove', { id: profile.id, current }, 'Profile password removed') : await act('profile.password.set', { id: profile.id, password, ...(changing ? { current } : {}) }, changing ? 'Profile password changed' : 'Profile password set');
      if (result.ok) { close(); then?.(); }
    } finally { setBusy(false); }
  };
  return <Modal title={mode === 'unlock' ? 'Unlock profile' : mode === 'remove' ? 'Remove profile password' : changing ? 'Change profile password' : 'Set profile password'} subtitle={profile.name} close={close}><form onSubmit={submit}><div className="modal-body">
    {mode === 'set' && !changing && <p className="editor-hint">A password is required to launch, edit, export cookies or delete this profile. It syncs with the profile. Orbis cannot recover a forgotten password. Three wrong attempts block the profile for one hour.</p>}
    {(mode !== 'set' || changing) && <Field label={mode === 'unlock' ? 'Password' : 'Current password'}><input aria-label="Current profile password" type="password" autoFocus value={current} onChange={e => setCurrent(e.target.value)} required autoComplete="off" /></Field>}
    {mode === 'set' && <div className="form-grid"><Field label="New password" hint="At least 6 characters."><input aria-label="New profile password" type="password" minLength={6} value={password} onChange={e => setPassword(e.target.value)} required autoComplete="new-password" /></Field><Field label="Confirm password"><input aria-label="Confirm profile password" type="password" value={confirm} onChange={e => setConfirm(e.target.value)} required autoComplete="new-password" /></Field></div>}
    {error && <div className="form-error" role="alert">{error}</div>}
  </div><div className="modal-footer"><button type="button" className="button secondary" onClick={close}>Cancel</button><button className={`button ${mode === 'remove' ? 'danger' : 'primary'}`} disabled={busy}>{busy && <Spinner />}{mode === 'unlock' ? <><Unlock size={14} />Unlock</> : mode === 'remove' ? 'Remove password' : <><Lock size={14} />Save password</>}</button></div></form></Modal>;
}

const HISTORY_ICONS: Record<string, typeof Activity> = { start: Play, stop: Square, cookies: Cookie, storage: Cookie, sync: Cloud, security: KeyRound, trash: Trash2, restore: Activity, create: Plus, update: Pencil };
const HISTORY_LABELS: Record<string, string> = { create: 'Created', update: 'Changes', start: 'Launches', stop: 'Sessions', cookies: 'Cookies', storage: 'Local storage', sync: 'Cloud sync', security: 'Password', trash: 'Trash', restore: 'Restore' };
export function HistoryModal({ profile, act, close }: { profile: Profile; act: Action; close(): void }) {
  const [state, setState] = useState<{ entries: HistoryEntry[]; totalSessionSeconds: number; launches: number } | null>(null), [filter, setFilter] = useState(''), [period, setPeriod] = useState(0);
  useEffect(() => { void act('profile.history', { id: profile.id }).then(result => { if (result.ok) setState(result.value); }); }, [profile.id]);
  const entries = (state?.entries ?? []).filter(e => (!filter || e.action === filter) && (!period || Date.now() - Date.parse(e.createdAt) < period * 86400000));
  const hours = Math.floor((state?.totalSessionSeconds ?? 0) / 3600), minutes = Math.round(((state?.totalSessionSeconds ?? 0) % 3600) / 60);
  return <Modal title="Profile history" subtitle={profile.name} close={close} wide><div className="modal-body">
    {!state ? <div className="loading"><Spinner /><span>Loading history…</span></div> : <>
      <div className="history-stats"><div><span>Work time</span><strong>{hours ? `${hours} h ${minutes} min` : `${minutes} min`}</strong></div><div><span>Launches</span><strong>{state.launches}</strong></div><div><span>Status</span><strong>{profile.status || 'Not set'}</strong></div><div><span>Created</span><strong>{new Date(profile.createdAt).toLocaleDateString()}</strong></div></div>
      <div className="history-filters"><select aria-label="Filter history by action" value={filter} onChange={e => setFilter(e.target.value)}><option value="">All actions</option>{Object.entries(HISTORY_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><select aria-label="Filter history by period" value={period} onChange={e => setPeriod(+e.target.value)}><option value={0}>All time</option><option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select></div>
      {entries.length ? <ol className="history-list">{entries.map(entry => { const Icon = HISTORY_ICONS[entry.action] ?? Clock; return <li key={entry.id}><span className="history-icon"><Icon size={13} /></span><div><strong>{entry.message}</strong><time>{new Date(entry.createdAt).toLocaleString()}</time></div></li>; })}</ol> : <p className="editor-hint">No matching events.</p>}
    </>}
  </div></Modal>;
}

export function StatusManager({ data, act }: { data: Snapshot; act: Action }) {
  const [name, setName] = useState(''), [color, setColor] = useState<StatusColor>('blue'), [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const statuses = data.statuses ?? [];
  const rename = async () => { if (editing && editing.name.trim()) { if ((await act('status.save', { id: editing.id, name: editing.name.trim() }, 'Status renamed')).ok) setEditing(null); } };
  return <section className="panel"><div className="section-heading"><div><h2>Statuses<span>{statuses.length}</span></h2><p>Track where each profile is in your workflow.</p></div></div><div className="settings-section-body">
    <div className="status-list">{statuses.map(s => <div key={s.id} className="status-row">{editing?.id === s.id ? <input aria-label={`Rename ${s.name}`} autoFocus value={editing.name} maxLength={60} onChange={e => setEditing({ id: s.id, name: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void rename(); } if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); } }} onBlur={() => void rename()} /> : <StatusBadge name={s.name} data={data} />}<div className="status-colors">{(Object.keys(STATUS_COLORS) as StatusColor[]).map(c => <button key={c} aria-label={`${s.name} color ${c}`} aria-pressed={s.color === c} style={{ background: STATUS_COLORS[c] }} onClick={() => void act('status.save', { id: s.id, color: c })} />)}</div><span className="count-tag">{data.profiles.filter(p => !p.deletedAt && p.status === s.name).length}</span><button className="icon-button" aria-label={`Rename ${s.name}`} onClick={() => setEditing({ id: s.id, name: s.name })}><Pencil size={13} /></button><button className="icon-button danger-hover" aria-label={`Delete ${s.name}`} onClick={() => void act('status.remove', { id: s.id }, 'Status deleted')}><X size={14} /></button></div>)}</div>
    <form className="inline-add" onSubmit={async e => { e.preventDefault(); if ((await act('status.save', { name, color }, 'Status added')).ok) setName(''); }}><input aria-label="New status name" placeholder="New status" value={name} maxLength={60} onChange={e => setName(e.target.value)} /><div className="status-colors">{(Object.keys(STATUS_COLORS) as StatusColor[]).map(c => <button type="button" key={c} aria-label={`New status color ${c}`} aria-pressed={color === c} style={{ background: STATUS_COLORS[c] }} onClick={() => setColor(c)} />)}</div><button className="button secondary small" disabled={!name.trim()}><Plus size={13} />Add</button></form>
  </div></section>;
}

const SCOPES: LinkScope[] = ['all', 'general', 'facebook', 'google', 'tiktok', 'crypto', 'onlyfans', 'amazon'];
export function LinkManager({ kind, data, act }: { kind: 'homepage' | 'bookmark'; data: Snapshot; act: Action }) {
  const links: LinkRecord[] = (kind === 'homepage' ? data.homepages : data.globalBookmarks) ?? [];
  const [text, setText] = useState(''), [scope, setScope] = useState<LinkScope>('all'), [busy, setBusy] = useState(false);
  return <section className="panel"><div className="section-heading"><div><h2>{kind === 'homepage' ? 'Start pages' : 'Bookmarks'}<span>{links.length}</span></h2><p>{kind === 'homepage' ? 'Opened by new profiles of the chosen type. Existing profiles keep their own start pages.' : 'Added to the bookmarks bar of matching profiles at launch.'}</p></div></div><div className="settings-section-body">
    {links.length > 0 && <div className="link-list">{links.map(l => <div key={l.id} className="link-row"><div><strong>{l.name}</strong><code>{l.url}</code></div><span className="pill">{l.scopes.map(s => PLATFORM_LABELS[s]).join(', ')}</span><button className="icon-button danger-hover" aria-label={`Remove ${l.name}`} onClick={() => void act(`${kind}.remove`, { ids: [l.id] })}><X size={14} /></button></div>)}</div>}
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); try { if ((await act(`${kind}.save`, { text, scopes: [scope] }, kind === 'homepage' ? 'Start pages added' : 'Bookmarks added')).ok) setText(''); } finally { setBusy(false); } }}>
      <Field label={`Add ${kind === 'homepage' ? 'start pages' : 'bookmarks'}`} hint="One per line: NAME::LINK, for example Google::google.com"><textarea aria-label={`New ${kind}s`} rows={2} value={text} onChange={e => setText(e.target.value)} placeholder="Google::google.com" /></Field>
      <div className="inline-add"><select aria-label={`${kind} profile type`} value={scope} onChange={e => setScope(e.target.value as LinkScope)}>{SCOPES.map(s => <option key={s} value={s}>{PLATFORM_LABELS[s]}</option>)}</select><button className="button secondary small" disabled={busy || !text.trim()}>{busy ? <Spinner /> : <Plus size={13} />}Add</button></div>
    </form>
  </div></section>;
}

export function BehaviorSettings({ data, act }: { data: Snapshot; act: Action }) {
  const behavior = data.settings.browserBehavior ?? { disableImages: false, disableVideo: false, keepOpenOnLastTab: false, launchOneByOne: false, hardwareAcceleration: true };
  const set = (key: keyof typeof behavior, value: boolean) => void act('settings.save', { browserBehavior: { [key]: value } });
  return <section className="panel"><div className="section-heading"><div><h2>Browser profiles</h2><p>Applied to every profile at its next launch.</p></div></div><div className="settings-section-body">
    <Toggle label="Disable image loading" description="Saves proxy traffic. Pages show no images." checked={behavior.disableImages} onChange={v => set('disableImages', v)} />
    <Toggle label="Disable video loading" description="Blocks video and audio downloads to save traffic." checked={behavior.disableVideo} onChange={v => set('disableVideo', v)} />
    <Toggle label="Keep the profile open when the last tab closes" description="Opens a blank tab instead; end the session with Stop." checked={behavior.keepOpenOnLastTab} onChange={v => set('keepOpenOnLastTab', v)} />
    <Toggle label="Launch profiles one by one" description="Queues launches so only one profile starts at a time." checked={behavior.launchOneByOne} onChange={v => set('launchOneByOne', v)} />
    <Toggle label="Use hardware acceleration" description="Turn off if browser windows render incorrectly on this computer." checked={behavior.hardwareAcceleration} onChange={v => set('hardwareAcceleration', v)} />
    <div className="form-divider" />
    <Field label="Trash" hint="Profiles left in Trash longer than this are deleted permanently, including their browser data."><select aria-label="Trash retention" value={data.settings.trashRetentionHours ?? 0} onChange={e => void act('settings.save', { trashRetentionHours: +e.target.value }, 'Trash setting saved')}><option value={0}>Keep until I delete them</option><option value={48}>Delete after 48 hours</option><option value={168}>Delete after 7 days</option><option value={720}>Delete after 30 days</option></select></Field>
  </div></section>;
}
