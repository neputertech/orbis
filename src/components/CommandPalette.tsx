import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowRight, Cloud, Code2, Command, FolderOpen, Layers3, Network, Plus, Puzzle, Search, Settings2, Trash2, Upload, X } from 'lucide-react';
import type { Snapshot } from '../../shared/types';
import type { Action, ModalKind, Page } from '../App';

interface Props { data: Snapshot; navigate(page: Page): void; setModal(value: ModalKind): void; act: Action; close(): void }
export default function CommandPalette({ data, navigate, setModal, act, close }: Props) {
  const [query, setQuery] = useState(''); const [index, setIndex] = useState(0); const input = useRef<HTMLInputElement>(null);
  const items = [
    { id:'new-profile', label:'Create profile', detail:'A new independent browser session', icon:Plus, group:'Actions', run:() => setModal({ type:'profile' }) },
    { id:'new-proxy', label:'Add proxy', detail:'Paste and verify a connection', icon:Network, group:'Actions', run:() => setModal({ type:'proxy' }) },
    { id:'bulk-proxies', label:'Import proxy list', detail:'Paste multiple proxies', icon:Upload, group:'Actions', run:() => setModal({ type:'proxy-import' }) },
    { id:'import-extension', label:'Add extension', detail:'Choose an unpacked extension folder', icon:FolderOpen, group:'Actions', run:() => { void act('extension.import', undefined, 'Extension added'); } },
    ...([{page:'profiles',label:'Browser profiles',icon:Layers3},{page:'proxies',label:'Proxies',icon:Network},{page:'extensions',label:'Extensions',icon:Puzzle},{page:'sync',label:'Cloud sync',icon:Cloud},{page:'api',label:'Developer API',icon:Code2},{page:'settings',label:'Settings',icon:Settings2},{page:'activity',label:'Activity log',icon:Activity},{page:'trash',label:'Trash',icon:Trash2}] as const).map(item => ({id:item.page,label:item.label,detail:'Open page',icon:item.icon,group:'Workspace',run:() => navigate(item.page)})),
    ...data.profiles.filter(profile => !profile.deletedAt).map(profile => ({id:profile.id,label:profile.name,detail:profile.group || 'Personal profile',icon:Layers3,group:'Profiles',run:() => { navigate('profiles'); setModal({type:'profile',profile}); }})),
    ...data.proxies.map(proxy => ({id:proxy.id,label:proxy.name,detail:`${proxy.protocol.toUpperCase()} · ${proxy.host}:${proxy.port}`,icon:Network,group:'Proxies',run:() => { navigate('proxies'); setModal({type:'proxy',proxy}); }})),
  ].filter(item => `${item.label} ${item.detail} ${item.group}`.toLowerCase().includes(query.toLowerCase())).slice(0, 16);
  useEffect(() => { const before = document.activeElement as HTMLElement; input.current?.focus(); return () => before?.focus(); }, []);
  useEffect(() => setIndex(0), [query]);
  useEffect(() => { document.getElementById(`command-result-${index}`)?.scrollIntoView({block:'nearest'}); }, [index]);
  const execute = (item: typeof items[number]) => { close(); item.run(); };
  return <div className="command-backdrop" onMouseDown={event => { if (event.currentTarget === event.target) close(); }}>
    <div className="command-palette" role="dialog" aria-label="Command search" aria-modal="true" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(value => Math.min(value + 1, items.length - 1)); }
      if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(value => Math.max(0, value - 1)); }
      if (event.key === 'Enter' && items[index]) { event.preventDefault(); execute(items[index]); }
      if (event.key === 'Tab') { event.preventDefault(); input.current?.focus(); }
    }}>
      <div className="command-input"><Search size={21}/><input ref={input} role="combobox" aria-label="Search commands, profiles, and proxies" aria-expanded="true" aria-controls="command-results" aria-activedescendant={items[index] ? `command-result-${index}` : undefined} autoComplete="off" placeholder="Search commands, profiles, and proxies…" value={query} onChange={event => setQuery(event.target.value)}/><button className="icon-button" aria-label="Close command search" onClick={close}><X size={17}/></button></div>
      <div className="command-results" id="command-results" role="listbox" aria-label="Commands">
        {items.map((item, i) => <div key={item.id} role="option" aria-selected={i === index} id={`command-result-${i}`}><button className={`command-result ${i === index ? 'selected' : ''}`} onMouseEnter={() => setIndex(i)} onClick={() => execute(item)}><span className="command-icon"><item.icon size={17}/></span><span className="command-label"><strong>{item.label}</strong><small>{item.detail}</small></span><span className="command-group">{item.group}</span><ArrowRight size={14}/></button></div>)}
        {!items.length && <div className="command-empty">No matching commands or profiles.</div>}
      </div>
      <div className="command-footer"><span><Command size={14}/>Orbis</span><span><kbd>↑</kbd><kbd>↓</kbd>Navigate <kbd>Enter</kbd>Open <kbd>Esc</kbd>Close</span></div>
    </div>
  </div>;
}
