// Browser-native file & serial APIs — replaces the Electron preload bridge
import { isAndroidApp } from './android/detect'
import { AUDIO_EXTS, MEDIA_ACCEPT, VIDEO_EXTS } from './mediaFiles'

// ── File System Access API ────────────────────────────────────────────────────

export async function openVideoFile(): Promise<File | null> {
  if ('showOpenFilePicker' in window) {
    try {
      const [handle] = await (window as any).showOpenFilePicker({
        types: [
          { description: 'Video files', accept: { 'video/*': VIDEO_EXTS.map(e => `.${e}`) } },
          { description: 'Audio files', accept: { 'audio/*': AUDIO_EXTS.map(e => `.${e}`) } },
        ],
        multiple: false,
      })
      return await handle.getFile()
    }
    catch {
      return null // user cancelled
    }
  }
  // Fallback: classic input
  return inputFilePicker(['video/*', 'audio/*', ...MEDIA_ACCEPT])
}

/** The handle each picked script came through: Save as… opens in its folder. */
const fileHandles = new WeakMap<File, FileSystemFileHandle>()

export function fileHandleOf(f: File): FileSystemFileHandle | null {
  return fileHandles.get(f) ?? null
}

/** Android (the app or a browser there). */
export const onAndroid = (userAgent = globalThis.navigator?.userAgent ?? '') => /Android/i.test(userAgent)

export async function openScriptFiles(startIn?: FileSystemHandle | null): Promise<File[]> {
  // Not on Android: its WebView has showOpenFilePicker now, and asked for
  // JSON it greys out every .funscript (Android knows no type for them).
  if ('showOpenFilePicker' in window && !onAndroid()) {
    try {
      const handles = await (window as any).showOpenFilePicker({
        types: [{ description: 'Funscript Files', accept: { 'application/json': ['.funscript'] } }],
        multiple: true,
        // The video's folder, where its scripts usually are.
        ...(startIn ? { startIn } : {}),
      })
      return Promise.all(handles.map(async (h: FileSystemFileHandle) => {
        const f = await h.getFile()
        fileHandles.set(f, h)
        return f
      }))
    }
    catch {
      return []
    }
  }
  return inputFilePicker(scriptInputAccept(), true)
}

/**
 * What the plain file input accepts for scripts. Android knows no type for
 * .funscript and greys such files out of its picker, so it gets no filter
 * there; the picked files are checked afterwards (splitPickedScripts).
 */
export function scriptInputAccept(userAgent = globalThis.navigator?.userAgent ?? ''): string[] {
  return onAndroid(userAgent) ? [] : ['.funscript']
}

/** Sort picked files into scripts and the rest, by name. */
export function splitPickedScripts<T extends { name: string }>(files: T[]): { scripts: T[], refused: T[] } {
  const scripts: T[] = []
  const refused: T[] = []
  for (const f of files)
    (/\.funscript$/i.test(f.name) ? scripts : refused).push(f)
  return { scripts, refused }
}

/** Open an entire directory and return all files in it — alias for openFolderInput */
export const openDirectory = openFolderInput

/**
 * Open a folder picker and return both the files AND the directory handle
 * (handle can be stored in IDB and reused after refresh).
 */
export async function openFolderWithHandle(): Promise<{ files: File[], handle: FileSystemDirectoryHandle | null }> {
  if (isAndroidApp) {
    // Android's folder picker; the tree stands in for a directory handle.
    const handle = await pickDirectory()
    return { files: handle ? await collectHandleFiles(handle) : [], handle }
  }
  if ('showDirectoryPicker' in window) {
    try {
      const dirHandle = await (window as any).showDirectoryPicker({ mode: 'read' })
      const files = await collectHandleFiles(dirHandle)
      return { files, handle: dirHandle }
    }
    catch {
      return { files: [], handle: null }
    }
  }
  const files = await webkitDirInput()
  return { files, handle: null }
}

/**
 * Re-open files from a persisted FileSystemDirectoryHandle.
 * The browser will prompt the user for permission once per session.
 * Returns null if permission is denied or API not available.
 */
