import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEYS } from '~/lib/persist'

/**
 * useCoyote against a pretend Coyote 3 on a pretend navigator.bluetooth: the
 * box applies B0 and BF the way the protocol document says, answers with B1,
 * and the test can turn its wheel or drop the link.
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

class FakeChar extends EventTarget {
  value: DataView | null = null
  properties = { write: true, writeWithoutResponse: true, read: true, notify: true }
  constructor(private onWrite: (b: Uint8Array) => void = () => {}) {
    super()
  }

  emit(bytes: Uint8Array) {
    this.value = new DataView(bytes.buffer)
    this.dispatchEvent(new Event('characteristicvaluechanged'))
  }

  async writeValueWithoutResponse(d: Uint8Array) {
    this.onWrite(new Uint8Array(d))
  }

  async writeValueWithResponse(d: Uint8Array) {
    this.onWrite(new Uint8Array(d))
  }

  async readValue() {
    this.emit(Uint8Array.of(77))
    return this.value!
  }

  async startNotifications() {
    return this
  }

  async stopNotifications() {
    return this
  }
}

/** The box: strengths, soft limits, everything written to it. */
function fakeCoyote() {
  const box = { a: 13, b: 9, limitA: 200, limitB: 200, writes: [] as Uint8Array[], mute: false }
  const notify = new FakeChar()
  const write = new FakeChar((b) => {
    box.writes.push(b)
    if (b[0] === 0xBF) {
      box.limitA = b[1]!
      box.limitB = b[2]!
      box.a = Math.min(box.a, box.limitA)
      box.b = Math.min(box.b, box.limitB)
      return
    }
    if (b[0] !== 0xB0)
      return
    const seq = b[1]! >> 4
    const set = (mode: number, cur: number, v: number, limit: number) => {
      if (v > 200)
        v = 0
      const next = mode === 3 ? v : mode === 1 ? cur + v : mode === 2 ? cur - v : cur
      return Math.max(0, Math.min(limit, next))
    }
    const was = { a: box.a, b: box.b }
    box.a = set((b[1]! >> 2) & 3, box.a, b[2]!, box.limitA)
    box.b = set(b[1]! & 3, box.b, b[3]!, box.limitB)
    if (seq && !box.mute && (box.a !== was.a || box.b !== was.b || ((b[1]! & 0xF) !== 0)))
      queueMicrotask(() => notify.emit(Uint8Array.of(0xB1, seq, box.a, box.b)))
  })
  const battery = new FakeChar()
  const services: Record<string, Record<string, FakeChar>> = {
    '0000180c-0000-1000-8000-00805f9b34fb': { '0000150a-0000-1000-8000-00805f9b34fb': write, '0000150b-0000-1000-8000-00805f9b34fb': notify },
    '0000180a-0000-1000-8000-00805f9b34fb': { '00001500-0000-1000-8000-00805f9b34fb': battery },
  }
  const device = new EventTarget() as EventTarget & { name: string, gatt: any }
  device.name = '47L121000'
  device.gatt = {
    connected: false,
    async connect() {
      this.connected = true
      return this
    },
    disconnect() {
      if (!this.connected)
        return
      this.connected = false
      device.dispatchEvent(new Event('gattserverdisconnected'))
    },
    async getPrimaryService(uuid: string) {
      const chars = services[uuid]
      if (!chars)
        throw new DOMException('no service', 'NotFoundError')
      return { getCharacteristic: async (c: string) => chars[c] }
    },
  }
  return {
    box,
    device,
    /** The box's wheel turned on channel A or B: a B1 with sequence 0. */
    wheel(ch: 'a' | 'b', v: number) {
      box[ch] = Math.min(v, ch === 'a' ? box.limitA : box.limitB)
      notify.emit(Uint8Array.of(0xB1, 0, box.a, box.b))
    },
    drop() {
      device.gatt.disconnect()
    },
    b0s: () => box.writes.filter(w => w[0] === 0xB0),
    bfs: () => box.writes.filter(w => w[0] === 0xBF),
  }
}

let fake: ReturnType<typeof fakeCoyote>
let hidden = false

async function load() {
  vi.resetModules()
  return import('~/composables/useCoyote')
}

