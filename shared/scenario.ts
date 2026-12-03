/** Scenario builder: block catalog shared by the editor (UI) and the runner (desktop service). */

export interface ScenarioStep {
  id: string; type: StepType; params: Record<string, string | number | boolean>;
  /** What happens when this step fails: stop the run (default), continue with the next step, or jump to a step in the same list. */
  onError?: 'stop' | 'continue' | 'goto'; gotoStep?: string; retries?: number;
  disabled?: boolean; note?: string;
  /** Loop and If bodies. */
  children?: ScenarioStep[]; elseChildren?: ScenarioStep[];
}
export interface Scenario { id: string; name: string; description: string; steps: ScenarioStep[]; variables: Record<string, string>; createdAt: string; updatedAt: string }

export type FieldKind = 'text' | 'textarea' | 'number' | 'select' | 'boolean' | 'variable' | 'code';
export interface FieldDef { key: string; label: string; kind: FieldKind; options?: Array<[string, string]>; default?: string | number | boolean; placeholder?: string; hint?: string; required?: boolean; showIf?: [string, string[]] }
export interface BlockDef { type: string; label: string; group: BlockGroup; description: string; fields: FieldDef[]; container?: 'body' | 'if' }
export type BlockGroup = 'Navigation' | 'Mouse' | 'Keyboard' | 'Waiting' | 'Data' | 'Files & web' | 'Logic' | 'Profile';
export const BLOCK_GROUPS: BlockGroup[] = ['Navigation', 'Mouse', 'Keyboard', 'Waiting', 'Data', 'Files & web', 'Logic', 'Profile'];

const target: FieldDef[] = [
  { key: 'by', label: 'Find element by', kind: 'select', options: [['css', 'CSS selector'], ['xpath', 'XPath'], ['text', 'Visible text'], ['coordinates', 'Coordinates']], default: 'css' },
  { key: 'selector', label: 'Element', kind: 'text', placeholder: '#login, //button[1] or Sign in', required: true, showIf: ['by', ['css', 'xpath', 'text']] },
  { key: 'x', label: 'X (pixels)', kind: 'number', default: 0, showIf: ['by', ['coordinates']] },
  { key: 'y', label: 'Y (pixels)', kind: 'number', default: 0, showIf: ['by', ['coordinates']] },
];
const element: FieldDef[] = [
  { key: 'by', label: 'Find element by', kind: 'select', options: [['css', 'CSS selector'], ['xpath', 'XPath'], ['text', 'Visible text']], default: 'css' },
  { key: 'selector', label: 'Element', kind: 'text', placeholder: '#login, //button[1] or Sign in', required: true },
];
const timeout: FieldDef = { key: 'timeout', label: 'Timeout (seconds)', kind: 'number', default: 30 };

