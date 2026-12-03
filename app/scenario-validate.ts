import { randomUUID } from 'node:crypto';
import { BLOCK_BY_TYPE, type Scenario, type ScenarioStep } from '../shared/scenario';

const VARIABLE = /^[A-Za-z_][\w.-]{0,40}$/;
function str(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error(`${label} must be text of at most ${max} characters`);
  return value;
}

/** Validates a scenario from the editor, an import or the API. Unknown blocks and fields are rejected. */
export function validateScenario(input: any, previous?: Scenario): Scenario {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A scenario must be an object');
  const name = str(input.name ?? previous?.name ?? '', 'Scenario name', 120).trim(); if (!name) throw new Error('Name the scenario');
  const description = str(input.description ?? previous?.description ?? '', 'Description', 2000);
  const rawVars = input.variables ?? previous?.variables ?? {};
  if (!rawVars || typeof rawVars !== 'object' || Array.isArray(rawVars) || Object.keys(rawVars).length > 100) throw new Error('Use at most 100 scenario variables');
  const variables: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawVars)) { if (!VARIABLE.test(key)) throw new Error(`“${key}” is not a valid variable name (letters, digits, _ . -)`); variables[key] = str(String(value ?? ''), `Variable ${key}`, 20000); }
  let count = 0; const ids = new Set<string>();
  const steps = (list: unknown, depth: number): ScenarioStep[] => {
    if (!Array.isArray(list)) throw new Error('Steps must be a list');
    if (depth > 8) throw new Error('Blocks can be nested at most 8 levels deep');
    return list.map((raw: any) => {
      if (++count > 3000) throw new Error('A scenario can have at most 3000 steps');
      if (!raw || typeof raw !== 'object') throw new Error('Invalid step');
      const def = BLOCK_BY_TYPE.get(raw.type); if (!def) throw new Error(`Unknown block “${String(raw.type).slice(0, 40)}”`);
      let id = typeof raw.id === 'string' && /^[\w-]{1,80}$/.test(raw.id) ? raw.id : randomUUID(); if (ids.has(id)) id = randomUUID(); ids.add(id);
      const params: ScenarioStep['params'] = {};
      for (const [key, value] of Object.entries(raw.params ?? {})) {
        const field = def.fields.find(f => f.key === key); if (!field) continue;
        if (field.kind === 'number') { const n = typeof value === 'number' ? value : Number(value); if (typeof value === 'string' && /\{\{/.test(value)) params[key] = str(value, field.label, 200); else if (!Number.isFinite(n)) throw new Error(`${def.label}: ${field.label} must be a number`); else params[key] = n; }
        else if (field.kind === 'boolean') params[key] = value === true || value === 'true';
        else if (field.kind === 'select') { const v = String(value); if (!field.options!.some(([o]) => o === v)) throw new Error(`${def.label}: choose a valid ${field.label.toLowerCase()}`); params[key] = v; }
        else if (field.kind === 'variable') { const v = String(value ?? '').trim(); if (v && !VARIABLE.test(v)) throw new Error(`${def.label}: “${v}” is not a valid variable name`); params[key] = v; }
        else params[key] = str(String(value ?? ''), `${def.label}: ${field.label}`, 20000);
      }
      const onError = raw.onError === undefined ? undefined : ['stop', 'continue', 'goto'].includes(raw.onError) ? raw.onError : (() => { throw new Error('On failure must be stop, continue or go to a step'); })();
      const retries = raw.retries === undefined ? undefined : Number(raw.retries);
      if (retries !== undefined && (!Number.isInteger(retries) || retries < 0 || retries > 10)) throw new Error('Retries must be between 0 and 10');
      const step: ScenarioStep = { id, type: def.type, params };
      if (onError && onError !== 'stop') step.onError = onError;
      if (onError === 'goto') step.gotoStep = str(raw.gotoStep ?? '', 'Go to step', 80);
      if (retries) step.retries = retries;
      if (raw.disabled === true) step.disabled = true;
      if (raw.note) step.note = str(raw.note, 'Step note', 500);
      if (def.container) step.children = steps(raw.children ?? [], depth + 1);
      if (def.container === 'if') step.elseChildren = steps(raw.elseChildren ?? [], depth + 1);
      return step;
    });
  };
  const created = new Date().toISOString();
  return { id: previous?.id ?? randomUUID(), name, description, variables, steps: steps(input.steps ?? previous?.steps ?? [], 0), createdAt: previous?.createdAt ?? created, updatedAt: created };
}