export async function reopenFromHandle(handle: FileSystemDirectoryHandle): Promise<File[] | null> {
  if (!handle || !('queryPermission' in handle))
    return null
  try {
    let perm = await (handle as any).queryPermission({ mode: 'read' })
    if (perm !== 'granted') {
      perm = await (handle as any).requestPermission({ mode: 'read' })
    }
    if (perm !== 'granted')
      return null
    return collectHandleFiles(handle)
  }
  catch {
    return null
  }
}

/**
 * Open a folder picker.
 * Uses showDirectoryPicker() when available (Chrome/Edge 86+) — no scary "upload" dialog.
 * Falls back to webkitdirectory input only if the modern API is unavailable.
 */
export async function openFolderInput(): Promise<File[]> {
  const { files } = await openFolderWithHandle()
  return files
}

/**
 * Where each file sits, from the library folder down: "Videos/sub/clip.mp4".
 * A File read through a directory handle does not carry its path the way a
 * folder <input> does (webkitRelativePath), so the walk records it here.
 */
const filePaths = new WeakMap<File, string>()

/** A file's path from its library folder, or just its name when it came loose (a drop). */
export function filePath(f: File): string {
  return filePaths.get(f) || f.webkitRelativePath || f.name
}

/**
 * A file's path when it was read from a library folder's handle, the only
 * kind of file the app can write next to; null for anything else (a drop, a
 * folder <input>, a file made in memory).
 */
export function handlePathOf(f: File): string | null {
  return filePaths.get(f) ?? null
}

/** Record where a file sits in a library folder (a file written there, say). */
export function rememberPath(f: File, path: string) {
  filePaths.set(f, path)
}

/** The folder in a library folder where playhound keeps previews and video info (lib/metadataFolder): never listed. */
export const METADATA_DIR = '_metadata'

/** Every file under a directory, recursively, each with its path recorded (see filePath). */
export async function collectHandleFiles(dirHandle: any, prefix: string = dirHandle.name): Promise<File[]> {
  // A folder in the Android app (android/folders.ts) lists itself natively.
  if (typeof dirHandle.collectFiles === 'function')
    return dirHandle.collectFiles(prefix)
  const files: File[] = []
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file') {
      try {
        const f = await entry.getFile()
        filePaths.set(f, `${prefix}/${entry.name}`)
        files.push(f)
      }
      catch {}
    }
    else if (entry.kind === 'directory' && entry.name !== METADATA_DIR) {
      try {
        files.push(...await collectHandleFiles(entry, `${prefix}/${entry.name}`))
      }
      catch {}
    }
  }
  return files
}

/** Whether a folder can be picked as a handle (and so be added, replaced, remembered). */
export function canPickDirectory(): boolean {
  return isAndroidApp || (typeof window !== 'undefined' && 'showDirectoryPicker' in window)
}

/**
 * What is at one path under a folder now (`rel`, '/'-separated): the file,
 * every file in it when it is a folder, or nothing when it is gone. Paths are
 * recorded under `label`, as collectHandleFiles does.
 */
export async function readPath(root: FileSystemDirectoryHandle, label: string, rel: string): Promise<File[]> {
  const parts = rel.split('/')
  const name = parts.pop()!
  let dir = root
  try {
    for (const p of parts)
      dir = await dir.getDirectoryHandle(p)
  }
  catch {
    return []
  }
  const path = `${label}/${rel}`
  try {
    const f = await (await dir.getFileHandle(name)).getFile()
    filePaths.set(f, path)
    return [f]
  }
  catch (err) {
    if ((err as DOMException | null)?.name !== 'TypeMismatchError')
      return []
  }
  try {
    return await collectHandleFiles(await dir.getDirectoryHandle(name), path)
  }
  catch {
    return []
  }
}

/** The browser's folder picker alone. Null when cancelled or unavailable. */
export async function pickDirectory(): Promise<FileSystemDirectoryHandle | null> {
  if (isAndroidApp) {
    const { pickTree } = await import('./android/folders')
    return await pickTree() as unknown as FileSystemDirectoryHandle | null
  }
  if (!('showDirectoryPicker' in window))
    return null
  try {
    return await (window as any).showDirectoryPicker({ mode: 'read' })
  }
  catch {
    return null
  }
}

