import type { Fingerprint } from './fingerprint';
export type Platform = 'general' | 'facebook' | 'google' | 'tiktok' | 'amazon' | 'crypto' | 'onlyfans';
export interface Profile {
  id: string; name: string; group: string; tags: string[]; platform: Platform; color: string;
  notes: string; proxyId: string | null; extensionIds: string[]; startupUrls: string[];
  locale: string; timezone: string; userAgent: string; syncEnabled: boolean;
  createdAt: string; updatedAt: string; lastOpenedAt: string | null; deletedAt: string | null;
  revision: number; syncRevision: string | null; syncedAt: string | null;
  fingerprint?: Fingerprint; status?: string; hasCredentials?: boolean;
  notesFormat?: 'plain' | 'markdown'; noteColor?: string; noteStyle?: 'plain' | 'tint' | 'solid';
  bookmarks?:Array<{name:string;url:string}>;
  /** Pinned profiles stay at the top of the list. */
  pinned?: boolean;
  /** Derived in snapshots: a password protects launch, edit, export and delete. */
  hasPassword?: boolean; locked?: boolean;
  /** Accumulated browser session time in seconds. */
  totalSessionSeconds?: number;
  /** Stored identity values for Dolphin-compatible tooling. Not observable through web APIs. */
  macAddress?: IdentityValue; deviceName?: IdentityValue;
}
export interface IdentityValue { mode: 'off' | 'manual'; value: string }
export type StatusColor = 'red' | 'orange' | 'purple' | 'green' | 'blue';
export const STATUS_COLORS: Record<StatusColor, string> = { red: '#ed6868', orange: '#e59a4f', purple: '#9d8adc', green: '#4fbf8b', blue: '#659cd1' };
export interface FolderRecord { id: string; name: string; icon: string; pinned: boolean; order: number; createdAt: string; updatedAt: string }
export interface StatusRecord { id: string; name: string; color: StatusColor }
export type LinkScope = Platform | 'all';
/** Global start pages (homepages) and bookmarks applied by profile type. */
export interface LinkRecord { id: string; name: string; url: string; scopes: LinkScope[]; createdAt: string }
export interface HistoryEntry { id: string; profileId: string; action: string; message: string; createdAt: string }
export interface BrowserBehavior { disableImages: boolean; disableVideo: boolean; keepOpenOnLastTab: boolean; launchOneByOne: boolean; hardwareAcceleration: boolean }
export interface ProfileTemplate {id:string;name:string;profile:Partial<Profile>;createdAt:string}
export interface ProxyCheck {
  status: 'unchecked' | 'queued' | 'checking' | 'healthy' | 'error';
  latency?: number; ip?: string; error?: string; checkedAt?: string;
  country?: string; countryCode?: string; region?: string; city?: string; timezone?: string; organization?: string;
  latitude?: number; longitude?: number;
  /** Exit IP looked up in public spam blocklists (DNSBL). */
  spam?: SpamCheck;
}
export interface SpamCheck { checkedAt: string; listed: string[]; clean: number; unavailable: string[]; total: number }
export interface ProxyRecord {
  id: string; name: string; protocol: 'http' | 'https' | 'socks4' | 'socks5' | 'ssh'; host: string; port: number;
  username: string; hasPassword: boolean; password?: string; createdAt: string; lastCheck: ProxyCheck;
  hasRotationUrl?:boolean; rotationUrl?:string;
  /** SSH proxies: an OpenSSH/PEM private key (the password then unlocks the key). */
  hasPrivateKey?: boolean; privateKey?: string;
}
export interface ExtensionRecord { id: string; name: string; version: string; description: string; path: string; permissions: string[]; manifestVersion: number; defaultEnabled: boolean; createdAt: string; storeId?:string; platforms?:Platform[]; updatedAt?:string }
export interface RuntimeInfo { id: string; status: 'stopped' | 'starting' | 'running' | 'stopping' | 'error'; pid?: number; debugPort?: number; endpoint?: string; error?: string; startedAt?: string; engine?: string; environment?: { ip?: string; timezone: string; language: string; latitude?: number; longitude?: number } }
export interface Activity { id: string; type: 'profile' | 'proxy' | 'extension' | 'sync' | 'system'; message: string; createdAt: string; level: 'info' | 'success' | 'error' }
export interface SyncConfig { provider: 'none' | 'folder' | 'server'; folder: string; url: string; hasToken: boolean; hasPassphrase: boolean; autoSync: boolean; lastSyncAt: string | null }
export interface Settings {
  browserPath: string; apiEnabled: boolean; apiPort: number; launchOnStartup: boolean; theme: 'light' | 'dark'; sync: SyncConfig;
  /** Dolphin-compatible local API (default port 3001). */
  dolphinApiEnabled?: boolean; dolphinApiPort?: number;
  /** MCP server for AI agents (Streamable HTTP on loopback, default port 28771). */
  mcpEnabled?: boolean; mcpPort?: number; mcpAccess?: 'read' | 'write' | 'full';
  /** Interface zoom in percent (Ctrl+= / Ctrl+- / Ctrl+0); text size in percent; profile list row density. */
  uiZoom?: number; textScale?: number; listDensity?: 'compact' | 'comfortable';
  browserBehavior?: BrowserBehavior;
  /** 0 keeps profiles in Trash until removed; otherwise they are deleted after this many hours. */
  trashRetentionHours?: number;
  quickProfileOs?: 'windows' | 'macos' | 'linux';
}
/** A background automation run (Cookie Robot or a scenario) on one profile. */
export interface AutomationJob {
  id: string; kind: 'cookie-robot' | 'scenario'; profileId: string; name: string;
  status: 'running' | 'done' | 'stopped' | 'error'; done: number; total: number; current?: string;
  startedAt: string; finishedAt?: string; error?: string;
  log: Array<{ at: string; level: 'info' | 'success' | 'error'; message: string }>;
  /** Scenario runs: the scenario they run. */
  scenarioId?: string;
}
/** The synchronizer mirrors input from a master profile window to follower windows. */
export interface SynchronizerState { running: boolean; masterId: string | null; followerIds: string[]; events: number; startedAt?: string; stoppedAt?: string; error?: string }
export interface Snapshot {
  jobs?: AutomationJob[]; synchronizer?: SynchronizerState; scenarios?: import('./scenario').Scenario[];
  profiles: Profile[]; proxies: ProxyRecord[]; extensions: ExtensionRecord[]; runtime: RuntimeInfo[]; activity: Activity[]; settings: Settings; templates?:ProfileTemplate[];
  folders?: FolderRecord[]; statuses?: StatusRecord[]; homepages?: LinkRecord[]; globalBookmarks?: LinkRecord[];
  app: { version: string; dataDir: string; browserPath: string; browserAvailable: boolean; apiPort: number; apiRunning: boolean; apiError?: string; platform: string; dolphinApiPort?: number; dolphinApiRunning?: boolean; dolphinApiError?: string; mcpPort?: number; mcpRunning?: boolean; mcpError?: string }
}
export interface RemoteProfile { id: string; name: string; updatedAt: string; revision: string; size: number }
export interface PortableState { cookies: any[]; origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }>; indexedDB?: any[] }> }
export interface BrowserAdapter {
  start(profile: Profile, proxy: ProxyRecord | null, extensions: ExtensionRecord[], options?: LaunchOptions): Promise<RuntimeInfo>;
  /** Permanently removes a profile's browser directory and saved session state. */
  deleteData?(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  getRuntime(): RuntimeInfo[];
  isRunning(id: string): boolean;
  exportState(id: string): Promise<PortableState>;
  importState(id: string, state: PortableState): Promise<void>;
  checkProxy(proxy: ProxyRecord): Promise<ProxyCheck>;
  getExecutablePath(): string;
  setExecutablePath(path: string): void;
  importCookies?(id: string, cookies: any[]): Promise<void>;
  importLocalStorage?(id:string,origins:PortableState['origins']):Promise<void>;
  /** The Playwright context of a running profile, for Orbis's own automation (Cookie Robot, scenarios, synchronizer). */
  getContext?(id: string): import('playwright-core').BrowserContext | undefined;
}
export interface LaunchOptions {
  headless?: boolean; disableImages?: boolean; disableVideo?: boolean; keepOpenOnLastTab?: boolean; disableGpu?: boolean;
  /** Extra bookmarks (global, by profile type) merged with the profile's own. */
  extraBookmarks?: Array<{ name: string; url: string }>;
  /** Overrides the profile's start pages for this launch (an empty list opens no pages). */
  startUrls?: string[];
}
export interface Vault { encrypt(value: string): string; decrypt(value: string): string }
export interface ServiceOptions {
  dataDir: string; vault: Vault; browser: BrowserAdapter; version: string;
  onChange(): void; onSettingsChanged?(settings: Settings): Promise<void>;
  chooseDirectory?(title: string): Promise<string | null>;
  chooseFile?(title: string, extensions: string[]): Promise<string | null>;
  saveFile?(title: string, defaultName: string, data: string): Promise<string | null>;
  openPath?(path: string): Promise<void>;
  /** Looks a proxy exit IP up in spam blocklists; defaults to public DNSBLs (off in tests). */
  checkSpam?(ip: string): Promise<SpamCheck>;
  /** The usable desktop area for arranging synchronized windows. */
  workArea?(): { x: number; y: number; width: number; height: number };
}
export interface OrbisService { dispatch(command: string, payload?: any): Promise<any>; snapshot(): Snapshot; getApiToken(): string; close(): Promise<void> }
declare global { interface Window { orbis?: { invoke(command: string, payload?: any): Promise<any>; onChange(callback: () => void): () => void; window(action: 'minimize' | 'maximize' | 'close'): void; copyText?(text: string): Promise<void> } } }
