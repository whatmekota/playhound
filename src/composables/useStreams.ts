import type { ResolvedStream, StreamSource } from '~/lib/streamHosts'
import type { StreamStar } from '~/stores/playbackStore'
import { ref } from 'vue'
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
  catch {
    throw new StreamError(MISSING.streaming, 'no-proxy')
  }
}

/**
 * Turn a link from a post into playable streams, through the proxy. The
 * Android app has no proxy: it resolves in the page (lib/android/hosts.ts)
 * and streams through its own loopback server; yt-dlp sites stay desktop-only.
 */
export async function resolveStream(url: string): Promise<ResolvedStream> {
  if (isAndroidApp) {
    const { resolveHere } = await import('~/lib/android/hosts')
    try {
      return await resolveHere(url)
    }
    catch (e: any) {
      throw new StreamError(friendlyResolveError(e?.message ?? 'Could not resolve'), e?.code === 'desktop-only' ? 'desktop-only' : null)
    }
  }
  const res = await call(`/resolve?url=${encodeURIComponent(url)}`)
  const body = await res.json().catch(() => ({}))
  if (!res.ok)
    throw new StreamError(body.error ? friendlyResolveError(body.error) : `The proxy answered ${res.status}`, body.code === 'needs-ytdlp' ? 'needs-ytdlp' : null)
  return body as ResolvedStream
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