function webkitDirInput(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    ;(input as any).webkitdirectory = true
    input.multiple = true
    input.onchange = () => resolve(Array.from(input.files ?? []))
    input.oncancel = () => resolve([])
    input.click()
  })
}

function inputFilePicker(accept: string[]): Promise<File | null>
function inputFilePicker(accept: string[], multiple: false): Promise<File | null>
function inputFilePicker(accept: string[], multiple: true): Promise<File[]>
function inputFilePicker(accept: string[], multiple = false): Promise<File | File[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (accept.length)
      input.accept = accept.join(',')
    input.multiple = multiple
    input.onchange = () => {
      const files = Array.from(input.files ?? [])
      resolve(multiple ? files : (files[0] ?? null))
    }
    input.oncancel = () => resolve(multiple ? [] : null)
    input.click()
  })
}

// ── Settings via localStorage ─────────────────────────────────────────────────

export const storage = {
  get<T>(key: string): T | null {
    try {
      const raw = localStorage.getItem(key)
      return raw ? JSON.parse(raw) : null
    }
    catch {
      return null
    }
  },
  set(key: string, value: unknown) {
    localStorage.setItem(key, JSON.stringify(value))
  },
  delete(key: string) {
    localStorage.removeItem(key)
  },
}

// ── Web Serial API ────────────────────────────────────────────────────────────

export const webSerial = {
  supported: 'serial' in navigator,

  async listPorts(): Promise<SerialPort[]> {
    if (!this.supported)
      return []
    return (navigator as any).serial.getPorts()
  },

  async requestPort(): Promise<SerialPort | null> {
    if (!this.supported)
      return null
    try {
      return await (navigator as any).serial.requestPort()
    }
    catch {
      return null
    }
  },
}

// ── Desktop shell (Electron) ──────────────────────────────────────────────────

export interface DesktopInfo {
  version: string
  port: number
  dev: boolean
  /** Node's process.platform: 'win32', 'darwin' or 'linux'. Absent in older builds. */
  platform?: string
  /** This machine's IPv4 addresses, physical adapters first. */
  lan: readonly { name: string, address: string }[]
  /**
   * Controls for the frameless main window, whose title bar the page draws
   * (TitleBar.vue). Null in any other desktop window.
   */
  window: DesktopWindow | null
  /** Discord Rich Presence, owned by the main process. Null in any other desktop window. */
  presence: DesktopPresence | null
  /** The app's own EroScripts session. Null in any other desktop window, and in older builds. */
  eroscripts?: DesktopEroScripts | null
  /** The desktop app's Bluetooth chooser. Absent in older builds. */
  bluetooth?: DesktopBluetooth
  /** The pop-out player's window. Main window only; absent in older builds. */
  popout?: DesktopPopout
  /** Updates from GitHub Releases. Main window only; absent in older builds. */
  updates?: DesktopUpdates
  /** The icon in the tray, and closing the window to it (desktop/tray.mjs). Main window only; absent in older builds. */
  tray?: DesktopTray
  /** fetch() from the main process, for plugins (desktop/netbridge.mjs). */
  net?: DesktopNet
  /** Plugins' answers on the LAN server (desktop/pluginhttp.mjs). Main window only; absent before 2.2. */
  http?: DesktopHttp
  /** Files and programs for plugins: claim() answers once, then null (src/plugins/host.ts takes it). Main window only; absent before 2.6. */
  pluginHost?: { claim: () => DesktopPluginHost | null }
  /** Plugins loaded from a folder (desktop/devplugins.mjs). Main window only; absent in older builds. */
  plugins?: DesktopPlugins
  /** Web views for plugins (desktop/webview.mjs). Main window only; absent in older builds. */
  web?: DesktopWeb
  /** Files on disk: their paths, and the Recycle Bin. Main window only; absent before 2.0.2. */
  files?: DesktopFiles
  /** TCode over UDP (desktop/tcodenet.mjs). Main window only; absent before 2.2. */
  tcode?: DesktopTcode
  /** The headset player's HTTPS server (desktop/xr.mjs). Main window only; absent before 2.3. */
  xr?: DesktopXr
  /** The Handy on the local network (desktop/handylan.mjs). Main window only; absent in older builds. */
  handyLan?: DesktopHandyLan
  /** The OFS WebSocket server for device players (desktop/ofs.mjs). Main window only; absent in older builds. */
  ofs?: DesktopOfs
  /** Converting videos to H.264 with ffmpeg (desktop/ffmpeg.mjs). Main window only; absent before 2.3.4. */
  convert?: DesktopConvert
}

