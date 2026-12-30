import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOssmMover, OSSM_COMMAND, OSSM_KNOB, OSSM_LATENCY, OSSM_SERVICE, OSSM_STATE, parseOssmSettings, parseOssmState, settingCommands } from '~/lib/ossm'

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
})
afterEach(() => vi.useRealTimers())

function mover() {
  const sent: [number, number][] = []
  const m = createOssmMover((c) => {
    const [, p, ms] = c.split(':')
    sent.push([Number(p), Number(ms)])
  })
  return { m, sent }
}

describe('the moves', () => {
  it('never sends the same position twice in a row, nor 0 first', () => {
    const { m, sent } = mover()
    m.move(0, 300)
    vi.advanceTimersByTime(1500)
    for (const p of [0.01, 0.012, 0.5, 0.5, 0.504, 1, 1, 0, 0]) {
      m.move(p, 300)
      vi.advanceTimersByTime(300)
    }
    expect(sent.map(s => s[0])).toEqual([1, 50, 100, 0])
  })

  it('goes gently after a start or a halt, then as asked', () => {
    const { m, sent } = mover()
    m.move(1, 100)
    expect(sent.at(-1)).toEqual([100, 800])
    vi.advanceTimersByTime(1100)
    m.move(0, 200)
    expect(sent.at(-1)).toEqual([0, 200])
    vi.advanceTimersByTime(200)
    m.halt()
    m.move(1, 200)
    expect(sent.at(-1)).toEqual([100, 800])
  })

  it('a long move goes in pieces that arrive on time, and a halt ends it', () => {
    const { m, sent } = mover()
    m.move(1, 100)
    vi.advanceTimersByTime(1100)
    m.move(0, 4000)
    vi.advanceTimersByTime(3900)
    expect(sent.slice(1)).toEqual([[75, 1000], [50, 1000], [25, 1000], [0, 1000]])
    vi.advanceTimersByTime(200)
    m.move(1, 4000)
    vi.advanceTimersByTime(1500)
    const n = sent.length
    m.halt()
    vi.advanceTimersByTime(5000)
    expect(sent).toHaveLength(n)
  })

  it('odd numbers send nothing', () => {
    const { m, sent } = mover()
    m.move(Number.NaN, 100)
    m.move(0.5, Number.POSITIVE_INFINITY)
    expect(sent).toEqual([])
  })
})

it('reads its state, cut short too', () => {
  expect(parseOssmState('{"timestamp":1,"state":"streaming.idle","speed":40,"sessionId":"a-b"}')).toEqual({ state: 'streaming.idle', speed: 40, session: 'a-b' })
  expect(parseOssmState('{"timestamp":1,"state":"menu.idle","spe')).toEqual({ state: 'menu.idle', speed: null, session: null })
  expect(parseOssmState('ok:boot')).toBeNull()
})

it('the settings are checked, and speed goes last', () => {
  expect(parseOssmSettings({ maxSpeed: 400, depth: 'x', stroke: 0, knobLimits: 'no' })).toEqual({ maxSpeed: 100, depth: 50, stroke: 5, knobLimits: true })
  expect(settingCommands(parseOssmSettings(null)).at(-1)).toBe('set:speed:50')
})

/** A pretend OSSM: its firmware's commands and states, as its state machine has them. */
class FakeOssm {
  log: string[] = []
  state = 'menu.idle'
  homed = true
  knob = 0
  knobLimits = true
  speed = 0
  session = 0
  listeners: Record<string, ((ev: any) => void)[]> = {}
  gatt: any
  name = 'OSSM'
  private stateChar: any

  constructor(readonly service = OSSM_SERVICE) {
    const char = (write?: (s: string) => void) => {
      const fns: ((ev: any) => void)[] = []
      const c: any = {
        properties: { writeWithoutResponse: true },
        value: null,
        fns,
        addEventListener: (_: string, f: any) => fns.push(f),
        removeEventListener: () => fns.splice(0),
        startNotifications: async () => c,
        readValue: async () => new DataView(new TextEncoder().encode(this.json()).buffer),
        writeValueWithResponse: async (b: BufferSource) => write?.(new TextDecoder().decode(b)),
        writeValueWithoutResponse: async (b: BufferSource) => write?.(new TextDecoder().decode(b)),
      }
      return c
    }
    this.stateChar = char()
    const chars: Record<string, any> = {
      [OSSM_COMMAND]: char(s => this.command(s)),
      [OSSM_STATE]: this.stateChar,
      [OSSM_KNOB]: char(s => (this.knobLimits = s === 'true')),
      [OSSM_LATENCY]: char(),
    }
    this.gatt = {
      connected: false,
      connect: async () => {
        this.gatt.connected = true
        return {
          getPrimaryService: async (u: string) => {
            if (u !== this.service)
              throw new Error('No such service')
            return { getCharacteristic: async (id: string) => chars[id] ?? Promise.reject(new Error('none')) }
          },
        }
      },
      disconnect: () => {
        if (!this.gatt.connected)
          return
        this.gatt.connected = false
        for (const f of [...(this.listeners.gattserverdisconnected ?? [])]) f({})
      },
    }
  }

