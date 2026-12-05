import type { StrengthSync } from '~/lib/coyote'
import { describe, expect, it } from 'vitest'
import {
  ACK_TIMEOUT_MS,
  ACK_TRIES,
  COYOTE_BATTERY,
  COYOTE_BATTERY_SERVICE,
  COYOTE_NOTIFY,
  COYOTE_SERVICE,
  COYOTE_WRITE,
  createStrengthSync,
  encodeB0,
  encodeBF,
  hzToFreqByte,
  MODE_KEEP,
  MODE_SET,
  MODE_UP,
  NO_CHANGE,
  onStrengthReport,
  parseB1,
  parseBattery,
  periodToFreqByte,
  planStrength,
  SILENT_WAVE,
} from '~/lib/coyote'

const hex = (b: Uint8Array) => [...b].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase()
const wave = (freq: number[], intensity: number[]) => ({ freq, intensity })

describe('uuids', () => {
  it('are the document\'s 16-bit numbers on the Bluetooth base', () => {
    expect(COYOTE_SERVICE).toBe('0000180c-0000-1000-8000-00805f9b34fb')
    expect(COYOTE_WRITE).toBe('0000150a-0000-1000-8000-00805f9b34fb')
    expect(COYOTE_NOTIFY).toBe('0000150b-0000-1000-8000-00805f9b34fb')
    expect(COYOTE_BATTERY_SERVICE).toBe('0000180a-0000-1000-8000-00805f9b34fb')
    expect(COYOTE_BATTERY).toBe('00001500-0000-1000-8000-00805f9b34fb')
  })
})

describe('encodeB0', () => {
  it('matches the document\'s two-channel examples byte for byte (coyote/v3 No.4)', () => {
    expect(hex(encodeB0(NO_CHANGE, wave([10, 10, 10, 10], [0, 10, 20, 30]), wave([10, 10, 10, 10], [0, 0, 0, 0]))))
      .toBe('B00000000A0A0A0A000A141E0A0A0A0A00000000')
    expect(hex(encodeB0(NO_CHANGE, wave([15, 15, 15, 15], [40, 50, 60, 70]), wave([10, 10, 10, 10], [10, 10, 10, 10]))))
      .toBe('B00000000F0F0F0F28323C460A0A0A0A0A0A0A0A')
    expect(hex(encodeB0(NO_CHANGE, wave([40, 60, 80, 100], [0, 90, 90, 90]), wave([10, 10, 10, 10], [0, 0, 0, 10]))))
      .toBe('B0000000283C5064005A5A5A0A0A0A0A0000000A')
  })

  it('puts the sequence number high and the two strength modes low (No.2 step 4)', () => {
    const b = encodeB0({ seq: 1, modeA: MODE_UP, modeB: MODE_KEEP, a: 10, b: 0 }, wave([40, 60, 80, 100], [100, 90, 90, 90]), SILENT_WAVE)
    // The document mutes B with an invalid byte; the first 12 bytes are the same.
    expect(hex(b).slice(0, 24)).toBe('B0140A00283C5064645A5A5A')
    expect(b[1]).toBe(0x14)
    // 0b1101: A set, B up.
    expect(encodeB0({ seq: 0, modeA: MODE_SET, modeB: MODE_UP, a: 5, b: 8 }, SILENT_WAVE, SILENT_WAVE)[1]).toBe(0x0D)
    expect(encodeB0({ seq: 15, modeA: MODE_SET, modeB: MODE_SET, a: 0, b: 0 }, SILENT_WAVE, SILENT_WAVE)[1]).toBe(0xFF)
  })

  it('is always 20 bytes, and never a byte the box would drop a channel for', () => {
    const b = encodeB0({ seq: 99, modeA: 7, modeB: -1, a: 999, b: -5 }, wave([0, 5, 300, Number.NaN], [-3, 101, 250, 50]), wave([], []))
    expect(b.length).toBe(20)
    expect(b[0]).toBe(0xB0)
    expect(b[1]).toBe(0xFC)
    expect(b[2]).toBe(200)
    expect(b[3]).toBe(0)
    for (const i of [4, 5, 6, 7, 12, 13, 14, 15]) {
      expect(b[i]).toBeGreaterThanOrEqual(10)
      expect(b[i]).toBeLessThanOrEqual(240)
    }
    for (const i of [8, 9, 10, 11, 16, 17, 18, 19])
      expect(b[i]).toBeLessThanOrEqual(100)
    expect([...b.slice(8, 12)]).toEqual([0, 100, 100, 50])
  })

  it('has a silent waveform the box takes as valid: 0A0A0A0A00000000', () => {
    expect(hex(encodeB0(NO_CHANGE, SILENT_WAVE, SILENT_WAVE)).slice(8)).toBe('0A0A0A0A000000000A0A0A0A00000000')
  })
})

