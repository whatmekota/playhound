// Node 25+ has a localStorage and sessionStorage of its own (Web Storage,
// file-backed, and without --localstorage-file an object with no methods).
// They are already on the global when jsdom's window is copied over, so the
// tests saw Node's instead of jsdom's. Put jsdom's back.
const dom = (globalThis as { jsdom?: { window: Window } }).jsdom
if (dom) {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, name, {
      value: dom.window[name],
      configurable: true,
      writable: true,
    })
  }
}

// The tests never reach a playhound running on this computer: its local
// backend (7071) forwards what it doesn't know to the forum with the user's
// session, and keeps their real downloads. To a test the backend is simply
// not there, as on a machine without the app; a test that wants answers
// stubs fetch itself (vi.stubGlobal), which replaces this.
const liveFetch = globalThis.fetch
if (liveFetch) {
  const LIVE_APP = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(?:7071|6969)(?:\/|$)/i
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    return LIVE_APP.test(url) ? Promise.reject(new TypeError('fetch failed')) : liveFetch(input, init)
  }) as typeof fetch
}