export interface FfmpegStatus {
  installed: boolean
  installing: boolean
  version: string | null
  /** playhound's own copy, rather than one installed on the system. */
  own: boolean
  /** Whether there is an official build to fetch here, and about how big it is (MB). */
  canFetch: boolean
  mb: number | null
}

export interface DesktopConvert {
  status: () => Promise<FfmpegStatus | null>
  install: () => Promise<FfmpegStatus | { error: string }>
  run: (path: string) => Promise<{ ok: true, error?: undefined } | { error: string, code?: string | null }>
  finish: (path: string) => Promise<{ name: string, keptOriginal: boolean, error: string } | { error: string, name?: undefined }>
  discard: (path: string) => Promise<void>
  cancel: () => void
  onProgress: (cb: (path: string, fraction: number | null, speed: number | null) => void) => () => void
}

/** The headset player's server, as the main window sees it. */
export interface XrServerState {
  on: boolean
  port: number
  /** Where a headset opens it, one per LAN address (the first is the likeliest). */
  urls: string[]
  /** The pairing code shown in the app. */
  code: string
  /** Headsets paired so far. */
  paired: number
  /** Headset pages connected right now. */
  headsets: number
  /** Why it could not start, or ''. */
  error: string
}

export interface DesktopXr {
  start: (on: boolean) => Promise<XrServerState>
  state: () => Promise<XrServerState>
  newCode: () => Promise<XrServerState>
  forget: () => Promise<XrServerState>
  setMedia: (list: { id: string, path: string, name: string }[]) => Promise<boolean>
  send: (msg: unknown) => void
  onState: (cb: (s: XrServerState) => void) => () => void
  onMessage: (cb: (msg: any) => void) => () => void
}

/** A device player connected to the OFS server; `devices` once it speaks ofs-ws-extended (funlink's OfsPlayer). */
export interface OfsPlayer {
  id: string
  application?: string
  version?: string
  extended: boolean
  features: string[]
  devices?: {
    outputs: { id: string, kind: string, detail: string, status: string, error: string | null, rate: number | null, axes: { axis: string, enabled: boolean, minimum: number, maximum: number }[] }[]
    axes: { axis: string, name: string, script: string | null, motionProvider: string | null, link: string | null, syncing: boolean }[]
    playback: { media: string | null, playing: boolean, position: number, duration: number | null, speed: number } | null
  }
}

export interface OfsServerState {
  on: boolean
  extended: boolean
  /** Such as ws://127.0.0.1:21234/ofs, while on. */
  endpoint: string
  /** Why it could not start, or ''. */
  error: string
  players: OfsPlayer[]
}

export type OfsMessage
  = | { op: 'media', path: string | null }
    | { op: 'duration' | 'time' | 'speed', value: number }
    | { op: 'playing', value: boolean }
    | { op: 'script' | 'live', name: string, actions: { at: number, pos: number }[] }
    | { op: 'remove', name: string }
    | { op: 'clear' }
    | { op: 'range', output: string, axis: string, minimum: number, maximum: number }

export interface DesktopOfs {
  start: (on: boolean, extended: boolean) => Promise<OfsServerState>
  send: (msg: OfsMessage) => void
  onState: (cb: (s: OfsServerState) => void) => () => void
  onCommand: (cb: (c: { player: string, name: string, data: any }) => void) => () => void
}