describe('encodeBF', () => {
  it('is the soft limits, then the balances for A and B', () => {
    // dungeonctl's test vector.
    expect(hex(encodeBF(200, 200, 160, 0))).toBe('BFC8C8A0A00000')
    expect([...encodeBF(20, 35)]).toEqual([0xBF, 20, 35, 160, 160, 0, 0])
  })

  it('never sends a limit above 200 (out of range would leave the old limit in place)', () => {
    const b = encodeBF(500, -1, 999, -9)
    expect([...b]).toEqual([0xBF, 200, 0, 255, 255, 0, 0])
  })
})

describe('waveform frequency', () => {
  it('follows the document\'s table (coyote/README.md)', () => {
    const table: [number, number][] = [[10, 10], [20, 20], [50, 50], [100, 100], [110, 102], [150, 110], [650, 205], [680, 208], [750, 215]]
    for (const [ms, byte] of table)
      expect(periodToFreqByte(ms)).toBe(byte)
  })

  it('matches both worked examples', () => {
    // Example 2: a straight line in period.
    expect([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map(periodToFreqByte))
      .toEqual([100, 120, 140, 160, 180, 200, 210, 220, 230, 240])
    // Example 1: 1–10 Hz.
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(hzToFreqByte))
      .toEqual([240, 180, 146, 130, 120, 113, 108, 105, 102, 100])
  })

  it('stays in 10–240 whatever it is asked, and slow never turns fast', () => {
    expect(periodToFreqByte(5)).toBe(10)
    expect(periodToFreqByte(5000)).toBe(240)
    expect(periodToFreqByte(Number.NaN)).toBe(10)
    expect(hzToFreqByte(0)).toBe(240)
    expect(hzToFreqByte(0.1)).toBe(240)
    expect(hzToFreqByte(1000)).toBe(10)
  })
})

describe('parsing', () => {
  it('reads B1 as sequence and the two actual strengths, unsigned', () => {
    expect(parseB1(Uint8Array.of(0xB1, 1, 25, 0))).toEqual({ seq: 1, a: 25, b: 0 })
    expect(parseB1(Uint8Array.of(0xB1, 0, 200, 150))).toEqual({ seq: 0, a: 200, b: 150 })
    const view = new DataView(Uint8Array.of(0xFF, 0xB1, 3, 11, 12).buffer, 1)
    expect(parseB1(view)).toEqual({ seq: 3, a: 11, b: 12 })
  })

  it('ignores anything that is not a B1', () => {
    expect(parseB1(Uint8Array.of(0xBE, 0, 1, 2, 3, 4, 5))).toBeNull()
    expect(parseB1(Uint8Array.of(0xB1, 1))).toBeNull()
    expect(parseB1(new Uint8Array(0))).toBeNull()
  })

  it('reads the battery byte', () => {
    expect(parseBattery(Uint8Array.of(57))).toBe(57)
    expect(parseBattery(Uint8Array.of(100).buffer)).toBe(100)
    expect(parseBattery(Uint8Array.of(0xFF))).toBeNull()
    expect(parseBattery(new Uint8Array(0))).toBeNull()
  })
})

