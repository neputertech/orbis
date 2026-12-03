import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Copy, CopyPlus, Download, EyeOff, FolderOpen, Pencil, Play, Plus, Search, Trash2, Upload, Workflow, X } from 'lucide-react';
import type { Snapshot } from '../../shared/types';
import { BLOCK_BY_TYPE, BLOCK_GROUPS, BLOCKS, describeStep, fieldActive, newStep, SYSTEM_VARIABLES, type FieldDef, type Scenario, type ScenarioStep } from '../../shared/scenario';
import { Field, Modal, Spinner, Toggle, type Action, type ModalKind } from '../App';
import { ProfilePicker } from './Automation';

const uid = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
type Branch = 'children' | 'elseChildren';
interface Target { parentId: string | null; branch: Branch }

// ---- Immutable tree helpers ----
function mapSteps(steps: ScenarioStep[], fn: (s: ScenarioStep) => ScenarioStep): ScenarioStep[] {
  return steps.map(s => { const next = fn(s); return { ...next, ...(next.children ? { children: mapSteps(next.children, fn) } : {}), ...(next.elseChildren ? { elseChildren: mapSteps(next.elseChildren, fn) } : {}) }; });
}
function findStep(steps: ScenarioStep[], id: string): ScenarioStep | undefined {
  for (const s of steps) { if (s.id === id) return s; const inner = findStep(s.children ?? [], id) ?? findStep(s.elseChildren ?? [], id); if (inner) return inner; }
}
/** Applies fn to the list that holds `id` (or the target container list). */
function editList(steps: ScenarioStep[], match: (list: ScenarioStep[], parent: ScenarioStep | null, branch: Branch | null) => boolean, fn: (list: ScenarioStep[]) => ScenarioStep[], parent: ScenarioStep | null = null, branch: Branch | null = null): ScenarioStep[] {
  if (match(steps, parent, branch)) return fn(steps);
  return steps.map(s => ({ ...s, ...(s.children ? { children: editList(s.children, match, fn, s, 'children') } : {}), ...(s.elseChildren ? { elseChildren: editList(s.elseChildren, match, fn, s, 'elseChildren') } : {}) }));
}
const holds = (id: string) => (list: ScenarioStep[]) => list.some(s => s.id === id);
const isTarget = (t: Target) => (_list: ScenarioStep[], parent: ScenarioStep | null, branch: Branch | null) => t.parentId === null ? parent === null : parent?.id === t.parentId && branch === t.branch;
const fresh = (s: ScenarioStep): ScenarioStep => ({ ...s, id: uid(), ...(s.children ? { children: s.children.map(fresh) } : {}), ...(s.elseChildren ? { elseChildren: s.elseChildren.map(fresh) } : {}) });
function siblings(steps: ScenarioStep[], id: string): ScenarioStep[] { if (steps.some(s => s.id === id)) return steps; for (const s of steps) { const r = siblings(s.children ?? [], id); if (r.length) return r; const e = siblings(s.elseChildren ?? [], id); if (e.length) return e; } return []; }
function countSteps(steps: ScenarioStep[]): number { return steps.reduce((n, s) => n + 1 + countSteps(s.children ?? []) + countSteps(s.elseChildren ?? []), 0); }

const GROUP_TONE: Record<string, string> = { Navigation: 'blue', Mouse: 'violet', Keyboard: 'violet', Waiting: 'amber', Data: 'green', 'Files & web': 'green', Logic: 'red', Profile: 'blue' };