export interface DesktopHandyLan {
  /** This computer's IPv4 addresses now, likeliest first. */
  addresses: () => Promise<string[]>
  /** Listen for the Handy at this address; `moved`: this computer no longer has it. */
  open: (at: { host: string, port: number, path: string }) => Promise<{ error?: string, moved?: boolean }>
  send: (data: Uint8Array) => void
  close: () => void
  onUp: (cb: (up: boolean) => void) => () => void
  onMessage: (cb: (data: Uint8Array) => void) => () => void
}

export interface DesktopTcode {
  udpOpen: (host: string, port: number) => Promise<{ id: number, address: string, error?: undefined } | { error: string, id?: undefined, address?: undefined }>
  udpSend: (id: number, text: string) => void
  udpClose: (id: number) => void
  onUdpError: (cb: (id: number, message: string) => void) => () => void
  onUdpMessage: (cb: (id: number, text: string) => void) => () => void
}

export interface DesktopFiles {
  pathOf: (file: File) => string
  trash: (paths: string[]) => Promise<{ failed: { path: string, error: string }[], error?: undefined } | { error: string, failed?: undefined }>
  /**
   * The library's folders (each handle's name and a file in it, relative to
   * it), and whether to watch them: where each is on disk ('' when not found)
   * and whether it is watched. Absent before 2.2.2.
   */
  roots?: (folders: { name: string, probe: string }[], watch: boolean) => Promise<{ paths: string[], watched: boolean[] }>
  /** Show a file in Explorer / Finder (inside a library folder only). Absent before 2.2.2. */
  reveal?: (path: string) => Promise<boolean>
  locate?: (folders: { name: string, probe: string }[]) => Promise<string[]>
  /** Files changed under a watched folder: paths relative to it, or null for "read it all again". Absent before 2.2.2. */
  onChange?: (cb: (root: string, paths: string[] | null) => void) => () => void
}

export interface DesktopWebRect { x: number, y: number, width: number, height: number, radius?: number }

/** What changed about a web view; any subset of WebViewState (src/plugins/types.ts). */
export type DesktopWebPatch = Record<string, unknown>

export interface DesktopWeb {
  create: () => Promise<{ id: number, ublock?: string | null, error?: undefined } | { error: string, id?: undefined }>
  destroy: (id: number) => void
  layout: (id: number, rect: DesktopWebRect | null) => void
  nav: (id: number, action: 'load' | 'back' | 'forward' | 'reload' | 'stop' | 'zoom' | 'shortcuts', arg?: string | number) => void
  panic: (on: boolean) => void
  /** Absent in builds before 2.0.2. */
  listen?: (id: number) => Promise<boolean>
  onState: (cb: (id: number, patch: DesktopWebPatch) => void) => () => void
  onKey: (cb: (key: 'Escape' | 'Backquote' | 'KeyK' | `browser:${string}`) => void) => () => void
  onActivity: (cb: () => void) => () => void
}

type HostAnswer<T> = { value: T, error?: undefined } | { error: string, code?: string | null, value?: undefined }

/** Files and programs for plugins (desktop/pluginhost.mjs), as claim() hands them out. */
export interface DesktopPluginHost {
  /** Count as a click, for fullscreen asked for a while after one. */
  gesture?: () => Promise<void>
  fs: (pluginId: string, op: string, args: unknown[]) => Promise<HostAnswer<unknown>>
  program: (pluginId: string, name: string) => Promise<string | null>
  pickProgram: (pluginId: string, name: string, pluginName: string) => Promise<{ path: string | null, error?: undefined } | { error: string, path?: undefined }>
  forgetProgram: (pluginId: string, name: string) => Promise<void>
  startRun: (runId: string, pluginId: string, name: string, args: string[], cwd: string | null) => Promise<{ ok: true, error?: undefined } | { error: string, code?: string | null }>
  stopRun: (runId: string) => void
  onRun: (cb: (runId: string, kind: 'output' | 'exit', value: string | number | null, extra: string | boolean) => void) => () => void
}

export interface DesktopPlugins {
  devFolders: () => Promise<string[]>
  pickDevFolder: () => Promise<string | null>
  readDevFolder: (folder: string) => Promise<{ files: { path: string, data: Uint8Array }[], error?: undefined } | { error: string, files?: undefined }>
  forgetDevFolder: (folder: string) => Promise<void>
  onDevChange: (cb: (folder: string) => void) => () => void
}

