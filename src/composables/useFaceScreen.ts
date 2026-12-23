import type { FaceMessage } from '~/lib/faceState'
import type { FaceScreenSettings } from '~/lib/kerfusLook'
import { useLocalStorage } from '@vueuse/core'
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue'
import { defaultFaceScreen, normaliseFaceScreen } from '~/lib/kerfusLook'
import { KEYS } from '~/lib/persist'

/**
 * The face on a screen: a window of its own (/face) that can sit on a second
 * monitor, or the Kerfus floating window over the app (KerfusWindow.vue),
 * both showing the Kerfus face.
 *
 * They hear the session over a BroadcastChannel rather than the remote relay,
 * so they need nothing switched on: the main window publishes the same frame
 * it would send the CYD, ten times a second, but only while a face has pinged
 * recently. The floating one is in the main window itself, and listens all the
 * same: a BroadcastChannel reaches every other channel of its name, the same
 * page's too, so both faces take one path and show the same thing, rules'
 * lines included.
 */

export const FACE_CHANNEL = 'playhound-face'

/** A window that has not pinged for this long is gone (closed, or crashed). */
const SCREEN_ALIVE_MS = 5000
export const SCREEN_PING_MS = 2000

export type FaceScreenMsg
  /**
   * `inline`: from the floating face in the main window, not a window of its
   * own (the Face panel's Open / Close face window button is about those).
   */
  = | { type: 'hello' | 'ping' | 'bye', inline?: boolean }
    | { type: 'close' }
    /** `celebrate`: a finish just happened, hearts for as long as it is set. */
    | { type: 'frame', msg: FaceMessage, edging: boolean, celebrate?: boolean }
    /** A line to show under the face for a few seconds (rules). */
    | { type: 'say', text: string }

export type { FaceScreenSettings }

let settings: ReturnType<typeof useLocalStorage<FaceScreenSettings>> | null = null

/**
 * Kerfus's look and mood (lib/kerfusLook.ts). Shared with the face window
 * through localStorage, so a change shows there at once. Whatever was stored
 * is normalised on the way in: an older version's `{ color, led }` keeps
 * those two and gets the rest at their defaults.
 */
export function faceScreenSettings() {
  settings ??= useLocalStorage<FaceScreenSettings>(KEYS.faceScreen.key, defaultFaceScreen(), {
    mergeDefaults: stored => normaliseFaceScreen(stored),
  })
  return settings
}

// ── Main window side ─────────────────────────────────────────────────────────

/** Last sign of life from a face window, and from the floating face. */
const screenSeenAt = ref(0)
const inlineSeenAt = ref(0)
let channel: BroadcastChannel | null = null

/**
 * Listen for faces. Called once by the face link, which the shell starts at
 * startup (useRemoteHost), so it listens whenever the app runs.
 */
export function hostFaceScreens(onHello: () => void) {
  if (channel || typeof BroadcastChannel === 'undefined')
    return
  channel = new BroadcastChannel(FACE_CHANNEL)
  channel.onmessage = (e: MessageEvent<FaceScreenMsg>) => {
    const d = e.data
    const seen = d && 'inline' in d && d.inline ? inlineSeenAt : screenSeenAt
    if (d?.type === 'hello' || d?.type === 'ping') {
      seen.value = performance.now()
      if (d.type === 'hello')
        onHello()
    }
    else if (d?.type === 'bye') {
      seen.value = 0
    }
  }
}

const alive = (at: number, now: number) => at > 0 && now - at < SCREEN_ALIVE_MS

/** Whether some face is listening (a window, or the floating one), as of `now` (performance.now()). */
export function faceScreenOpen(now: number) {
  return alive(screenSeenAt.value, now) || alive(inlineSeenAt.value, now)
}

/** Whether a face window of its own is open (not counting the floating one). */
export function faceWindowOpen(now: number) {
  return alive(screenSeenAt.value, now)
}

export function publishFaceFrame(msg: FaceMessage, edging: boolean, celebrate = false) {
  channel?.postMessage({ type: 'frame', msg, edging, ...(celebrate ? { celebrate } : {}) } satisfies FaceScreenMsg)
}

