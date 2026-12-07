import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEYS } from '~/lib/persist'

/**
 * useAutoblow against a pretend Autoblow cloud (a fake fetch): discovery, a
 * VacuGlide or a VacuPump that keeps its state, answers 502 out of online
 * mode, 429 when told to, and never sees a real request.
 */

type AxisTap = (channel: string, position: number, intervalMs: number) => void
let axisTap: AxisTap | null = null
vi.mock('~/composables/useTCode', () => ({
  addAxisListener: (fn: AxisTap) => {
    axisTap = fn
    return () => {
      axisTap = null
    }
  },
}))

const TOKEN = 'ab-SECRET-token-123456'

interface Call { method: string, path: string, body: any, token: string | undefined }

function fakeCloud(deviceType = 'vacuglide') {
  const dev = {
    deviceType,
    online: true,
    mode: deviceType === 'vacupump' ? 'IDLE' : 'ONLINE_CONNECTED',
    speed: 0,
    plus: false,
    minus: false,
    target: 0,
    /** Answer 429 to this many requests. */
    limit: 0,
    /** Never answer this many requests (they time out). */
    hang: 0,
  }
  const calls: Call[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const glide = () => ({ operationalMode: dev.mode, targetSpeed: dev.speed, strokePlusValve: dev.plus, strokeMinusValve: dev.minus })
  const pump = () => ({ operationalMode: dev.mode, targetVacuumKpa: dev.target, currentVacuumKpa: dev.target })
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const u = new URL(url)
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const token = (init.headers as Record<string, string>)?.['x-device-token']
    calls.push({ method: init.method ?? 'GET', path: u.hostname.startsWith('latency') ? 'discover' : u.pathname.slice(1), body, token })
    if (dev.hang > 0) {
      dev.hang--
      return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }
    if (dev.limit > 0) {
      dev.limit--
      return json({ error: 'Too many requests' }, 429)
    }
    if (token !== TOKEN)
      return json({ connected: false })
    if (u.hostname.startsWith('latency'))
      return json(dev.online ? { connected: true, cluster: 'eu-central-1.autoblowapi.com', deviceType: dev.deviceType } : { connected: false })
    if (!dev.online)
      return json({ error: 'Device not connected' }, 502)
    const p = u.pathname.slice(1)
    switch (p) {
      case 'vacuglide/info':
      case 'vacupump/info':
        return json({ firmwareVersion: 101, firmwareStatus: 'UP_TO_DATE', deviceType: dev.deviceType })
      case 'vacuglide/state': return json(glide())
      case 'vacuglide/target-speed':
        dev.speed = body.targetSpeed
        dev.mode = 'TARGET_SPEED_PLAYING'
        return json(glide())
      case 'vacuglide/target-speed/stop':
        dev.speed = 0
        dev.mode = 'TARGET_SPEED_PAUSED'
        return json(glide())
      case 'vacuglide/valve/stroke-plus':
        dev.plus = body.valveState
        return json(glide())
      case 'vacuglide/valve/stroke-minus':
        dev.minus = body.valveState
        return json(glide())
      case 'vacupump/state': return json(pump())
      case 'vacupump/manual/target':
        if (body.targetVacuumKpa > 0 || body.targetVacuumKpa < -60)
          return json({ error: { message: 'targetVacuumKpa out of range' } }, 400)
        dev.target = body.targetVacuumKpa
        return json(pump())
      case 'vacupump/manual/start':
        dev.mode = 'MANUAL'
        return json(pump())
      case 'vacupump/manual/stop':
        dev.mode = 'IDLE'
        return json(pump())
    }
    return json({ error: 'not found' }, 404)
  })
  return {
    dev,
    calls,
    fetch,
    commands: () => calls.filter(c => c.method === 'PUT'),
    after: (n: number) => calls.slice(n),
  }
}

let cloud: ReturnType<typeof fakeCloud>
let logged: string[]

async function load() {
  vi.resetModules()
  const mod = await import('~/composables/useAutoblow')
  const { usePlayerStore } = await import('~/stores/playerStore')
  return { mod, player: usePlayerStore() }
}

async function connected(deviceType = 'vacuglide') {
  cloud = fakeCloud(deviceType)
  vi.stubGlobal('fetch', cloud.fetch)
  const { mod, player } = await load()
  const ab = mod.useAutoblow()
  ab.token.value = `  ${TOKEN} `
  await ab.connect()
  await vi.advanceTimersByTimeAsync(0)
  return { mod, ab, player }
}

/** A stroke a second over the full range, every frame, as a script sends it. */
async function strokeFor(ms: number, hz = 1) {
  const t0 = performance.now()
  for (let t = 0; t < ms; t += 20) {
    axisTap?.('L0', 0.5 - 0.5 * Math.cos(((t0 + t) / 1000) * Math.PI * 2 * hz), 0)
    await vi.advanceTimersByTimeAsync(20)
  }
}