export const BLOCKS: BlockDef[] = [
  // Navigation
  { type: 'open_url', label: 'Open URL', group: 'Navigation', description: 'Go to an address in the current tab.', fields: [{ key: 'url', label: 'URL', kind: 'text', required: true, placeholder: 'https://example.com' }, { key: 'waitUntil', label: 'Wait until', kind: 'select', options: [['load', 'Page loaded'], ['domcontentloaded', 'Document ready'], ['networkidle', 'Network idle']], default: 'load' }, timeout] },
  { type: 'new_tab', label: 'New tab', group: 'Navigation', description: 'Open a new tab and make it current.', fields: [{ key: 'url', label: 'URL (optional)', kind: 'text', placeholder: 'https://example.com' }] },
  { type: 'switch_tab', label: 'Switch tab', group: 'Navigation', description: 'Make another tab current, by its number or by part of its address.', fields: [{ key: 'mode', label: 'Choose tab by', kind: 'select', options: [['index', 'Number (1 = first)'], ['url', 'Address contains'], ['last', 'Last opened']], default: 'index' }, { key: 'index', label: 'Tab number', kind: 'number', default: 1, showIf: ['mode', ['index']] }, { key: 'url', label: 'Address contains', kind: 'text', showIf: ['mode', ['url']] }] },
  { type: 'close_tab', label: 'Close tab', group: 'Navigation', description: 'Close the current tab and return to the previous one.', fields: [] },
  { type: 'reload', label: 'Reload', group: 'Navigation', description: 'Reload the current page.', fields: [] },
  { type: 'go_back', label: 'Back', group: 'Navigation', description: 'Go back one page.', fields: [] },
  // Mouse
  { type: 'click', label: 'Click', group: 'Mouse', description: 'Move the mouse along a natural path and click.', fields: [...target, { key: 'button', label: 'Button', kind: 'select', options: [['left', 'Left'], ['right', 'Right'], ['middle', 'Middle']], default: 'left' }, { key: 'clicks', label: 'Clicks', kind: 'select', options: [['1', 'Single'], ['2', 'Double']], default: '1' }, timeout] },
  { type: 'hover', label: 'Hover', group: 'Mouse', description: 'Move the mouse over an element.', fields: [...element, timeout] },
  { type: 'scroll', label: 'Scroll', group: 'Mouse', description: 'Scroll with the mouse wheel like a reader.', fields: [{ key: 'mode', label: 'Scroll', kind: 'select', options: [['by', 'By an amount'], ['element', 'To an element'], ['bottom', 'To the bottom'], ['top', 'To the top']], default: 'by' }, { key: 'pixels', label: 'Pixels (negative scrolls up)', kind: 'number', default: 800, showIf: ['mode', ['by']] }, { key: 'by', label: 'Find element by', kind: 'select', options: [['css', 'CSS selector'], ['xpath', 'XPath'], ['text', 'Visible text']], default: 'css', showIf: ['mode', ['element']] }, { key: 'selector', label: 'Element', kind: 'text', showIf: ['mode', ['element']] }] },
  { type: 'select_option', label: 'Choose in list', group: 'Mouse', description: 'Choose an option of a drop-down (select) element by its value or label.', fields: [...element, { key: 'value', label: 'Option value or label', kind: 'text', required: true }, timeout] },
  { type: 'upload_file', label: 'Upload file', group: 'Mouse', description: 'Attach a file from the scenario files folder to a file input.', fields: [...element, { key: 'file', label: 'File name in the scenario files folder', kind: 'text', required: true, placeholder: 'photo.jpg' }, timeout] },
  // Keyboard
  { type: 'type_text', label: 'Type text', group: 'Keyboard', description: 'Type text key by key with human-like pauses.', fields: [{ key: 'target', label: 'Type into', kind: 'select', options: [['element', 'An element'], ['focused', 'The focused field']], default: 'element' }, { key: 'by', label: 'Find element by', kind: 'select', options: [['css', 'CSS selector'], ['xpath', 'XPath'], ['text', 'Visible text']], default: 'css', showIf: ['target', ['element']] }, { key: 'selector', label: 'Element', kind: 'text', showIf: ['target', ['element']] }, { key: 'text', label: 'Text', kind: 'textarea', required: true, hint: 'Use {{variable}} to insert values.' }, { key: 'clear', label: 'Clear the field first', kind: 'boolean', default: true, showIf: ['target', ['element']] }, { key: 'minDelay', label: 'Min pause between keys (ms)', kind: 'number', default: 60 }, { key: 'maxDelay', label: 'Max pause between keys (ms)', kind: 'number', default: 180 }, timeout] },
  { type: 'press_key', label: 'Press key', group: 'Keyboard', description: 'Press a key or a shortcut such as Enter, Tab, Escape or Control+A.', fields: [{ key: 'key', label: 'Key', kind: 'text', required: true, placeholder: 'Enter' }, { key: 'times', label: 'Times', kind: 'number', default: 1 }] },
  // Waiting
  { type: 'wait', label: 'Pause', group: 'Waiting', description: 'Wait a random time between a minimum and a maximum.', fields: [{ key: 'min', label: 'Minimum seconds', kind: 'number', default: 1 }, { key: 'max', label: 'Maximum seconds', kind: 'number', default: 3 }] },
  { type: 'wait_element', label: 'Wait for element', group: 'Waiting', description: 'Wait until an element appears, becomes visible or disappears.', fields: [...element, { key: 'state', label: 'Wait until it is', kind: 'select', options: [['visible', 'Visible'], ['attached', 'On the page'], ['hidden', 'Hidden or gone']], default: 'visible' }, timeout] },
  { type: 'wait_url', label: 'Wait for address', group: 'Waiting', description: 'Wait until the address contains some text.', fields: [{ key: 'contains', label: 'Address contains', kind: 'text', required: true }, timeout] },
  // Data
  { type: 'set_variable', label: 'Set variable', group: 'Data', description: 'Store a value (text, numbers and other {{variables}}).', fields: [{ key: 'variable', label: 'Variable', kind: 'variable', required: true }, { key: 'value', label: 'Value', kind: 'textarea' }, { key: 'mode', label: 'How', kind: 'select', options: [['set', 'Replace'], ['append', 'Append'], ['add', 'Add a number']], default: 'set' }] },
  { type: 'get_text', label: 'Get text', group: 'Data', description: 'Store the visible text of an element.', fields: [...element, { key: 'variable', label: 'Save to variable', kind: 'variable', required: true }, timeout] },
  { type: 'get_attribute', label: 'Get attribute', group: 'Data', description: 'Store an attribute (href, value, src…) of an element.', fields: [...element, { key: 'attribute', label: 'Attribute', kind: 'text', default: 'href', required: true }, { key: 'variable', label: 'Save to variable', kind: 'variable', required: true }, timeout] },
  { type: 'get_url', label: 'Get address', group: 'Data', description: 'Store the current page address.', fields: [{ key: 'variable', label: 'Save to variable', kind: 'variable', required: true }] },
  { type: 'random', label: 'Random value', group: 'Data', description: 'Generate a random number, name, email, password, text or a random line of a list.', fields: [{ key: 'kind', label: 'Kind', kind: 'select', options: [['number', 'Number'], ['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email address'], ['password', 'Password'], ['string', 'Letters and digits'], ['pick', 'Random line from a list']], default: 'number' }, { key: 'min', label: 'Minimum', kind: 'number', default: 1, showIf: ['kind', ['number']] }, { key: 'max', label: 'Maximum', kind: 'number', default: 100, showIf: ['kind', ['number']] }, { key: 'length', label: 'Length', kind: 'number', default: 12, showIf: ['kind', ['password', 'string']] }, { key: 'list', label: 'Lines to choose from', kind: 'textarea', showIf: ['kind', ['pick']] }, { key: 'domain', label: 'Email domain', kind: 'text', default: 'gmail.com', showIf: ['kind', ['email']] }, { key: 'variable', label: 'Save to variable', kind: 'variable', required: true }] },
  { type: 'spintax', label: 'Spintax', group: 'Data', description: 'Pick random variants: {Hello|Hi} {friend|there}.', fields: [{ key: 'text', label: 'Spintax text', kind: 'textarea', required: true }, { key: 'variable', label: 'Save to variable', kind: 'variable', required: true }] },
  { type: 'eval_js', label: 'Run JavaScript', group: 'Data', description: 'Run JavaScript in the page; the returned value can be saved to a variable.', fields: [{ key: 'code', label: 'Code (the last expression or a return value is saved)', kind: 'code', required: true, placeholder: 'return document.title' }, { key: 'variable', label: 'Save result to variable (optional)', kind: 'variable' }] },
  { type: 'screenshot', label: 'Screenshot', group: 'Data', description: 'Save a screenshot of the page to the scenario files folder.', fields: [{ key: 'file', label: 'File name', kind: 'text', default: '{{profile_name}}-{{date}}.png' }, { key: 'fullPage', label: 'Whole page', kind: 'boolean', default: false }] },
  // Files & web
  { type: 'read_file', label: 'Read file', group: 'Files & web', description: 'Read a text or CSV file from the scenario files folder.', fields: [{ key: 'file', label: 'File name', kind: 'text', required: true, placeholder: 'accounts.txt' }, { key: 'mode', label: 'Read', kind: 'select', options: [['all', 'The whole file'], ['line', 'One line by number'], ['random', 'A random line'], ['next', 'The next line (removes it from the file)']], default: 'all' }, { key: 'line', label: 'Line number', kind: 'number', default: 1, showIf: ['mode', ['line']] }, { key: 'variable', label: 'Save to variable', kind: 'variable', required: true }] },
  { type: 'write_file', label: 'Write file', group: 'Files & web', description: 'Write or append a line to a file in the scenario files folder.', fields: [{ key: 'file', label: 'File name', kind: 'text', required: true, placeholder: 'results.csv' }, { key: 'text', label: 'Text', kind: 'textarea', required: true }, { key: 'append', label: 'Append as a new line', kind: 'boolean', default: true }] },
  { type: 'http_request', label: 'HTTP request', group: 'Files & web', description: 'Call a web address (through the profile’s proxy) and save the response.', fields: [{ key: 'method', label: 'Method', kind: 'select', options: [['GET', 'GET'], ['POST', 'POST'], ['PUT', 'PUT'], ['PATCH', 'PATCH'], ['DELETE', 'DELETE']], default: 'GET' }, { key: 'url', label: 'URL', kind: 'text', required: true }, { key: 'headers', label: 'Headers (one “Name: value” per line)', kind: 'textarea' }, { key: 'body', label: 'Body', kind: 'textarea' }, { key: 'variable', label: 'Save response body to', kind: 'variable' }, { key: 'statusVariable', label: 'Save status code to', kind: 'variable' }, { key: 'jsonPath', label: 'Only this JSON field (for example data.token)', kind: 'text' }, timeout] },
  // Logic
  { type: 'if', label: 'If', group: 'Logic', description: 'Run steps only when a condition is true, with optional “otherwise” steps.', container: 'if', fields: [{ key: 'condition', label: 'Condition', kind: 'select', options: [['element_exists', 'Element exists'], ['element_visible', 'Element is visible'], ['url_contains', 'Address contains'], ['text_contains', 'Page text contains'], ['equals', 'Variable equals'], ['contains', 'Variable contains'], ['not_empty', 'Variable is not empty'], ['greater', 'Variable is greater than']], default: 'element_exists' }, { key: 'by', label: 'Find element by', kind: 'select', options: [['css', 'CSS selector'], ['xpath', 'XPath'], ['text', 'Visible text']], default: 'css', showIf: ['condition', ['element_exists', 'element_visible']] }, { key: 'selector', label: 'Element', kind: 'text', showIf: ['condition', ['element_exists', 'element_visible']] }, { key: 'variable', label: 'Variable', kind: 'variable', showIf: ['condition', ['equals', 'contains', 'not_empty', 'greater']] }, { key: 'value', label: 'Value', kind: 'text', showIf: ['condition', ['url_contains', 'text_contains', 'equals', 'contains', 'greater']] }, { key: 'negate', label: 'Reverse the condition (NOT)', kind: 'boolean', default: false }] },
  { type: 'loop', label: 'Repeat', group: 'Logic', description: 'Repeat steps a number of times, for each line of a list, or while a condition holds.', container: 'body', fields: [{ key: 'mode', label: 'Repeat', kind: 'select', options: [['count', 'A number of times'], ['lines', 'For each line of a variable'], ['while_element', 'While an element exists']], default: 'count' }, { key: 'count', label: 'Times', kind: 'number', default: 3, showIf: ['mode', ['count']] }, { key: 'list', label: 'Variable with lines', kind: 'variable', showIf: ['mode', ['lines']] }, { key: 'by', label: 'Find element by', kind: 'select', options: [['css', 'CSS selector'], ['xpath', 'XPath'], ['text', 'Visible text']], default: 'css', showIf: ['mode', ['while_element']] }, { key: 'selector', label: 'Element', kind: 'text', showIf: ['mode', ['while_element']] }, { key: 'max', label: 'At most (safety limit)', kind: 'number', default: 1000 }], },
  { type: 'break', label: 'Exit loop', group: 'Logic', description: 'Leave the innermost Repeat block.', fields: [] },
  { type: 'stop', label: 'Stop scenario', group: 'Logic', description: 'End the run, as a success or as a failure.', fields: [{ key: 'result', label: 'Result', kind: 'select', options: [['success', 'Success'], ['error', 'Failure']], default: 'success' }, { key: 'message', label: 'Message', kind: 'text' }] },
  { type: 'log', label: 'Write to log', group: 'Logic', description: 'Add a line to the run log, for example the value of a variable.', fields: [{ key: 'message', label: 'Message', kind: 'text', required: true, placeholder: 'Balance: {{balance}}' }] },
  // Profile
  { type: 'set_status', label: 'Set status', group: 'Profile', description: 'Change the profile’s status.', fields: [{ key: 'status', label: 'Status name (empty clears it)', kind: 'text' }] },
  { type: 'set_notes', label: 'Set notes', group: 'Profile', description: 'Replace or add to the profile’s notes.', fields: [{ key: 'text', label: 'Text', kind: 'textarea' }, { key: 'mode', label: 'How', kind: 'select', options: [['append', 'Add a line'], ['replace', 'Replace']], default: 'append' }] },
  { type: 'add_tags', label: 'Add tags', group: 'Profile', description: 'Add tags to the profile.', fields: [{ key: 'tags', label: 'Tags, separated by commas', kind: 'text', required: true }] },
];
export type StepType = typeof BLOCKS[number]['type'];
export const BLOCK_BY_TYPE = new Map(BLOCKS.map(b => [b.type, b]));
export const SYSTEM_VARIABLES = ['profile_id', 'profile_name', 'loop_index', 'item', 'date', 'time', 'timestamp'];