describe('strength changes and their answers', () => {
  function plan(sync: StrengthSync, a: number, b: number, now: number, force = false) {
    return planStrength(sync, { a, b }, now, { force })
  }

  it('sets both channels the first time, asking for an answer', () => {
    const { cmd, sync } = plan(createStrengthSync(), 0, 0, 0)
    expect(cmd).toEqual({ seq: 1, modeA: MODE_SET, modeB: MODE_SET, a: 0, b: 0 })
    expect(sync.pending).toMatchObject({ seq: 1, a: 0, b: 0, tries: 1 })
  })

  it('waits for the answer before going up again, as the document asks', () => {
    let sync = onStrengthReport(plan(createStrengthSync(), 0, 0, 0).sync, { seq: 1, a: 0, b: 0 }).sync
    const up = plan(sync, 1, 0, 100)
    expect(up.cmd).toEqual({ seq: 2, modeA: MODE_SET, modeB: MODE_KEEP, a: 1, b: 0 })
    sync = up.sync
    // No answer yet: the next rise waits.
    expect(plan(sync, 2, 0, 200).cmd).toBe(NO_CHANGE)
    const r = onStrengthReport(sync, { seq: 2, a: 1, b: 0 })
    expect(r.source).toBe('ack')
    expect(r.sync.pending).toBeNull()
    expect(plan(r.sync, 2, 0, 250).cmd).toMatchObject({ seq: 3, modeA: MODE_SET, a: 2 })
  })

  it('never makes a lower strength wait', () => {
    let sync = onStrengthReport(plan(createStrengthSync(), 10, 10, 0).sync, { seq: 1, a: 10, b: 10 }).sync
    sync = plan(sync, 11, 10, 100).sync
    expect(sync.pending).not.toBeNull()
    const down = plan(sync, 11, 4, 150)
    expect(down.cmd.modeB).toBe(MODE_SET)
    expect(down.cmd.b).toBe(4)
    // The rise on A it overtakes goes along again; set twice is harmless.
    expect(down.cmd.a).toBe(11)
    // The overtaken answer is stale: it does not clear the newer change.
    const late = onStrengthReport(down.sync, { seq: 2, a: 11, b: 10 })
    expect(late.source).toBe('stale')
    expect(late.sync.pending?.seq).toBe(down.cmd.seq)
  })

  it('leaves the box alone when there is nothing to change (the wheels keep working)', () => {
    const sync = onStrengthReport(plan(createStrengthSync(), 7, 7, 0).sync, { seq: 1, a: 7, b: 7 }).sync
    expect(plan(sync, 7, 7, 100).cmd).toBe(NO_CHANGE)
    // The wheel: sequence 0. The box is where it says.
    const wheel = onStrengthReport(sync, { seq: 0, a: 5, b: 7 })
    expect(wheel.source).toBe('wheel')
    expect(wheel.sync.box).toEqual({ a: 5, b: 7 })
    expect(plan(wheel.sync, 5, 7, 200).cmd).toBe(NO_CHANGE)
  })

  it('sends again when the answer never comes, then takes it as done', () => {
    let sync = plan(createStrengthSync(), 0, 0, 0).sync
    let now = 0
    for (let i = 1; i < ACK_TRIES; i++) {
      now += ACK_TIMEOUT_MS
      const again = plan(sync, 0, 0, now)
      expect(again.cmd.modeA).toBe(MODE_SET)
      expect(again.sync.pending?.tries).toBe(i + 1)
      sync = again.sync
    }
    now += ACK_TIMEOUT_MS
    const done = plan(sync, 0, 0, now)
    expect(done.cmd).toBe(NO_CHANGE)
    expect(done.sync.box).toEqual({ a: 0, b: 0 })
    expect(done.sync.pending).toBeNull()
  })

  it('force sends both channels every time (panic, stop)', () => {
    const sync = onStrengthReport(plan(createStrengthSync(), 0, 0, 0).sync, { seq: 1, a: 0, b: 0 }).sync
    const f1 = plan(sync, 0, 0, 10, true)
    expect(f1.cmd).toMatchObject({ modeA: MODE_SET, modeB: MODE_SET, a: 0, b: 0 })
    const f2 = plan(f1.sync, 0, 0, 20, true)
    expect(f2.cmd.modeA).toBe(MODE_SET)
    expect(f2.cmd.seq).not.toBe(f1.cmd.seq)
  })

  it('cycles the sequence number through 1–15, never 0', () => {
    let sync = createStrengthSync()
    const seen: number[] = []
    for (let i = 0; i < 20; i++) {
      const p = plan(sync, i % 2 ? 0 : 1, 0, i * 1000, true)
      seen.push(p.cmd.seq)
      sync = p.sync
    }
    expect(seen.slice(0, 16)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1])
    expect(seen).not.toContain(0)
  })

  it('clamps what it asks for to 0–200', () => {
    const { cmd } = plan(createStrengthSync(), 500, -3, 0)
    expect(cmd.a).toBe(200)
    expect(cmd.b).toBe(0)
  })
})
