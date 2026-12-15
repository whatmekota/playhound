import type { PluginListenerHandle } from '@capacitor/core'
import { registerPlugin } from '@capacitor/core'

/**
 * The app itself, through PhApp (android/…/app/AppPlugin.kt): its version
 * and build, Android's share sheet and Save as screen, installing an update,
 * and what the app lock needs (going out of sight, the fingerprint prompt,
 * FLAG_SECURE).
 */

export interface AppInfo {
  version: string
  code: number
  /** A debug build: signed with the toolchain's key, so a release build cannot update it. */
  debug: boolean
  sdk: number
}

/** What the phone offers for unlocking the app (Android's BiometricManager, fingerprint or face). */
export interface BiometricStatus {
  /** One is set up and usable now. */
  available: boolean
  /** The phone has a sensor for one, set up or not. */
  hardware: boolean
}

interface PhAppPlugin {
  info: () => Promise<AppInfo>
  share: (o: { name: string, mime: string, data: string, title?: string }) => Promise<void>
  /**
   * Android's screen for where a new file goes. `uri` is the file it made
   * (empty), to write through PhFolders' beginWrite; `name` what it is called
   * there. Rejects with code UNAVAILABLE when the phone has no such screen.
   */
  saveAs: (o: { name: string, mime: string }) => Promise<{ cancelled?: boolean, uri?: string, name?: string }>
  downloadUpdate: (o: { url: string, name: string, sha256?: string | null }) => Promise<{ path: string, size: number }>
  cancelUpdate: () => Promise<void>
  canInstall: () => Promise<{ allowed: boolean }>
  installUpdate: (o: { path: string }) => Promise<{ started?: boolean, needsPermission?: boolean }>
  /**
   * Hide Android's bars for the player's fullscreen, or put them back as
   * setBarsHidden has them; `landscape` turns the phone sideways meanwhile.
   */
  setFullscreen: (o: { on: boolean, landscape?: boolean }) => Promise<void>
  /** The status and navigation bars in this colour (#rrggbb); `light` gives them dark icons. */
  setBarColors: (o: { color: string, light: boolean }) => Promise<void>
  /** The status and navigation bars hidden (a swipe in from the edge shows them for a moment), or back. */
  setBarsHidden: (o: { hidden: boolean }) => Promise<void>
  /** The window's last inset changes and the page's room in it, one line each, oldest first (for the report). */
  insetsLog: () => Promise<{ log: string }>
  /** While on, the system Back button sends 'back' here instead of leaving the app (lib/android/back.ts). */
  setBackHandler: (o: { on: boolean }) => Promise<void>
  /** FLAG_SECURE: blank in recent apps, and no screenshots or screen recordings of the app. */
  setSecure: (o: { on: boolean }) => Promise<void>
  biometricStatus: () => Promise<BiometricStatus>
  /** Android's fingerprint / face prompt. `ok` false: "Use PIN", cancelled, or too many tries. */
  authenticate: (o: { title: string, cancel: string }) => Promise<{ ok: boolean, code?: number }>
  addListener: ((event: 'updateProgress', cb: (e: { received: number, total: number }) => void) => Promise<PluginListenerHandle>)
    & ((event: 'fullscreenBack', cb: () => void) => Promise<PluginListenerHandle>)
    & ((event: 'back', cb: () => void) => Promise<PluginListenerHandle>)
    /**
     * The app went out of sight (another app, Home, the screen off) or came
     * back. Unlike the page's visibilitychange, it is told while a session
     * keeps the page running too (session/PhWebView.kt). `own`: leaving for
     * something the app opened itself (a picker, the share sheet).
     */
    & ((event: 'away', cb: (e: { away: boolean, own: boolean }) => void) => Promise<PluginListenerHandle>)
}

export const PhApp = registerPlugin<PhAppPlugin>('PhApp')

let info: Promise<AppInfo> | null = null

export function appInfo(): Promise<AppInfo> {
  info ??= PhApp.info().catch((err) => {
    info = null
    throw err
  })
  return info
}

/** A Blob as base64, for the bridge (which carries strings). */
export async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Android's share sheet for a file: post it, send it, save it where the user likes. */
export async function shareFile(blob: Blob, name: string, title = 'Share'): Promise<void> {
  await PhApp.share({ name, mime: blob.type || 'application/octet-stream', data: await base64Of(blob), title })
}

/** A file is handed to the media server this much at a time. */
const SAVE_PIECE = 8 * 1024 * 1024

/**
 * Save a file where the user picks, through Android's Save as screen
 * (Downloads, Drive, any folder): no storage permission, and nothing is
 * written until they choose. The bytes go to the media server in pieces
 * (AndroidWritable), not over the bridge, so a big backup is no trouble:
 * a few MB a request, read from the Blob as they go, never all of it at once.
 * Resolves with the name it was saved under, or null when they backed out.
 */
export async function saveFileAs(blob: Blob, name: string): Promise<{ name: string } | null> {
  const picked = await PhApp.saveAs({ name, mime: blob.type || 'application/octet-stream' })
  if (picked.cancelled || !picked.uri)
    return null
  const { AndroidWritable, PhFolders } = await import('./folders')
  const out = new AndroidWritable(picked.uri)
  try {
    for (let at = 0; at < blob.size; at += SAVE_PIECE)
      await out.write(blob.slice(at, at + SAVE_PIECE))
    await out.close()
  }
  catch (err) {
    await out.abort().catch(() => {})
    // What the screen made is empty or cut short: better gone than mistaken for the file.
    await PhFolders.remove({ uri: picked.uri }).catch(() => {})
    throw err
  }
  return { name: picked.name || name }
}
