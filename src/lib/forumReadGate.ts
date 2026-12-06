import { FORUM_READ_BUDGET } from './eroscripts'
import { KEYS } from './persist'

/**
 * The view's and plugins' forum reads go through here. A 429 holds them all for
 * a while, and that pause survives a restart.
 */
interface GateState {
  /** No forum read before this time. */
  pausedUntil: number
  /** 429s in a row, each after the pause before it was over. */
  strikes: number
}

/** True for a path the proxy passes to the forum. Its other routes (Pixeldrain, streams, its own settings) are not forum reads. */
export function isForumReadPath(path: string): boolean {
  return !/^\/(?:pd(?:-resolve|-stream)?\/|media\/|ytdlp\/|(?:resolve|config|register)(?:[/?]|$))/.test(path)
}

export function createReadGate({ now = Date.now }: { now?: () => number } = {}) {
  const { pause } = FORUM_READ_BUDGET
  // Only for a state that could not be written (full storage).
  let unsaved: GateState | null = null

  function load(): GateState {
    let s: any = unsaved
    try {
      s ??= JSON.parse(localStorage.getItem(KEYS.esReadGate.key) ?? 'null')
    }
    catch {}
    return {
      pausedUntil: Number.isFinite(s?.pausedUntil) ? s.pausedUntil : 0,
      strikes: Number.isFinite(s?.strikes) ? s.strikes : 0,
    }
  }

  function save(s: GateState) {
    try {
      localStorage.setItem(KEYS.esReadGate.key, JSON.stringify(s))
      unsaved = null
    }
    catch {
      unsaved = s
    }
  }

  /** How long forum reads are still held, in ms. */
  const pausedFor = () => Math.max(0, load().pausedUntil - now())

  /** The answer to a read while they are held: a 429 saying for how long. */
  function held(): Response {
    return new Response(JSON.stringify({ error: 'rate limited' }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': String(Math.ceil(pausedFor() / 1000)) },
    })
  }

  async function limited(res: Response) {
    const header = Number(res.headers.get('retry-after'))
    const asked = header > 0 ? header : Number((await res.json().catch(() => null))?.extras?.wait_seconds)
    const s = load()
    // Reads that were in flight together are one 429, not several in a row.
    if (s.pausedUntil <= now())
      s.strikes++
    const backoff = Math.min(pause.firstMs * 2 ** Math.max(0, s.strikes - 1), pause.maxMs)
    s.pausedUntil = Math.max(s.pausedUntil, now() + Math.max(backoff, asked > 0 ? Math.ceil(asked) * 1000 : 0))
    save(s)
  }

  /** One forum read: not sent while held, and a 429 in answer holds the next ones. */
  async function read<T extends Response>(send: () => Promise<T>): Promise<T | Response> {
    if (pausedFor() > 0)
      return held()
    const res = await send()
    if (res.status === 429) {
      await limited(res)
      return held()
    }
    if (res.ok) {
      const s = load()
      if (s.strikes && s.pausedUntil <= now())
        save({ ...s, strikes: 0 })
    }
    return res
  }

  return { read, pausedFor }
}

export const forumReadGate = createReadGate()