async function holdFor(ms: number, pos = 0.5) {
  for (let t = 0; t < ms; t += 20) {
    axisTap?.('L0', pos, 0)
    await vi.advanceTimersByTimeAsync(20)
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  localStorage.clear()
  setActivePinia(createPinia())
  logged = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useAutoblow: VacuGlide', () => {
  it('connects through discovery, reads info and state, and sends nothing until Start', async () => {
    const { ab } = await connected()
    expect(ab.autoblow.status).toBe('connected')
    expect(ab.autoblow.kind).toBe('vacuglide')
    expect(cloud.calls.map(c => c.path)).toEqual(['discover', 'vacuglide/info', 'vacuglide/state'])
    expect(cloud.calls.every(c => c.token === TOKEN)).toBe(true)
    // The token is kept trimmed under its own key; the settings never hold it.
    expect(localStorage.getItem(KEYS.autoblowToken.key)).toContain(TOKEN)
    expect(localStorage.getItem(KEYS.autoblow.key) ?? '').not.toContain(TOKEN)
    await strokeFor(3000)
    expect(cloud.commands()).toEqual([])
  })

  it('says the Ultra isn\'t supported yet, and names a type it doesn\'t know', async () => {
    let r = await connected('autoblow-ultra')
    expect(r.ab.autoblow.status).toBe('idle')
    expect(r.ab.autoblow.error).toMatch(/Ultra isn't supported yet/)
    r = await connected('vacuflux')
    expect(r.ab.autoblow.error).toMatch(/vacuflux/)
  })

  it('follows the pace up to the max, never under the floor, and stops once it holds still', async () => {
    const { ab } = await connected()
    ab.setMaxSpeed(60)
    expect(await ab.start()).toBe(true)
    await strokeFor(4000)
    const speeds = cloud.commands().filter(c => c.path === 'vacuglide/target-speed').map(c => c.body.targetSpeed)
    expect(speeds.length).toBeGreaterThan(0)
    expect(Math.max(...speeds)).toBeLessThanOrEqual(60)
    expect(Math.min(...speeds)).toBeGreaterThanOrEqual(5)
    // Full range once a second is 200 units a second: a third of 600, a third of the max.
    expect(cloud.dev.speed).toBeGreaterThanOrEqual(15)
    expect(cloud.dev.speed).toBeLessThanOrEqual(25)
    // Throttled: never two speed changes within 500 ms.
    const sets = cloud.commands().filter(c => c.path === 'vacuglide/target-speed')
    expect(sets.length).toBeLessThanOrEqual(8)
    await holdFor(1400)
    expect(cloud.dev.speed).toBeGreaterThan(0)
    await holdFor(400)
    expect(cloud.dev.speed).toBe(0)
    expect(cloud.dev.mode).toBe('TARGET_SPEED_PAUSED')
    expect(ab.armed.value).toBe(true)
  })

  it('stops at once on pause, and on panic, which also needs Start again', async () => {
    const { ab, mod, player } = await connected()
    player.isPlaying = true
    await ab.start()
    await strokeFor(2000)
    expect(cloud.dev.speed).toBeGreaterThan(0)
    player.isPlaying = false
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.dev.speed).toBe(0)
    player.isPlaying = true
    await strokeFor(2500)
    expect(cloud.dev.speed).toBeGreaterThan(0)
    const n = cloud.calls.length
    mod.autoblowPanic()
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.after(n).some(c => c.path === 'vacuglide/target-speed/stop')).toBe(true)
    expect(cloud.dev.speed).toBe(0)
    expect(ab.armed.value).toBe(false)
    expect(ab.stoppedBy.value).toBe('panic')
    await strokeFor(3000)
    expect(cloud.dev.speed).toBe(0)
  })

  it('loses the device at its next request (a health read within 5 s) once it leaves online mode, and stops asking', async () => {
    const { ab } = await connected()
    await ab.start()
    await strokeFor(2000)
    cloud.dev.online = false
    await strokeFor(5500)
    expect(ab.autoblow.status).toBe('lost')
    expect(ab.armed.value).toBe(false)
    expect(ab.stoppedBy.value).toBe('offline')
    expect(ab.autoblow.error).toMatch(/left online mode/)
    const n = cloud.calls.length
    await strokeFor(30_000)
    expect(cloud.calls.length).toBe(n)
  })

  it('backs off after a 429: only stops go, and a stop that meets one is tried again', async () => {
    const { ab } = await connected()
    await ab.start()
    await strokeFor(1500)
    cloud.dev.limit = 2
    const n = cloud.calls.length
    await strokeFor(3000)
    expect(ab.autoblow.rateWaitMs).toBeGreaterThan(0)
    const during = cloud.after(n).filter(c => c.path === 'vacuglide/target-speed')
    expect(during.length).toBeLessThanOrEqual(2)
    // Stop meets the second 429 (or none left): it gets through within a few seconds anyway.
    ab.stop()
    await vi.advanceTimersByTimeAsync(4000)
    expect(cloud.dev.speed).toBe(0)
    // Nothing else during the back-off; no tight loop.
    const m = cloud.calls.length
    await holdFor(5000)
    expect(cloud.calls.length - m).toBeLessThanOrEqual(1)
  })

  it('pulses a valve open and shut again, and still shuts it when the open gets no answer', async () => {
    const { ab } = await connected()
    const n = cloud.calls.length
    const p = ab.pulseValve('longer')
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.dev.plus).toBe(true)
    await vi.advanceTimersByTimeAsync(299)
    expect(cloud.dev.plus).toBe(true)
    await vi.advanceTimersByTimeAsync(10)
    await p
    expect(cloud.dev.plus).toBe(false)
    expect(cloud.after(n).map(c => [c.path, c.body?.valveState])).toEqual([
      ['vacuglide/valve/stroke-plus', true],
      ['vacuglide/valve/stroke-plus', false],
    ])
    // The open reaches the device but its answer is lost.
    cloud.dev.hang = 1
    const m = cloud.calls.length
    const q = ab.pulseValve('shorter')
    await vi.advanceTimersByTimeAsync(6000)
    await q
    expect(cloud.after(m).map(c => [c.path, c.body?.valveState])).toEqual([
      ['vacuglide/valve/stroke-minus', true],
      ['vacuglide/valve/stroke-minus', false],
    ])
    expect(cloud.dev.minus).toBe(false)
    // Nothing moves a valve by itself.
    const k = cloud.calls.length
    await ab.start()
    await strokeFor(5000)
    ab.stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(cloud.after(k).some(c => c.path.includes('valve'))).toBe(false)
  })

  it('tests gently for a few seconds, only while nothing plays', async () => {
    const { ab } = await connected()
    ab.setMaxSpeed(15)
    expect(await ab.test()).toBe(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(cloud.dev.speed).toBe(15)
    await vi.advanceTimersByTimeAsync(3000)
    expect(cloud.dev.speed).toBe(0)
    expect(ab.testing.value).toBe(false)
    // With a stroke coming in, it says to pause first.
    const run = strokeFor(1000)
    await vi.advanceTimersByTimeAsync(100)
    expect(await ab.test()).toBe(false)
    expect(ab.autoblow.error).toMatch(/Pause first/)
    await run
  })

  it('never puts the token in an error, the state or the console', async () => {
    const { ab } = await connected()
    await ab.start()
    await strokeFor(1000)
    cloud.dev.hang = 3
    await strokeFor(20_000)
    expect(ab.autoblow.status).toBe('lost')
    expect(JSON.stringify(ab.autoblow)).not.toContain(TOKEN)
    expect(logged.join('\n')).not.toContain(TOKEN)
    expect(logged.join('\n')).not.toContain('SECRET')
  })
})

