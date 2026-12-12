import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectPath } from '~/lib/directPath'
import { KEYS } from '~/lib/persist'

/**
 * A plugin's path (motion.direct) on the Handy, against a stand-in for
 * Handy's cloud API: it goes out as a script (HSP: setup, then a play
 * carrying the path's points), not as one live move a tenth of a second,
 * and a video's script is left alone meanwhile.
 */

interface Call { method: string, path: string, body: any }
let calls: Call[] = []

function handyFetch() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(/^https:\/\/www\.handyfeeling\.com\/api\/handy-rest\/v3/, '')
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const result
      = path === '/servertime'
        ? { server_time: Date.now() }
        : path === '/connected'
          ? { connected: true }
          : path === '/info'
            ? { fw_status: 0, hw_model_name: 'Handy', fw_version: '4.0.0' }
            : path === '/hsp/setup'
              ? { max_points: 400 }
              : {}
    return new Response(JSON.stringify(path === '/servertime' ? result : { result }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
}

/** Lets watchers and the command queue run. */
async function settle() {
  for (let i = 0; i < 10; i++)
    await new Promise(r => setTimeout(r, 0))
}

describe('the Handy plays a plugin\'s path as a script', () => {
  beforeEach(() => {
    calls = []
    localStorage.clear()
    localStorage.setItem(KEYS.handyKey.key, 'test-key')
    localStorage.setItem(KEYS.handyAppId.key, 'test-app')
    vi.stubGlobal('fetch', handyFetch())
    vi.resetModules()
    setActivePinia(createPinia())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('streams the path\'s points (HSP), even with Whole script picked, and lets go when it ends', async () => {
    localStorage.setItem(KEYS.handyProtocol.key, 'hssp')
    const { useHandy } = await import('~/composables/useHandy')
    const handy = useHandy()
    await handy.connect()
    expect(handy.connected.value).toBe(true)
    expect(handy.mode.value).toBe('hssp')

    const t0 = performance.now()
    const path = new DirectPath(0.5)
    // Strokes of 150 ms: far quicker than ten live moves a second can draw.
    path.play([{ at: 0, pos: 0 }, { at: 150, pos: 100 }, { at: 300, pos: 0 }].map(a => ({ at: a.at, pos: a.pos / 100 })), true, t0)
    calls = []
    for (let f = 0; f < 6; f++) {
      handy.followPath(path.script(t0 + f * 16), t0 + f * 16)
      await settle()
    }
    expect(handy.followingPath.value).toBe(true)
    expect(handy.mode.value).toBe('hsp')
    const paths = calls.map(c => `${c.method} ${c.path}`)
    expect(paths).toContain('PUT /hsp/setup')
    const play = calls.find(c => c.path === '/hsp/play')
    expect(play).toBeTruthy()
    // The play carries the path's points: every top and bottom, 150 ms apart
    // (within the stroke range, and as deep as the speed limit lets them be).
    const pts = play!.body.add.points as { t: number, x: number }[]
    expect(pts.length).toBeGreaterThan(10)
    for (let i = 1; i < 8; i++) {
      expect(pts[i]!.t - pts[i - 1]!.t).toBe(150)
      expect(i % 2 ? pts[i]!.x > pts[i - 1]!.x : pts[i]!.x < pts[i - 1]!.x).toBe(true)
    }
    expect(pts.every(p => p.x >= 0 && p.x <= 100)).toBe(true)
    // Nothing went live.
    expect(paths.some(p => p.startsWith('PUT /hdsp'))).toBe(false)

    // The path ends: the Handy stops and is back to the user's protocol.
    calls = []
    handy.followPath(null)
    await settle()
    expect(handy.followingPath.value).toBe(false)
    expect(handy.mode.value).toBe('hssp')
    expect(calls.map(c => `${c.method} ${c.path}`)).toContain('PUT /hsp/stop')
  })

  it('a video\'s follow() is ignored while a path has the Handy', async () => {
    const { useHandy } = await import('~/composables/useHandy')
    const handy = useHandy()
    await handy.connect()
    const t0 = performance.now()
    const path = new DirectPath(0.5)
    path.play([{ at: 500, pos: 1 }, { at: 1000, pos: 0 }], false, t0)
    handy.followPath(path.script(t0), t0)
    await settle()
    handy.followPath(path.script(t0 + 16), t0 + 16)
    await settle()
    const played = calls.filter(c => c.path === '/hsp/play').length
    // A video asking for its own time far away would seek: it is not listened to.
    handy.follow({ playing: true, at: 90_000, rate: 1, hold: 0 })
    await settle()
    expect(calls.filter(c => c.path === '/hsp/play').length).toBe(played)
  })
})
