import type { ResolvedStream, StreamSource } from '~/lib/streamHosts'
import type { StreamStar } from '~/stores/playbackStore'
import { ref } from 'vue'
import { abortReason, backgroundLane, deadline, isAbort, RESOLVE_TIMEOUT_MS, routeOf, waitWords } from '~/lib/forumRequests'
import { isAndroidApp, MISSING } from '~/lib/platform'
import { friendlyResolveError } from '~/lib/streamHosts'
import { usePlaybackStore } from '~/stores/playbackStore'

/** es-proxy.mjs: the desktop app runs it, and so do start.bat and `pnpm dev:proxy`. */
export const STREAM_PROXY = 'http://localhost:7071'

export class StreamError extends Error {
  constructor(message: string, readonly code: 'needs-ytdlp' | 'no-proxy' | 'desktop-only' | null = null) {
    super(message)
  }
}

interface YtdlpState {
  installed: boolean
  installing: boolean
  version?: string | null
}

/** Shared yt-dlp state, so one install shows everywhere a link waits for it. */
export const ytdlp = ref<YtdlpState | null>(null)

async function call(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${STREAM_PROXY}${path}`, init)
  }
  catch (e) {
    // Stopped (by the caller, or by its deadline) is not a missing proxy.
    if (init?.signal?.aborted || isAbort(e))
      throw init?.signal?.aborted ? abortReason(init.signal) : e
    throw new StreamError(MISSING.streaming, 'no-proxy')
  }
}

export interface ResolveOptions {
  /** Stops it: the post it was for was left. Rejects with an AbortError then. */
  signal?: AbortSignal
  /**
   * Nobody clicked for it (a post resolving its links as it opens): it waits for a place in
   * the background lane (lib/forumRequests.ts), so it never takes the connections a post or a
   * search is waiting for.
   */
  background?: boolean
  /** How long it may take; RESOLVE_TIMEOUT_MS by default. */
  timeoutMs?: number
}

/** A resolved link, and which way the proxy reached its host when it says (X-PH-Route). */
export type Resolved = ResolvedStream & { route?: string | null }

/**
 * Turn a link from a post into playable streams, through the proxy. The
 * Android app has no proxy: it resolves in the page (lib/android/hosts.ts)
 * and streams through its own loopback server; yt-dlp sites stay desktop-only.
 *
 * Never waits for good: past its deadline it fails with a StreamError saying
 * so (a host that does not answer is not a dead link), and a `signal` stops it.
 */
export function resolveStream(url: string, opts: ResolveOptions = {}): Promise<Resolved> {
  const attempt = () => resolveNow(url, opts)
  return opts.background ? backgroundLane.run(attempt, opts.signal) : attempt()
}

async function resolveNow(url: string, opts: ResolveOptions): Promise<Resolved> {
  const ms = opts.timeoutMs ?? RESOLVE_TIMEOUT_MS
  const d = deadline(ms, opts.signal, 'The video host')
  const late = () => new StreamError(`The video host did not answer within ${waitWords(ms)}: it may be slow, or blocked on this network. Try again, or set up another route in Settings → Network`)
  try {
    if (isAndroidApp) {
      const { resolveHere } = await import('~/lib/android/hosts')
      // The app's resolver takes no signal: the wait is given up, and what it does meanwhile is let go.
      const stopped = new Promise<never>((_, reject) => d.signal.addEventListener('abort', () => reject(abortReason(d.signal)), { once: true }))
      try {
        return await Promise.race([resolveHere(url), stopped])
      }
      catch (e: any) {
        if (d.signal.aborted)
          throw d.timedOut() ? late() : abortReason(d.signal)
        throw new StreamError(friendlyResolveError(e?.message ?? 'Could not resolve'), e?.code === 'desktop-only' ? 'desktop-only' : null)
      }
    }
    let res: Response
    let body: any
    try {
      res = await call(`/resolve?url=${encodeURIComponent(url)}`, { signal: d.signal })
      body = await res.json().catch((e) => {
        if (d.signal.aborted)
          throw e
        return {}
      })
    }
    catch (e) {
      if (d.timedOut())
        throw late()
      throw e
    }
    if (!res.ok)
      throw new StreamError(body.error ? friendlyResolveError(body.error) : `The proxy answered ${res.status}`, body.code === 'needs-ytdlp' ? 'needs-ytdlp' : null)
    return { ...(body as ResolvedStream), route: routeOf(res, 'x-ph-route') }
  }
  finally {
    d.clear()
  }
}

export async function refreshYtdlp() {
  if (isAndroidApp) {
    ytdlp.value = { installed: false, installing: false }
    return ytdlp.value
  }
  const res = await call('/ytdlp/status')
  ytdlp.value = await res.json()
  return ytdlp.value
}

/** Fetch the official yt-dlp release into playhound's own folder. */
export async function installYtdlp() {
  if (isAndroidApp)
    throw new StreamError('yt-dlp is a desktop program: the Android app cannot run it', 'desktop-only')
  ytdlp.value = { installed: false, installing: true }
  try {
    const res = await call('/ytdlp/install', { method: 'POST' })
    const body = await res.json().catch(() => ({}))
    if (!res.ok)
      throw new StreamError(body.error ?? `The proxy answered ${res.status}`)
    ytdlp.value = body
  }
  catch (e) {
    ytdlp.value = { installed: false, installing: false }
    throw e
  }
}

/**
 * A stream that needs headers the <video> can't send (an API key, a cookie):
 * the proxy fetches it with them, and this is the address to play instead.
 */
export async function proxiedStream(url: string, headers: Record<string, string>, kind: 'file' | 'hls' = 'file'): Promise<string> {
  if (isAndroidApp) {
    const { registerStream } = await import('~/lib/android/net')
    try {
      return await registerStream(url, headers, kind)
    }
    catch (e: any) {
      throw new StreamError(e?.message ?? 'The app could not play that stream')
    }
  }
  const res = await call('/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, headers, kind }) })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || typeof body.url !== 'string')
    throw new StreamError(body.error ?? `The proxy answered ${res.status}`)
  return body.url
}

/**
 * Play one resolved source. The scripts loaded now are unloaded (they are the
 * last video's) unless `keepScripts`: the caller loaded this stream's own.
 */
export function playSource(title: string, source: StreamSource, opts: { keepScripts?: boolean, star?: StreamStar } = {}) {
  return usePlaybackStore().playStream(title, source.url, source.kind, opts)
}