/** A field is shown (and validated) only when its showIf condition holds. */
export function fieldActive(field: FieldDef, params: Record<string, unknown>): boolean {
  if (!field.showIf) return true;
  const [key, values] = field.showIf;
  return values.includes(String(params[key] ?? ''));
}
export function newStep(type: string, id: string): ScenarioStep {
  const def = BLOCK_BY_TYPE.get(type); if (!def) throw new Error(`Unknown block ${type}`);
  const params: ScenarioStep['params'] = {};
  for (const field of def.fields) if (field.default !== undefined) params[field.key] = field.default;
  return { id, type: type as StepType, params, ...(def.container ? { children: [] } : {}), ...(def.container === 'if' ? { elseChildren: [] } : {}) };
}
/** A one-line summary of a step for the editor list and the run log. */
export function describeStep(step: ScenarioStep): string {
  const p = step.params; const def = BLOCK_BY_TYPE.get(step.type); const label = def?.label ?? step.type;
  const el = () => p.by === 'coordinates' ? `(${p.x}, ${p.y})` : p.selector ? `“${p.selector}”` : '';
  switch (step.type) {
    case 'open_url': case 'new_tab': return `${label} ${p.url ?? ''}`.trim();
    case 'click': case 'hover': case 'wait_element': case 'get_text': case 'select_option': case 'upload_file': return `${label} ${el()}`;
    case 'type_text': return `${label} “${String(p.text ?? '').slice(0, 40)}”${p.target === 'element' && p.selector ? ` into ${el()}` : ''}`;
    case 'press_key': return `${label} ${p.key}${Number(p.times) > 1 ? ` ×${p.times}` : ''}`;
    case 'wait': return `${label} ${p.min}–${p.max} s`;
    case 'set_variable': case 'get_url': case 'random': case 'spintax': case 'read_file': case 'get_attribute': return `${label} → ${p.variable ?? ''}`;
    case 'if': return `If ${String(p.negate) === 'true' ? 'NOT ' : ''}${String(p.condition ?? '').replaceAll('_', ' ')} ${p.selector ?? p.variable ?? ''} ${p.value ?? ''}`.trim();
    case 'loop': return p.mode === 'count' ? `Repeat ${p.count} times` : p.mode === 'lines' ? `Repeat for each line of ${p.list}` : `Repeat while ${el()} exists`;
    case 'log': return `Log “${p.message}”`;
    default: return label;
  }
}
