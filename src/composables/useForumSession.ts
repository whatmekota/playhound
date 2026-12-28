import type { ForumSend } from '~/lib/eroscripts'
import { computed, ref } from 'vue'
import { useLikes } from '~/composables/useLikes'
import { desktop } from '~/lib/browserApi'
import { forumReadGate, isForumReadPath } from '~/lib/forumReadGate'
import { backgroundLane, deadline, FORUM_READ_TIMEOUT_MS, ForumTimeoutError, routeOf } from '~/lib/forumRequests'
import { KEYS } from '~/lib/persist'
import { isAndroidApp } from '~/lib/platform'

/**
 * The EroScripts session and the way to the forum, for the EroScripts view and
 * for what talks to the forum as the user outside it (the like and Say thanks
 * buttons in a video's info, Stats' suggestions). One session, one transport,
 * one set of like states: a post liked in one place shows as liked in the
 * other, and every forum read waits out the same rate-limit pause.
 *
 * Nothing here reads or writes the forum by itself. The app's session is only
 * asked about (status) once something wants to use it.
 */

export const FORUM_BASE = 'https://discuss.eroscripts.com'
/** The desktop app's forum proxy (es-proxy.mjs); the Android app answers its addresses itself. */
export const FORUM_PROXY = 'http://localhost:7071'

function lsGet(key: string) {
  try {
    return localStorage.getItem(key)
  }
  catch {
    return null
  }
}

/** A pasted _t cookie (the browser build, or an app signed in the old way); '' for none. */
export const sessionCookie = ref(lsGet(KEYS.eroscriptsCookie.key) ?? '')

// The desktop app signs in with a session of its own (the forum's own login
// page, in a window of the app). A pasted cookie is the same session as the
// browser's, and the two log each other out as Discourse swaps the token.
// The Android app does the same with the forum's login page in a WebView of
// its own, and fetches natively (lib/android/net.ts): no local proxy there.
const androidNet = isAndroidApp ? import('~/lib/android/net') : null
export const esApp = desktop?.eroscripts ?? (androidNet
  ? {
      status: async () => (await androidNet).androidEroScripts.status(),
      login: async () => (await androidNet).androidEroScripts.login(),
      logout: async () => (await androidNet).androidEroScripts.logout(),
      onChange: (cb: (s: { signedIn: boolean }) => void) => {
        let off: (() => void) | null = null
        let gone = false
        void androidNet.then((m) => {
          if (!gone)
            off = m.androidEroScripts.onChange(cb) as () => void
        })
        return () => {
          gone = true
          off?.()
        }
      },
      // The forum's pages open in the phone's browser (no window of the app's session there).
      open: undefined,
    }
  : null)

/** Signed in through the app: the proxy then uses that session, and no cookie is sent. */
export const appSignedIn = ref(false)
/** Signed in either way: the app's own session, or a pasted cookie. */
export const forumSignedIn = computed(() => appSignedIn.value || !!sessionCookie.value)
function cookieHeaderNow(): Record<string, string> {
  if (appSignedIn.value || !sessionCookie.value)
    return {}
  return { 'X-ES-Cookie': sessionCookie.value }
}
// (Exported declarations here keep to one name a line: the composables'
// auto-import reads `, word` after one as another export.)
/** The cookie to send, if any: none once the app has its own session. */
export const forumCookieHeader = computed(cookieHeaderNow)

const signInListeners = new Set<() => void>()
let ready: Promise<void> | null = null

/**
 * Resolves once it is known whether the app has its own session, which decides
 * which one a request uses, so nothing goes out before the answer: the first
 * load used to race it, send a stale pasted cookie and fail, and nothing
 * reloaded once the answer came in. The first call asks, and from then on
 * signing in or out anywhere is followed.
 */
export function forumSessionReady(): Promise<void> {
  if (ready)
    return ready
  if (!esApp)
    return (ready = Promise.resolve())
  esApp.onChange((st) => {
    const was = appSignedIn.value
    appSignedIn.value = st.signedIn
    if (st.signedIn && !was)
      signInListeners.forEach(cb => cb())
  })
  ready = esApp.status().then((s) => {
    appSignedIn.value = !!s?.signedIn
  }, () => {})
  return ready
}