function FieldInput({ field, value, onChange, variables }: { field: FieldDef; value: unknown; onChange(v: string | number | boolean): void; variables: string[] }) {
  if (field.kind === 'boolean') return <Toggle label={field.label} checked={value === true || value === 'true'} onChange={onChange} />;
  const id = `field-${field.key}`;
  const input = field.kind === 'select' ? <select aria-label={field.label} value={String(value ?? field.default ?? '')} onChange={e => onChange(e.target.value)}>{field.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    : field.kind === 'textarea' || field.kind === 'code' ? <textarea aria-label={field.label} className={field.kind === 'code' ? 'mono' : ''} rows={field.kind === 'code' ? 6 : 3} value={String(value ?? '')} placeholder={field.placeholder} spellCheck={false} onChange={e => onChange(e.target.value)} />
    : field.kind === 'number' ? <input aria-label={field.label} type="text" inputMode="numeric" value={String(value ?? '')} onChange={e => onChange(/^-?\d+(\.\d+)?$/.test(e.target.value) ? Number(e.target.value) : e.target.value)} />
    : <><input aria-label={field.label} list={field.kind === 'variable' ? `${id}-vars` : undefined} value={String(value ?? '')} placeholder={field.placeholder ?? (field.kind === 'variable' ? 'variable_name' : '')} spellCheck={false} onChange={e => onChange(e.target.value)} />{field.kind === 'variable' && <datalist id={`${id}-vars`}>{variables.map(v => <option key={v} value={v} />)}</datalist>}</>;
  return <Field label={field.label} required={field.required} hint={field.hint}>{input}</Field>;
}

function StepRow({ step, index, state }: { step: ScenarioStep; index: string; state: EditorState }) {
  const def = BLOCK_BY_TYPE.get(step.type); const selected = state.selected === step.id;
  const container = (branch: Branch, label: string) => <div className={`step-branch ${state.target.parentId === step.id && state.target.branch === branch ? 'targeted' : ''}`}>
    <div className="step-branch-label" onClick={() => state.setTarget({ parentId: step.id, branch })}>{label}<button type="button" className="text-button" onClick={e => { e.stopPropagation(); state.setTarget({ parentId: step.id, branch }); state.setSelected(null); }}><Plus size={11} />Add here</button></div>
    {(step[branch] ?? []).map((child, i) => <StepRow key={child.id} step={child} index={`${index}.${i + 1 + (branch === 'elseChildren' ? (step.children ?? []).length : 0)}`} state={state} />)}
    {!(step[branch] ?? []).length && <div className="step-empty">Empty — choose “Add here”, then pick a block.</div>}
  </div>;
  return <div className={`step-node ${step.disabled ? 'disabled' : ''}`}>
    <div className={`step-row ${selected ? 'selected' : ''}`} role="button" tabIndex={0} aria-label={`Step ${index}: ${describeStep(step)}`} onClick={() => state.setSelected(step.id)} onKeyDown={e => { if (e.key === 'Enter') state.setSelected(step.id); if (e.key === 'Delete') state.remove(step.id); }}>
      <span className="step-index">{index}</span><span className={`step-dot ${GROUP_TONE[def?.group ?? 'Logic']}`} />
      <span className="step-text">{describeStep(step)}{step.note && <small>{step.note}</small>}</span>
      {step.disabled && <span className="step-badge"><EyeOff size={10} />off</span>}
      {step.onError === 'continue' && <span className="step-badge">continue on failure</span>}{step.onError === 'goto' && <span className="step-badge">jump on failure</span>}{!!step.retries && <span className="step-badge">retry ×{step.retries}</span>}
      <span className="step-actions"><button type="button" className="icon-button" aria-label="Move step up" onClick={e => { e.stopPropagation(); state.move(step.id, -1); }}><ArrowUp size={12} /></button><button type="button" className="icon-button" aria-label="Move step down" onClick={e => { e.stopPropagation(); state.move(step.id, 1); }}><ArrowDown size={12} /></button><button type="button" className="icon-button" aria-label="Duplicate step" onClick={e => { e.stopPropagation(); state.duplicate(step.id); }}><CopyPlus size={12} /></button><button type="button" className="icon-button danger-hover" aria-label="Delete step" onClick={e => { e.stopPropagation(); state.remove(step.id); }}><Trash2 size={12} /></button></span>
    </div>
    {def?.container && container('children', def.container === 'if' ? 'Then' : 'Repeat these steps')}
    {def?.container === 'if' && container('elseChildren', 'Otherwise')}
  </div>;
}
interface EditorState { selected: string | null; setSelected(id: string | null): void; target: Target; setTarget(t: Target): void; move(id: string, by: number): void; duplicate(id: string): void; remove(id: string): void }

export function ScenarioEditorModal({ scenario, act, close }: { scenario?: Scenario; act: Action; close(): void }) {
  const [name, setName] = useState(scenario?.name ?? 'New scenario');
  const [description, setDescription] = useState(scenario?.description ?? '');
  const [variables, setVariables] = useState<Array<[string, string]>>(Object.entries(scenario?.variables ?? {}));
  const [steps, setSteps] = useState<ScenarioStep[]>(scenario?.steps ?? []);
  const [selected, setSelected] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>({ parentId: null, branch: 'children' });
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const update = (next: ScenarioStep[]) => { setSteps(next); setDirty(true); };
  const step = selected ? findStep(steps, selected) : undefined;
  const def = step ? BLOCK_BY_TYPE.get(step.type) : undefined;
  const knownVariables = useMemo(() => { const out = new Set([...variables.map(([k]) => k).filter(Boolean), ...SYSTEM_VARIABLES]); const walk = (list: ScenarioStep[]) => list.forEach(s => { for (const f of BLOCK_BY_TYPE.get(s.type)?.fields ?? []) if (f.kind === 'variable' && s.params[f.key]) out.add(String(s.params[f.key])); walk(s.children ?? []); walk(s.elseChildren ?? []); }); walk(steps); return [...out]; }, [steps, variables]);
  const add = (type: string) => {
    const created = newStep(type, uid());
    const inTarget = selected && (target.parentId === null ? steps.some(s => s.id === selected) : (findStep(steps, target.parentId)?.[target.branch] ?? []).some(s => s.id === selected));
    update(inTarget ? editList(steps, holds(selected!), list => { const i = list.findIndex(s => s.id === selected); return [...list.slice(0, i + 1), created, ...list.slice(i + 1)]; }) : editList(steps, isTarget(target), list => [...list, created]));
    setSelected(created.id);
  };
  const state: EditorState = {
    selected, target, setTarget,
    setSelected: id => { setSelected(id); if (id) { const list = siblings(steps, id); const parent = list === steps ? null : (function find(all: ScenarioStep[]): Target | null { for (const s of all) { if (s.children === list) return { parentId: s.id, branch: 'children' }; if (s.elseChildren === list) return { parentId: s.id, branch: 'elseChildren' }; const r = find(s.children ?? []) ?? find(s.elseChildren ?? []); if (r) return r; } return null; })(steps); setTarget(parent ?? { parentId: null, branch: 'children' }); } },
    move: (id, by) => update(editList(steps, holds(id), list => { const i = list.findIndex(s => s.id === id), j = i + by; if (j < 0 || j >= list.length) return list; const next = [...list]; [next[i], next[j]] = [next[j], next[i]]; return next; })),
    duplicate: id => update(editList(steps, holds(id), list => { const i = list.findIndex(s => s.id === id); return [...list.slice(0, i + 1), fresh(list[i]), ...list.slice(i + 1)]; })),
    remove: id => { update(editList(steps, holds(id), list => list.filter(s => s.id !== id))); if (selected === id) setSelected(null); if (target.parentId === id) setTarget({ parentId: null, branch: 'children' }); },
  };
  const setStep = (changes: Partial<ScenarioStep>) => update(mapSteps(steps, s => s.id === selected ? { ...s, ...changes } : s));
  const setParam = (key: string, value: string | number | boolean) => step && setStep({ params: { ...step.params, [key]: value } });
  const save = async () => { setBusy(true); try { const result = await act('scenario.save', { ...(scenario ? { id: scenario.id } : {}), name, description, variables: Object.fromEntries(variables.filter(([k]) => k.trim())), steps }, 'Scenario saved'); if (result.ok) { setDirty(false); close(); } } finally { setBusy(false); } };
  const tryClose = () => { if (!dirty || confirm('Discard the unsaved changes to this scenario?')) close(); };
  const groups = BLOCK_GROUPS.map(group => [group, BLOCKS.filter(b => b.group === group && `${b.label} ${b.description}`.toLowerCase().includes(query.toLowerCase()))] as const).filter(([, blocks]) => blocks.length);
  const targetLabel = target.parentId ? `inside “${describeStep(findStep(steps, target.parentId) ?? newStep('log', 'x'))}”${target.branch === 'elseChildren' ? ' → Otherwise' : ''}` : 'the main list';
  return <Modal title={scenario ? 'Edit scenario' : 'New scenario'} subtitle={`${countSteps(steps)} steps`} close={tryClose} wide>
    <div className="scenario-editor">
      <aside className="scenario-palette" aria-label="Blocks">
        <div className="search-box small"><Search size={13} /><input aria-label="Search blocks" placeholder="Search blocks…" value={query} onChange={e => setQuery(e.target.value)} /></div>
        <p className="palette-target">Adds to {targetLabel}{selected ? ', after the selected step' : ''}.</p>
        {groups.map(([group, blocks]) => <div key={group} className="palette-group"><h4>{group}</h4>{blocks.map(b => <button key={b.type} type="button" title={b.description} onClick={() => add(b.type)}><span className={`step-dot ${GROUP_TONE[group]}`} />{b.label}</button>)}</div>)}
      </aside>
      <section className="scenario-canvas">
        <div className="form-grid"><Field label="Name" required><input aria-label="Scenario name" value={name} maxLength={120} onChange={e => { setName(e.target.value); setDirty(true); }} /></Field><Field label="Description"><input aria-label="Scenario description" value={description} maxLength={2000} onChange={e => { setDescription(e.target.value); setDirty(true); }} /></Field></div>
        <div className={`step-list ${target.parentId === null ? 'targeted' : ''}`} onClick={e => { if (e.target === e.currentTarget) { setSelected(null); setTarget({ parentId: null, branch: 'children' }); } }}>
          {steps.map((s, i) => <StepRow key={s.id} step={s} index={String(i + 1)} state={state} />)}
          {!steps.length && <div className="step-empty big"><Workflow size={22} /><p>Pick blocks on the left to build the scenario. Steps run from top to bottom.</p></div>}
        </div>
      </section>
      <aside className="scenario-props" aria-label="Step settings">
        {step && def ? <>
          <div className="props-heading"><h3>{def.label}</h3><button type="button" className="icon-button" aria-label="Close step settings" onClick={() => setSelected(null)}><X size={14} /></button></div>
          <p className="editor-hint">{def.description}</p>
          {def.fields.filter(f => fieldActive(f, step.params)).map(f => <FieldInput key={f.key} field={f} value={step.params[f.key]} variables={knownVariables} onChange={v => setParam(f.key, v)} />)}
          <div className="form-divider" />
          <Field label="If this step fails"><select aria-label="If this step fails" value={step.onError ?? 'stop'} onChange={e => setStep({ onError: e.target.value as any, ...(e.target.value !== 'goto' ? { gotoStep: undefined } : {}) })}><option value="stop">Stop the scenario</option><option value="continue">Continue with the next step</option><option value="goto">Jump to another step</option></select></Field>
          {step.onError === 'goto' && <Field label="Jump to"><select aria-label="Jump to step" value={step.gotoStep ?? ''} onChange={e => setStep({ gotoStep: e.target.value })}><option value="">Choose a step…</option>{siblings(steps, step.id).filter(s => s.id !== step.id).map(s => <option key={s.id} value={s.id}>{describeStep(s)}</option>)}</select></Field>}
          <Field label="Retries before failing"><input aria-label="Retries" type="number" min={0} max={10} value={step.retries ?? 0} onChange={e => setStep({ retries: Math.max(0, Math.min(10, +e.target.value)) })} /></Field>
          <Field label="Note"><input aria-label="Step note" value={step.note ?? ''} maxLength={500} onChange={e => setStep({ note: e.target.value || undefined })} /></Field>
          <Toggle label="Skip this step" checked={!!step.disabled} onChange={v => setStep({ disabled: v || undefined })} />
        </> : <>
          <div className="props-heading"><h3>Variables</h3></div>
          <p className="editor-hint">Default values, usable as <code>{'{{name}}'}</code> in any field. You can change them for each run. Built in: {SYSTEM_VARIABLES.map(v => <code key={v}>{`{{${v}}}`}</code>)}.</p>
          {variables.map(([k, v], i) => <div className="variable-row" key={i}><input aria-label="Variable name" placeholder="name" value={k} onChange={e => { const next = [...variables]; next[i] = [e.target.value, v]; setVariables(next); setDirty(true); }} /><input aria-label="Variable value" placeholder="value" value={v} onChange={e => { const next = [...variables]; next[i] = [k, e.target.value]; setVariables(next); setDirty(true); }} /><button type="button" className="icon-button" aria-label="Remove variable" onClick={() => { setVariables(variables.filter((_, j) => j !== i)); setDirty(true); }}><X size={13} /></button></div>)}
          <button type="button" className="button secondary small" onClick={() => setVariables([...variables, ['', '']])}><Plus size={12} />Add variable</button>
          <div className="form-divider" />
          <p className="editor-hint">Select a step to edit it. Files read and written by scenarios live in the scenario files folder.</p>
        </>}
      </aside>
    </div>
    <div className="modal-footer"><span>{dirty ? 'Unsaved changes' : 'Saved'}</span><button type="button" className="button secondary" onClick={tryClose}>Cancel</button><button type="button" className="button primary" disabled={busy || !name.trim()} onClick={() => void save()}>{busy && <Spinner />}Save scenario</button></div>
  </Modal>;
}

export function RunScenarioModal({ data, scenario, ids, act, close }: { data: Snapshot; scenario?: Scenario; ids: string[]; act: Action; close(): void }) {
  const [scenarioId, setScenarioId] = useState(scenario?.id ?? data.scenarios?.[0]?.id ?? '');
  const chosen = data.scenarios?.find(s => s.id === scenarioId);
  const [selected, setSelected] = useState(ids);
  const [headless, setHeadless] = useState(false), [imageless, setImageless] = useState(false), [keepOpen, setKeepOpen] = useState(false);
  const [concurrency, setConcurrency] = useState(3);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const run = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); try { if ((await act('scenario.run', { id: scenarioId, profileIds: selected, headless, imageless, keepOpen, concurrency, variables: { ...chosen?.variables, ...overrides } }, `Scenario started in ${selected.length} profile${selected.length === 1 ? '' : 's'}`)).ok) close(); } finally { setBusy(false); } };
  return <Modal title="Run scenario" subtitle={chosen ? chosen.name : 'Choose a scenario'} close={close} wide>
    <form onSubmit={run}><div className="modal-body">
      {!scenario && <Field label="Scenario" required><select aria-label="Scenario to run" value={scenarioId} onChange={e => { setScenarioId(e.target.value); setOverrides({}); }}>{!(data.scenarios ?? []).length && <option value="">No scenarios yet</option>}{(data.scenarios ?? []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
      <ProfilePicker data={data} selected={selected} setSelected={setSelected} />
      {chosen && Object.keys(chosen.variables).length > 0 && <div className="field"><span className="field-label">Variables for this run</span>{Object.entries(chosen.variables).map(([k, v]) => <div className="variable-row" key={k}><code>{k}</code><input aria-label={`Value of ${k}`} value={overrides[k] ?? v} onChange={e => setOverrides({ ...overrides, [k]: e.target.value })} /></div>)}</div>}
      <div className="form-grid"><Field label="Profiles at the same time"><input aria-label="Profiles at the same time" type="number" min={1} max={20} value={concurrency} onChange={e => setConcurrency(Math.max(1, Math.min(20, +e.target.value)))} /></Field><div /></div>
      <Toggle label="Run in the background (headless)" description="Applies to profiles that are not already open." checked={headless} onChange={setHeadless} />
      <Toggle label="Don’t load images" description="Applies to profiles that are not already open." checked={imageless} onChange={setImageless} />
      <Toggle label="Keep profiles open afterwards" description="Otherwise profiles opened for the run are closed (and saved) when it ends." checked={keepOpen} onChange={setKeepOpen} />
    </div><div className="modal-footer"><span>{selected.length} profiles</span><button type="button" className="button secondary" onClick={close}>Cancel</button><button className="button primary" disabled={busy || !chosen || !selected.length}>{busy ? <Spinner /> : <Play size={14} />}Run</button></div></form>
  </Modal>;
}

export function ScenariosPanel({ data, act, setModal }: { data: Snapshot; act: Action; setModal(v: ModalKind): void }) {
  const scenarios = data.scenarios ?? [];
  const running = (id: string) => (data.jobs ?? []).filter(j => j.scenarioId === id && j.status === 'running').length;
  return <>
    <div className="info-strip"><div className="info-strip-icon"><Workflow size={22} /></div><div><strong>Automate the routine, without code.</strong><p>Build a scenario from blocks — open pages, click, type like a person, read files, branch and repeat — then run it in as many profiles as you like.</p></div>
      <div className="editor-inline-actions"><button className="button secondary" onClick={() => void act('scenario.files')}><FolderOpen size={14} />Files folder</button><button className="button secondary" onClick={() => void act('scenario.import', undefined, 'Scenario imported')}><Upload size={14} />Import</button><button className="button primary" onClick={() => setModal({ type: 'scenario-edit' })}><Plus size={15} />New scenario</button></div></div>
    <section className="panel">{scenarios.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>SCENARIO</th><th>STEPS</th><th>UPDATED</th><th className="actions-th">ACTIONS</th></tr></thead><tbody>{scenarios.map(s => <tr key={s.id}>
      <td><button className="profile-name" onClick={() => setModal({ type: 'scenario-edit', scenario: s })}>{s.name}</button><div className="profile-meta">{s.description || `${Object.keys(s.variables).length} variables`}</div></td>
      <td><span className="count-tag">{countSteps(s.steps)}</span>{running(s.id) > 0 && <span className="pill green" style={{ marginLeft: 8 }}>{running(s.id)} running</span>}</td>
      <td>{new Date(s.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</td>
      <td><div className="table-row-buttons"><button className="button primary small" onClick={() => setModal({ type: 'scenario-run', scenario: s, ids: [] })}><Play size={12} />Run</button><button className="icon-button" aria-label={`Edit ${s.name}`} onClick={() => setModal({ type: 'scenario-edit', scenario: s })}><Pencil size={14} /></button><button className="icon-button" aria-label={`Duplicate ${s.name}`} onClick={() => void act('scenario.duplicate', { id: s.id }, 'Scenario duplicated')}><Copy size={14} /></button><button className="icon-button" aria-label={`Export ${s.name}`} onClick={() => void act('scenario.export', { id: s.id })}><Download size={14} /></button><button className="icon-button danger-hover" aria-label={`Delete ${s.name}`} onClick={() => setModal({ type: 'confirm', title: `Delete “${s.name}”?`, text: 'The scenario is removed from this workspace. Export it first if you may need it again.', actionLabel: 'Delete scenario', action: async () => { if ((await act('scenario.remove', { id: s.id }, 'Scenario deleted')).ok) setModal(null); } })}><Trash2 size={14} /></button></div></td>
    </tr>)}</tbody></table></div> : <div className="panel-pad empty-inline"><Workflow size={20} /><div><strong>No scenarios yet</strong><p className="editor-hint">Create one, or import a scenario file shared by a teammate.</p></div><ChevronRight size={14} /></div>}</section>
  </>;
}
