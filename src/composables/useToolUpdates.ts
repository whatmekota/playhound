import { computed, ref } from 'vue'
import { isAndroidApp } from '~/lib/platform'
import { STREAM_PROXY } from './useStreams'
import { toast } from './useToast'
import { useUpdates } from './useUpdates'

/**
 * Updates of the programs playhound keeps beside itself (server/tools.mjs,
 * run by the local backend): sing-box, Xray-core, Intiface Engine, yt-dlp.
 * With the app's own update (useUpdates), what the update icon beside
 * Settings counts, and what Settings → Updates lists. The phone app has
 * none of these programs.
 */

export interface ToolState {
  id: string
  label: string
  what: string
  /** It can run on this computer. */
  supported: boolean
  installed: boolean
  /** False: one found on PATH is used; an update installs playhound's own, which goes first. */
  own: boolean | null
  version: string | null
  /** The newest on GitHub, as last asked. */
  latest: string | null
  /** Its release page. */
  url: string | null
  checkedAt: number | null
  /** A newer version than the one there is out. */
  update: boolean
  installing: boolean
  progress: { received: number, total: number } | null
  error: string | null
}

interface ToolsAnswer {
  tools: ToolState[]
  checking: boolean
  checkedAt: number | null
  error?: string
}

const REFRESH_MS = 10 * 60_000

/** Each program, as the backend last said; empty where there is no backend (the phone app, a browser on its own). */
export const tools = ref<ToolState[]>([])
export const toolsCheckedAt = ref<number | null>(null)
export const toolsChecking = ref(false)
/** Updates being installed, by id (the page's own record, between asking and the answer). */
export const toolsUpdating = ref<string[]>([])

/** The programs with an update out. */
export const toolUpdates = computed(() => tools.value.filter(t => t.update))

async function call(path: string, post = false): Promise<ToolsAnswer> {
  const res = await fetch(`${STREAM_PROXY}${path}`, post ? { method: 'POST' } : {})
  const out = await res.json().catch(() => ({})) as ToolsAnswer
  if (Array.isArray(out?.tools)) {
    tools.value = out.tools
    toolsCheckedAt.value = out.checkedAt ?? null
  }
  if (!res.ok)
    throw new Error(out?.error ?? `The local backend answered ${res.status}`)
  return out
}

/** Ask the backend how the programs are, without asking GitHub. */
export async function refreshTools(): Promise<void> {
  if (isAndroidApp)
    return
  try {
    await call('/updates')
  }
  catch {}
}

/** Ask GitHub for the newest versions now (Check now). */
export async function checkToolsNow(): Promise<void> {
  if (isAndroidApp || toolsChecking.value)
    return
  toolsChecking.value = true
  try {
    await call('/updates/check', true)
  }
  catch (e: any) {
    toast.error('Could not check the programs for updates', { detail: e?.message })
  }
  finally {
    toolsChecking.value = false
  }
}

/** Get or update one program; says how it went. */
export async function updateToolNow(id: string): Promise<boolean> {
  if (toolsUpdating.value.includes(id))
    return false
  const label = tools.value.find(t => t.id === id)?.label ?? id
  toolsUpdating.value = [...toolsUpdating.value, id]
  // How far a download is (Intiface Engine says): asked for while it runs.
  const poll = setInterval(() => void refreshTools(), 700)
  try {
    await call(`/updates/${encodeURIComponent(id)}/install`, true)
    const now = tools.value.find(t => t.id === id)
    toast.success(now?.version ? `${label} ${now.version} is installed` : `${label} is installed`, { icon: 'i-carbon-checkmark' })
    return true
  }
  catch (e: any) {
    toast.error(`${label} was not updated`, { detail: e?.message })
    return false
  }
  finally {
    clearInterval(poll)
    toolsUpdating.value = toolsUpdating.value.filter(x => x !== id)
    void refreshTools()
  }
}

/** Every program with an update, one after another. */
export async function updateAllTools(): Promise<void> {
  for (const t of toolUpdates.value)
    await updateToolNow(t.id)
}

let started = false

/** From the shell, once: how the programs are now, and again every few minutes (the backend asks GitHub by itself). */
export function startToolUpdates() {
  if (started || isAndroidApp)
    return
  started = true
  void refreshTools()
  setInterval(() => void refreshTools(), REFRESH_MS)
}

/** What the update icon beside Settings counts: the app's own update, and each program's. */
export function useUpdateCount() {
  const app = useUpdates()
  return computed(() => (app.offer.value ? 1 : 0) + toolUpdates.value.length)
}