export type UpdateStatus = 'off' | 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'available' | 'error'

export interface UpdateState {
  status: UpdateStatus
  /** The running version. */
  current: string
  /** The new one, once known. */
  version: string | null
  /** Download progress, 0–100. */
  percent: number
  error: string | null
  /** The portable .exe: it can only say a new version is out. */
  portable: boolean
  /**
   * Updates by hand: it only says a new version is out (the portable .exe,
   * the unsigned macOS app, Linux outside an AppImage). Absent in older builds.
   */
  manual?: boolean
  /** Checks on its own (at startup and every few hours). */
  auto: boolean
  /** Where to download it by hand (manual). */
  url: string | null
  /** The release's notes (Markdown), where the updater has them (the Android app). */
  notes?: string | null
}

export interface DesktopNetRequest {
  url: string
  method: string
  headers: [string, string][]
  body: Uint8Array | null
}

export interface DesktopNet {
  fetch: (req: DesktopNetRequest, on: {
    head: (status: number, statusText: string, headers: [string, string][]) => void
    chunk: (data: Uint8Array) => void
    end: () => void
    error: (message: string) => void
  }) => () => void
  /** A TCP connection to this computer or the local network (desktop/netsocket.mjs). Absent before 2.2. */
  socket?: (req: { host: string, port: number }, on: {
    open: (address: string, port: number) => void
    data: (data: Uint8Array) => void
    close: (error: string | null) => void
  }) => { send: (data: Uint8Array) => void, close: () => void }
}

/** A request to a plugin's path on the LAN server (desktop/pluginhttp.mjs). */
export interface DesktopHttpRequest {
  method: string
  /** Path and query, e.g. "/plugins/heresphere/library?x=1". */
  url: string
  headers: [string, string][]
  body: Uint8Array | null
  /** The address it came from. */
  remote: string
}

/** How the page answers one: the head, then a chunk each time it is pulled, then the end. */
export interface DesktopHttpReply {
  head: (status: number, headers: [string, string][]) => void
  chunk: (data: Uint8Array) => void
  end: () => void
  error: (message: string) => void
  /** The connection can take another chunk. */
  onPull: (cb: () => void) => void
  /** The client went away. */
  onAbort: (cb: () => void) => void
}

/** Plugins' answers on the LAN server. Main window only; absent before 2.2. */
export interface DesktopHttp {
  /** Whether any plugin serves anything; resolves the port the paths are on (null when there is no server for them). */
  setOpen: (on: boolean, aliases?: { name: string, owner: string }[]) => Promise<{ port: number | null } | null>
  onRequest: (cb: (req: DesktopHttpRequest, reply: DesktopHttpReply) => void) => () => void
}

export interface DesktopTraySettings {
  /** An icon in the tray (the notification area; the menu bar on macOS). */
  tray: boolean
  /** Closing the window leaves playhound running in the tray. Never on without the icon. */
  closeToTray: boolean
}

export interface DesktopTray {
  settings: () => DesktopTraySettings
  set: (change: Partial<DesktopTraySettings>) => Promise<DesktopTraySettings>
  /** How downloads are going, for the icon's tooltip and menu ('' for nothing). */
  setStatus: (text: string) => void
  /** Calls `cb(viewId)` when the tray's menu asks for a page; returns an unsubscribe. */
  onOpen: (cb: (view: string) => void) => () => void
}

export interface DesktopUpdates {
  state: () => UpdateState
  onState: (cb: (s: UpdateState) => void) => () => void
  check: () => void
  /** Quit, install the downloaded update and start again. */
  install: () => void
  setAuto: (on: boolean) => void
}

export interface DesktopPopoutState {
  clickThrough: boolean
  /** The global key that toggles click-through, as the cheat sheet writes it; null if taken. */
  shortcut: string | null
  /** The window fills its screen. Absent before 2.2.2. */
  fullScreen?: boolean
}

