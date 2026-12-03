import { useState, type ReactNode } from 'react';
import { AlertCircle, Bot, CheckCircle2, Cookie, ListChecks, Loader2, Play, Square, Trash2, Workflow, MousePointer2 } from 'lucide-react';
import type { AutomationJob, Profile, Snapshot } from '../../shared/types';
import { Field, Modal, Spinner, Toggle, type Action, type ModalKind } from '../App';

export type AutomationTab = 'scenarios' | 'synchronizer' | 'robot' | 'runs';
const POPULAR = ['https://www.google.com', 'https://www.youtube.com', 'https://www.wikipedia.org', 'https://www.amazon.com', 'https://www.reddit.com', 'https://www.bing.com', 'https://www.yahoo.com', 'https://www.ebay.com', 'https://www.cnn.com', 'https://www.weather.com'];
const time = (value?: string) => value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';

/** Picks profiles by name; used by Cookie Robot, scenarios and the synchronizer. */
export function ProfilePicker({ data, selected, setSelected, label = 'Profiles', single = false, filter }: { data: Snapshot; selected: string[]; setSelected(ids: string[]): void; label?: string; single?: boolean; filter?: (p: Profile) => boolean }) {
  const [query, setQuery] = useState('');
  const profiles = data.profiles.filter(p => !p.deletedAt && (!filter || filter(p)) && `${p.name} ${p.group} ${p.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  const running = new Set(data.runtime.filter(r => r.status === 'running').map(r => r.id));
  const toggle = (id: string) => setSelected(single ? [id] : selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]);
  return <div className="field"><span className="field-label">{label}{!single && selected.length > 0 && <i> · {selected.length} selected</i>}</span>
    <input aria-label={`Search ${label.toLowerCase()}`} placeholder="Search profiles…" value={query} onChange={e => setQuery(e.target.value)} />
    <div className="picker-list" role="listbox" aria-label={label} aria-multiselectable={!single}>
      {profiles.slice(0, 300).map(p => <label key={p.id} className={`picker-row ${selected.includes(p.id) ? 'selected' : ''}`}>
        <input type={single ? 'radio' : 'checkbox'} checked={selected.includes(p.id)} onChange={() => toggle(p.id)} aria-label={p.name} />
        <span className="picker-name">{p.name}</span>{p.group && <small>{p.group}</small>}{running.has(p.id) && <span className="picker-live">running</span>}{p.locked && <small>locked</small>}
      </label>)}
      {!profiles.length && <p className="editor-hint">No matching profiles.</p>}
    </div>
    {!single && profiles.length > 0 && <div className="picker-actions"><button type="button" className="text-button" onClick={() => setSelected([...new Set([...selected, ...profiles.map(p => p.id)])])}>Select all shown</button><button type="button" className="text-button" onClick={() => setSelected([])}>Clear</button></div>}
  </div>;
}

export function CookieRobotModal({ data, ids, act, close }: { data: Snapshot; ids: string[]; act: Action; close(): void }) {
  const [selected, setSelected] = useState(ids);
  const [urls, setUrls] = useState('');
  const [minSeconds, setMin] = useState(3), [maxSeconds, setMax] = useState(8);
  const [headless, setHeadless] = useState(false), [imageless, setImageless] = useState(true);
  const [busy, setBusy] = useState(false);
  const lines = urls.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try { let started = 0; for (const id of selected) if ((await act('robot.start', { id, urls: lines, minSeconds, maxSeconds, headless, imageless })).ok) started++; if (started) close(); }
    finally { setBusy(false); }
  };
  return <Modal title="Cookie Robot" subtitle="Visits sites in each profile’s own browser, with its proxy and fingerprint, so the sites set their cookies." close={close} wide>
    <form onSubmit={submit}><div className="modal-body">
      <ProfilePicker data={data} selected={selected} setSelected={setSelected} />
      <Field label="Sites to visit" required hint={<>One URL per line, visited in order. {lines.length > 0 && `${lines.length} sites.`} <button type="button" className="text-button" onClick={() => setUrls([...new Set([...lines, ...POPULAR])].join('\n'))}>Add popular sites</button></>}>
        <textarea className="mono" aria-label="Sites to visit" rows={7} value={urls} onChange={e => setUrls(e.target.value)} spellCheck={false} placeholder={'https://www.google.com\nhttps://www.youtube.com'} />
      </Field>
      <div className="form-grid"><Field label="Minimum seconds on each site"><input aria-label="Minimum seconds" type="number" min={0} max={300} value={minSeconds} onChange={e => setMin(+e.target.value)} /></Field><Field label="Maximum seconds on each site"><input aria-label="Maximum seconds" type="number" min={0} max={300} value={maxSeconds} onChange={e => setMax(+e.target.value)} /></Field></div>
      <Toggle label="Don’t load images" description="Faster and uses less proxy traffic. Fonts and video are skipped too." checked={imageless} onChange={setImageless} />
      <Toggle label="Run in the background (headless)" description="Applies to profiles that are not already open. Open profiles use a new tab." checked={headless} onChange={setHeadless} />
      <p className="editor-hint">Profiles that are closed are started for the run and stopped afterwards, which saves their cookies.</p>
    </div><div className="modal-footer"><span>{selected.length} profiles · {lines.length} sites</span><button type="button" className="button secondary" onClick={close}>Cancel</button><button className="button primary" disabled={busy || !selected.length || !lines.length || minSeconds > maxSeconds}>{busy ? <Spinner /> : <Play size={14} />}Start</button></div></form>
  </Modal>;
}

function JobStatus({ job }: { job: AutomationJob }) {
  if (job.status === 'running') return <span className="pill"><Loader2 size={12} className="spin" />Running · {job.done}/{job.total}</span>;
  if (job.status === 'done') return <span className="pill green"><CheckCircle2 size={12} />Finished</span>;
  if (job.status === 'stopped') return <span className="pill">Stopped</span>;
  return <span className="pill red" title={job.error}><AlertCircle size={12} />Failed</span>;
}

export function JobsPanel({ data, act, kind }: { data: Snapshot; act: Action; kind?: AutomationJob['kind'] }) {
  const jobs = (data.jobs ?? []).filter(j => !kind || j.kind === kind);
  const [open, setOpen] = useState<string | null>(null);
  const name = (id: string) => data.profiles.find(p => p.id === id)?.name ?? 'Deleted profile';
  return <section className="panel"><div className="section-heading"><div><h2>Runs</h2><p>Progress and logs of Cookie Robot and scenario runs since Orbis started.</p></div>{jobs.some(j => j.status !== 'running') && <button className="button secondary small" onClick={() => void act('job.clear')}><Trash2 size={13} />Clear finished</button>}</div>
    {jobs.length ? <div className="job-list">{jobs.map(job => <div key={job.id} className="job-row">
      <div className="job-main" onClick={() => setOpen(open === job.id ? null : job.id)} role="button" tabIndex={0} aria-expanded={open === job.id} onKeyDown={e => { if (e.key === 'Enter') setOpen(open === job.id ? null : job.id); }}>
        <span className="job-icon">{job.kind === 'cookie-robot' ? <Cookie size={15} /> : <Workflow size={15} />}</span>
        <div className="job-text"><strong>{job.name}</strong><small>{name(job.profileId)} · started {time(job.startedAt)}{job.finishedAt && ` · ended ${time(job.finishedAt)}`}{job.current && ` · ${job.current}`}</small>
          {job.status === 'running' && job.total > 0 && <div className="job-progress"><span style={{ width: `${Math.round(job.done / job.total * 100)}%` }} /></div>}</div>
        <JobStatus job={job} />
        {job.status === 'running' && <button className="button secondary small" onClick={e => { e.stopPropagation(); void act('job.stop', { id: job.id }); }}><Square size={11} />Stop</button>}
      </div>
      {open === job.id && <ol className="job-log" aria-label={`Log of ${job.name}`}>{job.log.map((line, i) => <li key={i} className={line.level}><time>{time(line.at)}</time><span>{line.message}</span></li>)}{!job.log.length && <li><span>No log entries yet.</span></li>}</ol>}
    </div>)}</div> : <p className="editor-hint panel-pad">No runs yet.</p>}
  </section>;
}

export function SynchronizerPanel({ data, act }: { data: Snapshot; act: Action }) {
  const state = data.synchronizer;
  const [master, setMaster] = useState<string[]>([]);
  const [followers, setFollowers] = useState<string[]>([]);
  const [arrange, setArrange] = useState(true);
  const [busy, setBusy] = useState(false);
  const name = (id: string | null) => data.profiles.find(p => p.id === id)?.name ?? 'Closed profile';
  if (state?.running) return <section className="panel"><div className="section-heading"><div><h2>Synchronizer is running</h2><p>Mouse, keyboard, scrolling, tabs and typed addresses in <strong>{name(state.masterId)}</strong> are repeated in {state.followerIds.length} {state.followerIds.length === 1 ? 'profile' : 'profiles'}.</p></div><span className="pill green"><span className="status-dot green" />{state.events} actions mirrored</span></div>
    <div className="settings-section-body"><div className="sync-roles"><div><small>Master</small><strong>{name(state.masterId)}</strong></div><div><small>Followers</small><strong>{state.followerIds.map(name).join(', ')}</strong></div></div>
      <div className="editor-inline-actions"><button className="button secondary" onClick={() => void act('synchronizer.arrange', {}, 'Windows arranged')}>Arrange windows</button><button className="button primary" onClick={() => void act('synchronizer.stop', {}, 'Synchronizer stopped')}><Square size={12} />Stop synchronizer</button></div></div></section>;
  const start = async () => { setBusy(true); try { await act('synchronizer.start', { masterId: master[0], followerIds: followers, arrange }, 'Synchronizer started'); } finally { setBusy(false); } };
  return <><div className="info-strip"><div className="info-strip-icon"><MousePointer2 size={22} /></div><div><strong>Do it once, in every profile.</strong><p>Work in the master window; clicks, typing, scrolling, new tabs and typed addresses are repeated in the follower windows at the same positions.</p></div></div>
    {state?.error && <div className="connection-banner error"><AlertCircle size={16} /><span>The last session stopped: {state.error}</span></div>}
    <section className="panel"><div className="settings-section-body sync-setup">
      <div className="form-grid"><ProfilePicker data={data} single label="Master profile" selected={master} setSelected={ids => { setMaster(ids); setFollowers(followers.filter(id => !ids.includes(id))); }} /><ProfilePicker data={data} label="Follower profiles" selected={followers} setSelected={setFollowers} filter={p => !master.includes(p.id)} /></div>
      <Toggle label="Arrange windows side by side" description="Gives every window the same size so positions match. Keep window sizes, zoom and open tabs the same while synchronizing." checked={arrange} onChange={setArrange} />
      <p className="editor-hint">Closed profiles are opened first. Clicks inside embedded frames (for example some captchas and payment forms) are not mirrored; complete those in each window.</p>
      <div className="editor-inline-actions"><button className="button primary" disabled={busy || !master.length || !followers.length} onClick={() => void start()}>{busy ? <Spinner /> : <Play size={14} />}Start synchronizer</button></div>
    </div></section></>;
}
export default function AutomationView({ data, act, setModal, tab, setTab, scenarios }: { data: Snapshot; act: Action; setModal(v: ModalKind): void; tab: AutomationTab; setTab(t: AutomationTab): void; scenarios?: ReactNode }) {
  const running = (data.jobs ?? []).filter(j => j.status === 'running').length;
  const tabs: Array<[AutomationTab, string, typeof Bot]> = [['scenarios', 'Scenarios', Workflow], ['synchronizer', 'Synchronizer', MousePointer2], ['robot', 'Cookie Robot', Cookie], ['runs', running ? `Runs (${running})` : 'Runs', ListChecks]];
  return <>
    <div className="modal-tabs page-tabs" role="tablist" aria-label="Automation tools">{tabs.map(([id, label, Icon]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}><Icon size={14} />{label}</button>)}</div>
    {tab === 'scenarios' && scenarios}
    {tab === 'synchronizer' && <SynchronizerPanel data={data} act={act} />}
    {tab === 'robot' && <><div className="info-strip"><div className="info-strip-icon"><Cookie size={22} /></div><div><strong>Warm up profiles with real browsing.</strong><p>Cookie Robot opens a list of sites in each selected profile — through its proxy and fingerprint — scrolls like a reader, and keeps the cookies the sites set.</p></div><button className="button primary" onClick={() => setModal({ type: 'robot', ids: [] })}><Play size={14} />Run Cookie Robot</button></div><JobsPanel data={data} act={act} kind="cookie-robot" /></>}
    {tab === 'runs' && <JobsPanel data={data} act={act} />}
  </>;
}