  addEventListener(t: string, f: any) { (this.listeners[t] ??= []).push(f) }
  removeEventListener(t: string, f: any) { this.listeners[t] = (this.listeners[t] ?? []).filter(x => x !== f) }

  json() { return JSON.stringify({ timestamp: 1, state: this.state, speed: this.speed, sessionId: `s${this.session}` }) }

  to(state: string) {
    this.state = state
    this.stateChar.value = new DataView(new TextEncoder().encode(this.json()).buffer)
    for (const f of [...this.stateChar.fns]) f({ target: this.stateChar })
  }

  streaming() {
    if (this.knob > 0) {
      this.to('streaming.preflight')
      return
    }
    this.session++
    this.speed = 0
    this.to('streaming.idle')
  }

  command(s: string) {
    this.log.push(s)
    if (s === 'go:menu' && this.state !== 'homing.forward')
      this.to('menu.idle')
    if (s === 'go:streaming' && this.state === 'menu.idle')
      this.homed ? this.streaming() : this.to('homing.forward')
  }
}

describe('the link', () => {
  async function linked(box: FakeOssm) {
    vi.resetModules()
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => box } })
    const { setActivePinia: activate, createPinia: create } = await import('pinia')
    activate(create())
    const mod = await import('~/composables/useOssm')
    const ossm = mod.useOssm()
    await ossm.connect()
    await vi.advanceTimersByTimeAsync(50)
    return { ossm, mod }
  }
  const settle = (ms = 50) => vi.advanceTimersByTimeAsync(ms)
  afterEach(() => {
    delete (navigator as any).bluetooth
  })

  it('connecting moves nothing; Start sets the range before the speed, then moves go', async () => {
    const box = new FakeOssm()
    const { ossm } = await linked(box)
    expect(ossm.connected.value).toBe(true)
    ossm.move(1, 500)
    await settle()
    expect(box.log).toEqual([])
    ossm.start()
    await settle()
    expect(box.log).toEqual(['go:streaming', 'set:depth:50', 'set:stroke:100', 'set:sensation:100', 'set:buffer:25', 'set:speed:50'])
    expect(ossm.ready.value).toBe(true)
    ossm.move(1, 500)
    await settle()
    expect(box.log.at(-1)).toBe('stream:95:800') // the stroke axis's own range ends at 95%
  })

  it('panic puts it in its menu, and nothing goes until Start', async () => {
    const box = new FakeOssm()
    const { ossm, mod } = await linked(box)
    ossm.start()
    await settle()
    ossm.move(1, 5000)
    await settle()
    mod.ossmPanic()
    ossm.move(0, 500)
    await settle(5000)
    expect(box.log.at(-1)).toBe('go:menu')
    expect(ossm.ossm.stoppedBy).toBe('panic')
  })

  it('homes first when it has to, and waits for its knob', async () => {
    const box = new FakeOssm()
    box.homed = false
    box.knob = 30
    const { ossm } = await linked(box)
    ossm.start()
    await settle()
    expect(ossm.ossm.phase).toBe('homing')
    box.homed = true
    box.streaming()
    await settle()
    expect(ossm.ossm.phase).toBe('knob')
    box.knob = 0
    box.streaming()
    await settle()
    expect(ossm.ready.value).toBe(true)
  })

  it('homing stopped by hand is not started again', async () => {
    const box = new FakeOssm()
    box.homed = false
    const { ossm } = await linked(box)
    ossm.start()
    await settle()
    box.to('menu.idle')
    await settle(5000)
    expect(ossm.ossm.phase).toBe('stopped')
    expect(box.log).toEqual(['go:streaming'])
  })

  it('stopped on the machine stops here, and a dropped link does not come back by itself', async () => {
    const box = new FakeOssm()
    const { ossm } = await linked(box)
    ossm.start()
    await settle()
    box.to('menu.idle')
    await settle()
    expect(ossm.ossm.stoppedBy).toBe('machine')
    ossm.start()
    await settle(400)
    expect(ossm.ready.value).toBe(true)
    box.gatt.disconnect()
    expect(ossm.ossm.status).toBe('lost')
    expect(ossm.ready.value).toBe(false)
  })

  it('leaves another mode first, with a moment between', async () => {
    const box = new FakeOssm()
    box.state = 'streaming.idle'
    const { ossm } = await linked(box)
    ossm.start()
    await settle(100)
    expect(box.log).toEqual(['go:menu'])
    await settle(400)
    expect(box.log.slice(0, 3)).toEqual(['go:menu', 'go:streaming', 'set:depth:50'])
    expect(ossm.ready.value).toBe(true)
  })

  it('gives up when it never starts, and says so', async () => {
    const box = new FakeOssm()
    box.state = 'update.idle'
    const { ossm } = await linked(box)
    ossm.start()
    await settle(16_000)
    expect(ossm.ossm.stoppedBy).toBe('timeout')
  })

  it('says so for the XToys firmware', async () => {
    const { ossm } = await linked(new FakeOssm('e5560000-6a2d-436f-a43d-82eab88dcefd'))
    expect(ossm.connected.value).toBe(false)
    expect(ossm.ossm.error).toMatch(/XToys firmware/)
  })
})