/** A screen the pop-out can fill. */
export interface DesktopDisplay {
  id: number
  /** The monitor's name, when the system gives one; "Screen 2" otherwise. */
  label: string
  /** "2560 × 1440". */
  size: string
  primary: boolean
  /** The pop-out is on it. */
  current: boolean
}

/**
 * The pop-out player's window (see usePopout). The page opens it with
 * window.open; these act on the window the desktop app made for it.
 */
export interface DesktopPopout {
  set: (opts: {
    /** 0.2 – 1. */
    opacity?: number
    /** Mouse goes through to whatever is underneath. */
    clickThrough?: boolean
    /** Out of sight, for panic. */
    hidden?: boolean
    /** The video's width / height, to keep the window that shape. */
    aspect?: number
    /** Fill the screen (ignored before 2.2.2). */
    fullScreen?: boolean
    /** With fullScreen: which screen, by DesktopDisplay.id; the one it is on otherwise. */
    display?: number
  }) => void
  /** The screens there are. Absent before 2.2.2. */
  displays?: () => Promise<DesktopDisplay[]>
  /** Click-through or full screen changed; returns an unsubscribe. */
  onState: (cb: (s: DesktopPopoutState) => void) => () => void
}

export interface DesktopBluetooth {
  /**
   * Say what the next navigator.bluetooth.requestDevice() is for, just before
   * calling it, so the desktop app's chooser words itself right and picks
   * the device used last time for that.
   */
  expect: (kind: 'heart' | 'handy' | 'coyote' | 'ossm') => void
}

export interface DesktopEroScripts {
  status: () => Promise<{ signedIn: boolean } | null>
  login: () => Promise<void>
  logout: () => Promise<void>
  onChange: (cb: (s: { signedIn: boolean }) => void) => () => void
  /**
   * A thread on the forum's own page (`/t/slug/123/last`), in a window of the
   * app signed in with its session, for replying by hand. Absent in older builds.
   */
  open?: (path: string) => Promise<void>
}

export type PresenceStatus = 'off' | 'connecting' | 'connected' | 'no-discord' | 'error'

/** What Rich Presence accepts; the main process sanitises it again. */
export interface PresenceActivity {
  /** 0 Playing, 2 Listening to, 3 Watching. */
  type?: 0 | 2 | 3
  details?: string
  state?: string
  startTimestamp?: number
  endTimestamp?: number
  largeImageKey?: string
  largeImageText?: string
  smallImageKey?: string
  smallImageText?: string
}

export interface DesktopPresence {
  /** Show `activity` for Discord application `clientId`, or clear (and disconnect) with null. */
  set: (clientId: string, activity: PresenceActivity | null) => void
  status: () => { status: PresenceStatus, detail?: string }
  onStatus: (cb: (s: { status: PresenceStatus, detail?: string }) => void) => () => void
}

export interface DesktopWindowState {
  maximized: boolean
  /** OS fullscreen, including the one HTML fullscreen (the video player's) puts the window in. */
  fullScreen: boolean
  /**
   * Minimised or hidden, for the app lock. The page can't tell by itself:
   * the window keeps running at full speed when minimised (it drives
   * hardware), and that also keeps document.hidden false. Absent in older builds.
   */
  minimized?: boolean
}

export interface DesktopWindow {
  /** The window's zoom (1 = 100%, 0 = Auto from the screen), for Settings → Appearance → Interface size; answers the zoom it came to (older builds: nothing). Absent in older builds. */
  setZoom?: (factor: number) => Promise<number | null> | void
  minimize: () => void
  toggleMaximize: () => void
  close: () => void
  state: () => DesktopWindowState
  /** Called on every maximise / minimise / restore / fullscreen change; returns an unsubscribe. */
  onStateChange: (cb: (state: DesktopWindowState) => void) => () => void
}

/**
 * Set by the desktop app's preload (desktop/preload.cjs); null in a browser.
 * The desktop window always runs on localhost, so anything that hands a URL
 * to another device (the phone remote) should take its host from `lan`.
 */
export const desktop: DesktopInfo | null = (globalThis as any).playhoundDesktop ?? null
