import { useLocalStorage } from '@vueuse/core'
import { computed, ref } from 'vue'
import { KEYS } from '~/lib/persist'
import { isAndroidApp } from '~/lib/platform'
import { STREAM_PROXY } from './useStreams'

/**
 * playhound's own Intiface Engine (server/intiface.mjs, run by the local
 * backend): the toys connect with nothing else open. Downloaded the first
 * time it's needed, started on the way to connecting, stopped on Disconnect
 * and when playhound closes. 'central' is the other way, by hand: Intiface
 * Central (or any Buttplug server) started by the user, reached at the
 * address typed in the Device panel. The phone app has only that one: the
 * engine runs on a PC.
 */

export type IntifaceMode = 'engine' | 'central'

export interface EngineSettings {
  mode: IntifaceMode
  /** What the engine looks for, as Intiface Central's settings. */
  bluetooth: boolean
  serial: boolean
  dongle: boolean
  lovenseConnect: boolean
  gamepad: boolean
  /** Reachable from other devices on the network (the phone app), not only this computer. */
  allInterfaces: boolean
}

export interface EngineStatus {
  supported: boolean
  installed: boolean
  installing: boolean
  progress: { received: number, total: number } | null
  version: string | null
  running: boolean
  port: number | null
  url: string | null
  /** The usual port was taken (Intiface Central running, most likely), so it runs on another. */
  portTaken: boolean
  allInterfaces: boolean
  lan: string[]
  error: string | null
}

export const ENGINE_DEFAULTS: EngineSettings = {
  mode: 'engine',
  bluetooth: true,
  serial: true,
  dongle: true,
  lovenseConnect: false,
  gamepad: false,
  allInterfaces: false,
}

const POLL_MS = 400
/** The port the engine asks for first: Intiface Central's, so other apps find it where they look. */
export const ENGINE_PORT = 12345

/** Whoever already connected to an Intiface of their own (its address is kept once it worked) stays with it. */
function startMode(): IntifaceMode {
  try {
    if (localStorage.getItem(KEYS.buttplugEngine.key) === null && localStorage.getItem(KEYS.buttplugUrl.key))
      return 'central'
  }
  catch {}
  return ENGINE_DEFAULTS.mode
}

// Made apart from its export: the auto-import scanner reads names after commas on an export line as more exports.
const stored = useLocalStorage<EngineSettings>(KEYS.buttplugEngine.key, { ...ENGINE_DEFAULTS, mode: startMode() }, { mergeDefaults: true })
export const engineSettings = stored

/** What the backend says, or null before it was asked (or when it can't be reached). */
export const engineStatus = ref<EngineStatus | null>(null)
/** Starting it (and downloading it first, when it isn't there yet). */
export const engineStarting = ref(false)

/** The built-in engine can run here: the desktop app's backend has a build of it for this computer. */
export const engineAvailable = computed(() => !isAndroidApp && !!engineStatus.value?.supported)
/** Connecting goes through the built-in engine rather than to the address typed. */
export const usesEngine = computed(() => engineAvailable.value && engineSettings.value.mode === 'engine')

/** Bumped by every stop, so a start under way knows it was overtaken. */
let stops = 0

export class EngineError extends Error {
  constructor(message: string, readonly code: string | null = null) {
    super(message)
  }
}

async function call(path: string, body?: unknown): Promise<EngineStatus> {
  const res = await fetch(`${STREAM_PROXY}${path}`, body === undefined
    ? {}
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (typeof out?.supported === 'boolean')
    engineStatus.value = out as EngineStatus
  if (!res.ok)
    throw new EngineError(out?.error ?? `The local backend answered ${res.status}`, out?.code ?? null)
  return out as EngineStatus
}

/** Ask the backend how the engine is, without changing anything. */
export async function refreshEngine(): Promise<EngineStatus | null> {
  if (isAndroidApp)
    return null
  try {
    return await call('/intiface')
  }
  catch {
    engineStatus.value = null
    return null
  }
}

/** Keep the status (the download's progress) fresh while `work` runs. */
async function polling<T>(work: Promise<T>): Promise<T> {
  const timer = setInterval(() => void call('/intiface').catch(() => {}), POLL_MS)
  try {
    return await work
  }
  finally {
    clearInterval(timer)
  }
}

function engineOptions(s: EngineSettings) {
  const { mode: _mode, ...rest } = s
  return rest
}

/**
 * The address to connect to: the built-in engine's, started (and downloaded
 * first, when missing) on the way; null when the address typed is to be used
 * (Intiface Central chosen, the phone app, or no backend to run it).
 */
export async function engineAddress(): Promise<string | null> {
  if (isAndroidApp || engineSettings.value.mode !== 'engine')
    return null
  if (!engineStatus.value)
    await refreshEngine()
  if (!engineStatus.value?.supported)
    return null
  engineStarting.value = true
  const stopped = stops
  try {
    const st = await polling(call('/intiface/start', { ...engineOptions(engineSettings.value), install: true }))
    // Stop came while it was starting (or downloading): it must not stay up, holding the toys.
    if (stopped !== stops) {
      await call('/intiface/stop', {}).catch(() => {})
      throw new EngineError('Stopped')
    }
    if (!st.url)
      throw new EngineError('Intiface Engine did not say where it listens')
    return st.url
  }
  finally {
    engineStarting.value = false
  }
}

/** Stop the built-in engine (it lets go of the toys, for other apps). */
export async function stopEngine() {
  stops++
  if (!engineStatus.value?.running && !engineStarting.value)
    return
  await call('/intiface/stop', {}).catch(() => {})
}

/** Download the engine now (or a newer one), rather than on the next connect. */
export async function installEngine() {
  await polling(call('/intiface/install', {}))
}

/** "3.1 of 7.0 MB" while it downloads, else null. */
export const engineDownload = computed(() => {
  const st = engineStatus.value
  if (!st?.installing || !st.progress)
    return null
  const mb = (n: number) => (n / 1048576).toFixed(1)
  const { received, total } = st.progress
  return {
    value: total ? received / total : undefined,
    text: total ? `${mb(received)} of ${mb(total)} MB` : received ? `${mb(received)} MB` : 'Asking GitHub…',
  }
})