/** The stroke going up and down, a stroke a second, as the script would send it each frame. */
async function strokeFor(ms: number, from = 0) {
  for (let t = from; t < from + ms; t += 20) {
    axisTap?.('L0', 0.5 - 0.5 * Math.cos((t / 1000) * Math.PI * 2), 20)
    await vi.advanceTimersByTimeAsync(20)
  }
}

const isSilent = (b: Uint8Array) => b.slice(8, 12).every(v => v === 0) && b.slice(16, 20).every(v => v === 0)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  localStorage.clear()
  setActivePinia(createPinia())
  fake = fakeCoyote()
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(navigator, 'bluetooth', {
    configurable: true,
    value: { requestDevice: vi.fn(async () => fake.device), getAvailability: async () => true },
  })
})

afterEach(() => {
  vi.useRealTimers()
  // @ts-expect-error test cleanup
  delete navigator.bluetooth
})

async function connected() {
  const mod = await load()
  const co = mod.useCoyote()
  await co.connect()
  await vi.advanceTimersByTimeAsync(0)
  return { mod, co }
}

describe('useCoyote', () => {
  it('connects with the soft limits first, then both channels to 0 and silence', async () => {
    const { co } = await connected()
    expect(co.coyote.status).toBe('connected')
    expect(co.armed.value).toBe(false)
    expect(navigator.bluetooth.requestDevice).toHaveBeenCalledWith(expect.objectContaining({
      filters: [{ namePrefix: '47L121' }],
      optionalServices: expect.arrayContaining(['0000180c-0000-1000-8000-00805f9b34fb', '0000180a-0000-1000-8000-00805f9b34fb']),
    }))
    const [first, second] = fake.box.writes
    expect([...first!]).toEqual([0xBF, 20, 20, 160, 160, 0, 0])
    expect(second![0]).toBe(0xB0)
    expect(second![1]! & 0xF).toBe(0xF)
    expect([second![2], second![3]]).toEqual([0, 0])
    expect(isSilent(second!)).toBe(true)
    expect(fake.box).toMatchObject({ a: 0, b: 0, limitA: 20, limitB: 20 })
    expect(co.coyote.battery).toBe(77)
    // Nothing else goes out until Start, once the zero is confirmed.
    await vi.advanceTimersByTimeAsync(1000)
    const n = fake.box.writes.length
    await vi.advanceTimersByTimeAsync(2000)
    expect(fake.box.writes.length).toBe(n)
  })

  it('remembers the max, the mapping and the swap, never whether it was on', async () => {
    const { co } = await connected()
    co.setMax('a', 35)
    co.setMapping('split')
    co.setSwap(true)
    await co.start()
    await vi.advanceTimersByTimeAsync(10)
    const saved = JSON.parse(localStorage.getItem(KEYS.coyote.key) ?? '{}')
    expect(saved).toEqual({ maxA: 35, maxB: 20, mapping: 'split', swap: true })
  })

  it('swap A and B: the waveforms crossfade over, and each channel keeps its own strength', async () => {
    const { co } = await connected()
    co.setMax('b', 10)
    await co.start()
    // Balance with the stroke at the bottom: all A.
    const hold = async (ms: number) => {
      for (let t = 0; t < ms; t += 20) {
        axisTap?.('L0', 0, 20)
        await vi.advanceTimersByTimeAsync(20)
      }
    }
    await hold(8000)
    await vi.advanceTimersByTimeAsync(0)
    const a = (w: Uint8Array) => Math.max(...w.slice(8, 12))
    const b = (w: Uint8Array) => Math.max(...w.slice(16, 20))
    const before = fake.b0s().at(-1)!
    expect(a(before)).toBeGreaterThan(90)
    expect(b(before)).toBe(0)
    expect(fake.box).toMatchObject({ a: 20, b: 10 })

    const n = fake.b0s().length
    co.setSwap(true)
    await hold(1000)
    await vi.advanceTimersByTimeAsync(0)
    const after = fake.b0s().at(-1)!
    expect(a(after)).toBe(0)
    expect(b(after)).toBeGreaterThan(90)
    // Over several updates, never a jump, never more than A had.
    const steps = fake.b0s().slice(n)
    for (let i = 1; i < steps.length; i++) {
      expect(Math.abs(b(steps[i]!) - b(steps[i - 1]!))).toBeLessThanOrEqual(30)
      expect(b(steps[i]!)).toBeLessThanOrEqual(a(before))
    }
    expect(fake.box).toMatchObject({ a: 20, b: 10 })
  })

  it('on Start, rises slowly to the max and never past it', async () => {
    const { co } = await connected()
    expect(await co.start()).toBe(true)
    let highest = 0
    for (let i = 0; i < 80; i++) {
      await strokeFor(100, i * 100)
      await vi.advanceTimersByTimeAsync(0)
      highest = Math.max(highest, fake.box.a, fake.box.b)
      // 4 steps a second, from 0.
      expect(fake.box.a).toBeLessThanOrEqual(Math.floor(((i + 1) * 100 / 1000) * 4) + 1)
    }
    expect(highest).toBe(20)
    expect(fake.box).toMatchObject({ a: 20, b: 20 })
    expect(co.coyote.boxA).toBe(20)
    // The waveform is going out by now.
    expect(isSilent(fake.b0s().at(-1)!)).toBe(false)
  })

  it('is silent while nothing moves the stroke', async () => {
    const { co } = await connected()
    await co.start()
    await vi.advanceTimersByTimeAsync(8000)
    const recent = fake.b0s().slice(-20)
    expect(recent.every(isSilent)).toBe(true)
    expect(co.phase.value).toBe('waiting')
  })

  it('panic: both channels to 0 and silence straight away, and off until Start', async () => {
    const { mod, co } = await connected()
    await co.start()
    await strokeFor(8000)
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.box.a).toBe(20)
    const before = fake.box.writes.length
    mod.coyotePanic()
    // No waiting for the next tick: the write is already queued.
    await vi.advanceTimersByTimeAsync(0)
    const zero = fake.box.writes[before]!
    expect(zero[0]).toBe(0xB0)
    expect(zero[1]! & 0xF).toBe(0xF)
    expect([zero[2], zero[3]]).toEqual([0, 0])
    expect(isSilent(zero)).toBe(true)
    expect(fake.box).toMatchObject({ a: 0, b: 0 })
    expect(co.armed.value).toBe(false)
    expect(co.stoppedBy.value).toBe('panic')
    // The stroke carrying on changes nothing.
    await strokeFor(3000)
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.box).toMatchObject({ a: 0, b: 0 })
    const since = fake.box.writes.slice(before)
    expect(since.length).toBeGreaterThan(1)
    expect(since.every(w => w[0] === 0xB0 && isSilent(w))).toBe(true)
    // Once the box is at 0 it rests: nothing more goes out.
    expect(co.coyote.running).toBe(false)
  })

  it('a break in the video (a seek, the end, another video): silent from the next update, strengths kept, and back from silence once it plays', async () => {
    const { co } = await connected()
    const quiet = await import('~/composables/stimQuiet')
    await co.start()
    await strokeFor(8000)
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.box).toMatchObject({ a: 20, b: 20 })
    const intensities = (ws: Uint8Array[]) => ws.flatMap(w => [...w.slice(8, 12), ...w.slice(16, 20)])
    const loud = Math.max(...intensities(fake.b0s().slice(-10)))
    expect(loud).toBeGreaterThan(50)

    // A seek: the video is read but not playing for a moment, and the stroke jumps.
    quiet.quietStim()
    const n = fake.b0s().length
    for (let t = 0; t < 400; t += 20) {
      quiet.stimClock(90_000, 1, false)
      axisTap?.('L0', 1, 20)
      await vi.advanceTimersByTimeAsync(20)
    }
    const during = fake.b0s().slice(n)
    expect(during.length).toBeGreaterThan(2)
    expect(during.every(isSilent)).toBe(true)
    // The strengths are the box's volume: they stay.
    expect(fake.box).toMatchObject({ a: 20, b: 20 })

    // It plays from there: the feeling fades back in from silence, as after Start.
    const m = fake.b0s().length
    for (let t = 0; t < 1000; t += 20) {
      quiet.stimClock(90_000 + t, 1, true)
      axisTap?.('L0', 0.5 - 0.5 * Math.cos((t / 1000) * Math.PI * 2), 20)
      await vi.advanceTimersByTimeAsync(20)
    }
    const back = Math.max(...intensities(fake.b0s().slice(m)))
    expect(back).toBeGreaterThan(0)
    expect(back).toBeLessThan(loud * 0.4)
  })

  it('refuses to start while panicked', async () => {
    const { co } = await connected()
    const { useSafetyStore } = await import('~/stores/safetyStore')
    useSafetyStore().panicked = true
    expect(await co.start()).toBe(false)
    expect(co.coyote.error).toMatch(/Panic/)
    expect(co.armed.value).toBe(false)
  })

  it('stops when playhound goes out of sight', async () => {
    const { co } = await connected()
    await co.start()
    await strokeFor(8000)
    await vi.advanceTimersByTimeAsync(0)
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(co.armed.value).toBe(false)
    expect(co.stoppedBy.value).toBe('hidden')
    expect(fake.box).toMatchObject({ a: 0, b: 0 })
  })

  it('takes the wheel turned down as the new top', async () => {
    const { co } = await connected()
    await co.start()
    await strokeFor(8000)
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.box.a).toBe(20)
    fake.wheel('a', 12)
    await strokeFor(5000, 8000)
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.box.a).toBe(12)
    expect(fake.box.b).toBe(20)
    expect(co.coyote.boxA).toBe(12)
  })

  it('with a box that never answers, still rises one step at a time', async () => {
    const { co } = await connected()
    fake.box.mute = true
    await co.start()
    await strokeFor(20000)
    const setsA = fake.b0s().filter(w => ((w[1]! >> 2) & 3) === 3).map(w => w[2]!)
    for (let i = 1; i < setsA.length; i++)
      expect(setsA[i]! - setsA[i - 1]!).toBeLessThanOrEqual(1)
    expect(Math.max(...setsA)).toBeGreaterThan(3)
    expect(Math.max(...setsA)).toBeLessThanOrEqual(20)
  })

  it('raises the max only once the box has the new soft limit', async () => {
    const { co } = await connected()
    await co.start()
    await strokeFor(8000)
    await vi.advanceTimersByTimeAsync(0)
    co.setMax('a', 30)
    await strokeFor(10000, 8000)
    await vi.advanceTimersByTimeAsync(0)
    const bf = fake.box.writes.findIndex(w => w[0] === 0xBF && w[1] === 30)
    expect(bf).toBeGreaterThan(0)
    const tooSoon = fake.box.writes.slice(0, bf).some(w => w[0] === 0xB0 && ((w[1]! >> 2) & 3) === 3 && w[2]! > 20)
    expect(tooSoon).toBe(false)
    expect(fake.box.a).toBe(30)
    // Lowered: at once, before the box hears the new limit.
    co.setMax('a', 5)
    await strokeFor(100, 18000)
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.box.a).toBe(5)
  })

  it('a dropped link stops it, and reconnecting starts from 0 and off', async () => {
    const { co } = await connected()
    await co.start()
    await strokeFor(8000)
    await vi.advanceTimersByTimeAsync(0)
    fake.drop()
    expect(co.coyote.status).toBe('lost')
    expect(co.armed.value).toBe(false)
    expect(co.stoppedBy.value).toBe('link')
    const n = fake.box.writes.length
    await vi.advanceTimersByTimeAsync(2000)
    expect(fake.box.writes.length).toBe(n)

    // The box kept its strength meanwhile; reconnecting sets it to 0 first.
    fake.box.a = 20
    await co.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    expect(co.coyote.status).toBe('connected')
    expect(co.armed.value).toBe(false)
    const after = fake.box.writes.slice(n)
    expect(after[0]![0]).toBe(0xBF)
    expect([after[1]![2], after[1]![3]]).toEqual([0, 0])
    expect(fake.box.a).toBe(0)
  })

  it('disconnect sends 0 and silence before letting go', async () => {
    const { co } = await connected()
    await co.start()
    await strokeFor(8000)
    await vi.advanceTimersByTimeAsync(0)
    const n = fake.box.writes.length
    const done = co.disconnect()
    await vi.advanceTimersByTimeAsync(400)
    await done
    const zero = fake.box.writes[n]!
    expect(zero[0]).toBe(0xB0)
    expect([zero[1]! & 0xF, zero[2], zero[3]]).toEqual([0xF, 0, 0])
    expect(isSilent(zero)).toBe(true)
    expect(fake.box).toMatchObject({ a: 0, b: 0 })
    expect(fake.device.gatt.connected).toBe(false)
    expect(co.coyote.status).toBe('idle')
  })
})
