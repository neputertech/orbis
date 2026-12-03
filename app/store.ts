import fs from 'node:fs';
import path from 'node:path';
import type { Scenario } from '../shared/scenario';
import type { Activity, BrowserBehavior, ExtensionRecord, FolderRecord, HistoryEntry, LinkRecord, Profile, ProxyRecord, Settings, ProfileTemplate, StatusRecord } from '../shared/types';

export interface StoredProxy extends Omit<ProxyRecord, 'hasPassword' | 'password' | 'hasRotationUrl' | 'rotationUrl' | 'hasPrivateKey' | 'privateKey'> { passwordEncrypted: string; rotationUrlEncrypted?:string; privateKeyEncrypted?: string }
export interface StoredSettings extends Settings { syncTokenEncrypted: string; syncPassphraseEncrypted: string }
/** scrypt hash of a profile password, with failed-attempt throttling. */
export interface ProfileLock { hash: string; salt: string; failed: number; lockedUntil: number }
export interface Database {
  schema: 1; profiles: Profile[]; proxies: StoredProxy[]; extensions: ExtensionRecord[];
  activity: Activity[]; settings: StoredSettings; apiTokenEncrypted: string;
  syncBases: Record<string, { revision: string; localRevision: number }>;
  syncConnectionKey?: string;
  appearanceVersion?: number;
  credentials?: Record<string,string>;
  templates?:ProfileTemplate[];
  folders?: FolderRecord[];
  statuses?: StatusRecord[];
  homepages?: LinkRecord[];
  globalBookmarks?: LinkRecord[];
  history?: HistoryEntry[];
  profileLocks?: Record<string, ProfileLock>;
  /** Stable integer identifiers for the Dolphin-compatible API. */
  numericIds?: { next: number; map: Record<string, number> };
  /** Permanently deleted profile IDs; their cloud snapshots are not downloaded again. */
  purged?: string[];
  /** Scenario builder automations. */
  scenarios?: Scenario[];
}
export const DEFAULT_BEHAVIOR: BrowserBehavior = { disableImages: false, disableVideo: false, keepOpenOnLastTab: false, launchOneByOne: false, hardwareAcceleration: true };
export function defaultDatabase(): Database {
  return { schema: 1, appearanceVersion: 2, profiles: [], proxies: [], extensions: [], activity: [], apiTokenEncrypted: '', syncBases: {}, syncConnectionKey: '', settings: {
    browserPath: '', apiEnabled: true, apiPort: 38473, launchOnStartup: false, theme: 'dark',
    sync: { provider: 'none', folder: '', url: '', hasToken: false, hasPassphrase: false, autoSync: false, lastSyncAt: null },
    syncTokenEncrypted: '', syncPassphraseEncrypted: '',
    dolphinApiEnabled: false, dolphinApiPort: 3001, browserBehavior: { ...DEFAULT_BEHAVIOR }, trashRetentionHours: 0, quickProfileOs: 'windows',
  } };
}
function validateDatabase(value: any): Database {
  if (!value || value.schema !== 1 || !Array.isArray(value.profiles) || !Array.isArray(value.proxies) || !Array.isArray(value.extensions) || !Array.isArray(value.activity) || !value.settings || typeof value.apiTokenEncrypted !== 'string' || !value.syncBases) throw new Error('Invalid Orbis database structure');
  for (const profile of value.profiles) if (!profile || typeof profile.id !== 'string' || typeof profile.name !== 'string' || !Array.isArray(profile.tags) || !Array.isArray(profile.extensionIds) || !Array.isArray(profile.startupUrls) || !Number.isInteger(profile.revision)) throw new Error('Invalid profile in Orbis database');
  for (const proxy of value.proxies) if (!proxy || typeof proxy.id !== 'string' || typeof proxy.host !== 'string' || typeof proxy.passwordEncrypted !== 'string') throw new Error('Invalid proxy in Orbis database');
  for (const key of ['folders', 'statuses', 'homepages', 'globalBookmarks', 'history', 'scenarios']) if (value[key] !== undefined && !Array.isArray(value[key])) throw new Error(`Invalid ${key} in Orbis database`);
  return value;
}
export class Store {
  readonly file: string;
  data: Database;
  recovered = false;
  constructor(readonly directory: string) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = path.join(directory, 'workspace.json');
    if (!fs.existsSync(this.file)) this.data = defaultDatabase();
    else {
      try { this.data = validateDatabase(JSON.parse(fs.readFileSync(this.file, 'utf8'))); }
      catch (original) {
        try { this.data = validateDatabase(JSON.parse(fs.readFileSync(this.file + '.backup', 'utf8'))); this.recovered = true; }
        catch { throw new Error('Orbis could not read its workspace or recovery backup. Both files have been preserved.', { cause: original }); }
      }
    }
    if ((this.data.appearanceVersion ?? 0) < 2) {
      this.data.settings.theme = 'dark';
      this.data.appearanceVersion = 2;
      this.save();
    }
    // Fill settings introduced after the workspace was created.
    const settings = this.data.settings;
    settings.dolphinApiEnabled ??= false; settings.dolphinApiPort ??= 3001;
    settings.mcpEnabled ??= false; settings.mcpPort ??= 28771; settings.mcpAccess ??= 'read';
    settings.browserBehavior = { ...DEFAULT_BEHAVIOR, ...settings.browserBehavior };
    settings.trashRetentionHours ??= 0; settings.quickProfileOs ??= 'windows';
    this.data.folders ??= []; this.data.statuses ??= []; this.data.homepages ??= []; this.data.globalBookmarks ??= [];
    this.data.history ??= []; this.data.profileLocks ??= {}; this.data.numericIds ??= { next: 1, map: {} }; this.data.purged ??= []; this.data.scenarios ??= [];
  }
  save(): void {
    validateDatabase(this.data);
    const temp = this.file + '.tmp';
    const handle = fs.openSync(temp, 'w', 0o600);
    try { fs.writeFileSync(handle, JSON.stringify(this.data, null, 2)); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    if (fs.existsSync(this.file) && !this.recovered) fs.copyFileSync(this.file, this.file + '.backup');
    fs.renameSync(temp, this.file);
    this.recovered = false;
  }
}