/**
 * Show a line under the face in any open face window. Returns false when
 * none is open. (The CYD board has no room for text; this is the window only.)
 */
export function sayOnFaceScreen(text: string): boolean {
  if (!channel || !faceScreenOpen(performance.now()))
    return false
  channel.postMessage({ type: 'say', text: text.slice(0, 120) } satisfies FaceScreenMsg)
  return true
}

/** Ask any open face window to close itself (the floating one stays). */
export function closeFaceWindow() {
  channel?.postMessage({ type: 'close' } satisfies FaceScreenMsg)
  screenSeenAt.value = 0
}

/**
 * Open the face window. The desktop app puts it full screen on a second
 * display when there is one; a browser opens a popup to drag there.
 *
 * `noopener` matters: a popup that can reach its opener shares its renderer
 * process, and a face drawn full screen on a second monitor then competes
 * with the player for the same thread. Without the opener it gets a process
 * of its own, and the BroadcastChannel reaches it all the same.
 */
export function openFaceWindow() {
  const url = new URL(`${import.meta.env.BASE_URL}face`, location.href).href
  window.open(url, 'playhound-face', 'popup,noopener,width=960,height=600')
}

// ── Face side ────────────────────────────────────────────────────────────────

/** How long a rule's line stays under the face. */
export const FACE_LINE_MS = 6000

/**
 * The listening end, for whatever draws the face: the /face page, and the
 * floating Kerfus in the main window (`inline`). Says hello, pings while it
 * lives so the main window keeps publishing, and says goodbye when it goes.
 * Call from a component's setup.
 *
 * `onClose` is for a window of its own: the Face panel's Close face window
 * asks for it. The floating face leaves it out and stays.
 */
export function useFaceFeed(opts: { inline?: boolean, onClose?: () => void } = {}) {
  const msg = shallowRef<FaceMessage | null>(null)
  const edging = ref(false)
  /** A finish just happened: hearts. */
  const celebrate = ref(false)
  const lastFrameAt = ref(0)
  const now = ref(performance.now())
  /** A line sent by a rule, shown under the face for a few seconds. */
  const line = ref<string | null>(null)

  /** No frame for a few seconds: the main window is closed, or this one was opened on its own. */
  const connected = computed(() => lastFrameAt.value > 0 && now.value - lastFrameAt.value < 3000)

  const inline = opts.inline ? { inline: true } : {}
  let ch: BroadcastChannel | null = null
  let ping: ReturnType<typeof setInterval> | null = null
  let lineTimer: ReturnType<typeof setTimeout> | null = null

  function say(text: string) {
    line.value = text
    if (lineTimer)
      clearTimeout(lineTimer)
    lineTimer = setTimeout(() => (line.value = null), FACE_LINE_MS)
  }

  function bye() {
    ch?.postMessage({ type: 'bye', ...inline } satisfies FaceScreenMsg)
  }

  if (typeof BroadcastChannel !== 'undefined') {
    ch = new BroadcastChannel(FACE_CHANNEL)
    ch.onmessage = (e: MessageEvent<FaceScreenMsg>) => {
      const d = e.data
      if (d?.type === 'close') {
        opts.onClose?.()
      }
      else if (d?.type === 'say') {
        say(d.text)
      }
      else if (d?.type === 'frame') {
        msg.value = d.msg
        edging.value = d.edging
        celebrate.value = !!d.celebrate
        lastFrameAt.value = performance.now()
      }
    }
    ch.postMessage({ type: 'hello', ...inline } satisfies FaceScreenMsg)
    ping = setInterval(() => {
      now.value = performance.now()
      ch?.postMessage({ type: 'ping', ...inline } satisfies FaceScreenMsg)
    }, SCREEN_PING_MS / 2)
    addEventListener('pagehide', bye)
  }

  function stop() {
    bye()
    if (ping)
      clearInterval(ping)
    if (lineTimer)
      clearTimeout(lineTimer)
    ch?.close()
    ch = null
    removeEventListener('pagehide', bye)
  }
  if (getCurrentScope())
    onScopeDispose(stop)

  return { msg, edging, celebrate, connected, line, bye, stop }
}