/** Calls `cb` when the app signs in to the forum (not on a pasted cookie); returns an unsubscribe. */
export function onForumSignIn(cb: () => void): () => void {
  void forumSessionReady()
  signInListeners.add(cb)
  return () => void signInListeners.delete(cb)
}

/** Opens the forum's login page (a window of the desktop app, a screen of the Android app); false where there is none. */
export function signInToForum(): boolean {
  if (!esApp)
    return false
  void forumSessionReady()
  void esApp.login()
  return true
}

/** The request itself; in the Android app, the app makes it as the proxy would. */
async function transport(url: string, headers: Record<string, string>, init: { method?: string, body?: string, signal?: AbortSignal }): Promise<Response> {
  if (androidNet) {
    const net = await androidNet
    return url.startsWith(FORUM_PROXY) ? net.forumProxyFetch(url, { headers, ...init }) : net.nativeFetch(url, { headers, ...init })
  }
  // A write answered with a redirect (the session was lost) must not be followed to another origin.
  return fetch(url, { headers, ...init, redirect: init.method && init.method !== 'GET' ? 'manual' : 'follow' })
}

/**
 * Which way the proxy reached the forum last (its X-ES-Route: `direct`, a proxy, or null when
 * it does not say). The EroScripts view shows it when it is not the plain way.
 */
export const forumRoute = ref<string | null>(null)

export interface ForumRequestInit {
  method?: string
  body?: string
  /** Stops it (a newer search, Cancel): it then rejects with an AbortError. */
  signal?: AbortSignal
  /** How long it may take before it is aborted and rejects with a ForumTimeoutError; FORUM_READ_TIMEOUT_MS by default. */
  timeoutMs?: number
  /**
   * Nobody is waiting on it on screen (replies, tag suggestions, the streamable check, older
   * pages for the index): it waits for a place in the background lane, so it never takes the
   * connections the open post or a search needs. Its clock starts once it has a place.
   */
  background?: boolean
}

/**
 * A request for the local proxy; a forum read waits out the app's rate-limit pause
 * (forumReadGate.ts). Never waits for good: past its deadline it is aborted, which frees the
 * connection it held, and rejects with a ForumTimeoutError (lib/forumRequests.ts says why that
 * matters). The deadline is left running after the answer starts, so a body that stops coming
 * is cut off too.
 */
export function forumViaProxy(url: string, headers: Record<string, string>, init: ForumRequestInit = {}): Promise<Response> {
  const forumRead = (init.method ?? 'GET') === 'GET' && url.startsWith(FORUM_PROXY) && isForumReadPath(url.slice(FORUM_PROXY.length))
  const ms = init.timeoutMs ?? FORUM_READ_TIMEOUT_MS
  const attempt = async () => {
    const d = deadline(ms, init.signal)
    const send = () => transport(url, headers, { method: init.method, body: init.body, signal: d.signal })
    try {
      const res = await (forumRead ? forumReadGate.read(send) : send())
      const route = url.startsWith(FORUM_PROXY) ? routeOf(res) : null
      if (route)
        forumRoute.value = route
      return res
    }
    catch (e) {
      d.clear()
      throw d.timedOut() ? new ForumTimeoutError(ms) : e
    }
  }
  return init.background ? backgroundLane.run(attempt, init.signal) : attempt()
}

async function sendWrite(method: string, path: string, init: { headers: Record<string, string>, body?: string }): Promise<Response> {
  await forumSessionReady()
  return forumViaProxy(`${FORUM_PROXY}${path}`, init.headers, { method, body: init.body })
}
/** A forum write (likes, bookmarks) in whichever transport is in use. */
export const forumSend: ForumSend = sendWrite

/** One forum read as the user, as JSON or not: the raw response, so a 429 or a 404 can be told apart. Gives up after FORUM_READ_TIMEOUT_MS. */
export async function forumRead(path: string, signal?: AbortSignal): Promise<Response> {
  await forumSessionReady()
  return forumViaProxy(`${FORUM_PROXY}${path}`, { Accept: 'application/json', ...forumCookieHeader.value }, { signal })
}

/** Likes, wherever they are given: one request per click (useLikes). */
export const forumLikes = useLikes({
  send: forumSend,
  cookie: () => forumCookieHeader.value['X-ES-Cookie'] ?? '',
  signedIn: () => forumSignedIn.value,
})
