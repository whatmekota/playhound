import { isAndroidApp } from '~/lib/android/detect'
import { desktop } from '~/lib/browserApi'
import { forumReadGate, isForumReadPath } from '~/lib/forumReadGate'

/**
 * The desktop app's forum proxy (es-proxy.mjs), which plugins call for
 * EroScripts, signed in as the app is (Threads does).
 */
const FORUM_PROXY = /^https?:\/\/(?:localhost|127\.0\.0\.1):7071(?:\/|$)/i

/**
 * fetch() for plugins. In the desktop app the request is made by the main
 * process (desktop/netbridge.mjs), so servers that send no CORS headers still
 * answer; the response streams back as it arrives. In a browser it is plain
 * fetch(), CORS and all. A forum read waits out the app's rate-limit pause like
 * any other.
 */
export async function pluginFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (FORUM_PROXY.test(url) && (init.method ?? 'GET').toUpperCase() === 'GET') {
    const { pathname, search } = new URL(url)
    if (isForumReadPath(pathname + search))
      return forumReadGate.read(() => send(url, init))
  }
  return send(url, init)
}

async function send(url: string, init: RequestInit): Promise<Response> {
  const net = desktop?.net
  // The Android app makes it natively (lib/android/net.ts), CORS-free as on the desktop.
  if (!net && isAndroidApp && /^https?:/i.test(url)) {
    const android = await import('~/lib/android/net')
    // It has no forum proxy to call ("playhound's forum connection is not
    // running"): it asks the forum itself, as the EroScripts view does.
    if (FORUM_PROXY.test(url) && (init.method ?? 'GET').toUpperCase() === 'GET')
      return android.forumProxyFetch(url, { headers: Object.fromEntries(new Headers(init.headers)), signal: init.signal ?? undefined })
    // Plugins never get the app's forum session, so their requests carry no cookie jar.
    return android.nativeFetch(url, { ...init, jar: false })
  }
  if (!net)
    return fetch(url, init)

  const req = new Request(url, init)
  if (!/^https?:$/.test(new URL(req.url).protocol))
    return fetch(url, init)
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : new Uint8Array(await req.arrayBuffer())
  const signal = init.signal

  return new Promise<Response>((resolve, reject) => {
    let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null
    let settled = false
    let abort = () => {}
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        ctrl = c
      },
      cancel() {
        abort()
      },
    })
    const fail = (message: string) => {
      const err = message === 'aborted' ? new DOMException('The operation was aborted.', 'AbortError') : new TypeError(`Failed to fetch: ${message}`)
      if (!settled) {
        settled = true
        reject(err)
      }
      else {
        try {
          ctrl?.error(err)
        }
        catch {}
      }
    }
    abort = net.fetch({ url: req.url, method: req.method, headers: [...req.headers], body: body?.byteLength ? body : null }, {
      head(status, statusText, headers) {
        settled = true
        // A Response can't carry a body for these.
        const empty = status === 204 || status === 205 || status === 304
        resolve(new Response(empty ? null : stream, { status, statusText, headers }))
      },
      chunk(data) {
        try {
          ctrl?.enqueue(new Uint8Array(data))
        }
        catch {}
      },
      end() {
        try {
          ctrl?.close()
        }
        catch {}
      },
      error: fail,
    })
    // Fail here at once; the main process is told too, and stops reading.
    const onAbort = () => {
      abort()
      fail('aborted')
    }
    if (signal) {
      if (signal.aborted)
        onAbort()
      else
        signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}