describe('useAutoblow: VacuPump', () => {
  it('starts manual mode at 0, deepens a little at a time to the max, and lets the vacuum out before stopping', async () => {
    const { ab } = await connected('vacupump')
    ab.setMaxVacuum(9)
    expect(await ab.start()).toBe(true)
    expect(cloud.commands().map(c => [c.path, c.body?.targetVacuumKpa])).toEqual([
      ['vacupump/manual/target', 0],
      ['vacupump/manual/start', undefined],
    ])
    await strokeFor(12_000, 2)
    const targets = cloud.commands().filter(c => c.path === 'vacupump/manual/target').map(c => -c.body.targetVacuumKpa).slice(1)
    expect(targets.length).toBeGreaterThan(1)
    expect(Math.max(...targets)).toBeLessThanOrEqual(9)
    expect(targets[0]).toBeLessThanOrEqual(3)
    for (let i = 1; i < targets.length; i++)
      expect(targets[i]! - targets[i - 1]!).toBeLessThanOrEqual(3)
    expect(cloud.dev.target).toBeLessThan(0)

    const n = cloud.calls.length
    ab.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.dev.target).toBe(0)
    expect(cloud.dev.mode).toBe('MANUAL')
    await vi.advanceTimersByTimeAsync(3000)
    expect(cloud.dev.mode).toBe('IDLE')
    expect(cloud.after(n).map(c => c.path)).toEqual(['vacupump/manual/target', 'vacupump/manual/stop'])
  })

  it('lets the vacuum out when the stroke holds still, and keeps trying a release that meets a 429', async () => {
    const { ab, mod } = await connected('vacupump')
    await ab.start()
    await strokeFor(8000, 2)
    expect(cloud.dev.target).toBeLessThan(0)
    await holdFor(3200)
    expect(cloud.dev.target).toBe(0)
    expect(cloud.dev.mode).toBe('MANUAL')
    await strokeFor(6000, 2)
    expect(cloud.dev.target).toBeLessThan(0)
    cloud.dev.limit = 2
    mod.autoblowPanic()
    await vi.advanceTimersByTimeAsync(5000)
    expect(cloud.dev.target).toBe(0)
    await vi.advanceTimersByTimeAsync(3500)
    expect(cloud.dev.mode).toBe('IDLE')
    expect(ab.stoppedBy.value).toBe('panic')
  })
})
