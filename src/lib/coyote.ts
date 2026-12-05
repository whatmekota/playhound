/**
 * DG-LAB Coyote 3 ("Coyote V3"), a two-channel (A and B) e-stim box, over
 * Bluetooth LE: the bytes, nothing else. Experimental, and not tried on a
 * real box yet. The driver is composables/useCoyote.ts; what the motion turns
 * into, and the safety rules, are in lib/coyoteStim.ts.
 *
 * From DG-LAB's own protocol document, DG-LAB-OPENSOURCE/DG-LAB-OPENSOURCE
 * (also published as dungeonlab-open/dglab-bluetooth-protocol), read at
 * commit 045720d (2026-10-16): coyote/v3/README.md with README_CN.md, and
 * coyote/README.md for what the waveform numbers mean.
 *
 * - Service 0x180C: write 0x150A takes every command, notify 0x150B returns
 *   every answer. Service 0x180A, characteristic 0x1500: battery, one byte,
 *   read or notify. All on the Bluetooth base UUID. The box is called
 *   "47L121000" (the wireless sensor, 47L120100, shares the prefix 47L12).
 * - No byte swapping, unlike V2: bytes go in the order written.
 * - B0, 20 bytes, every 100 ms: 0xB0, then one byte with a sequence number
 *   (high nibble) and how to read the two strengths (low nibble: two bits
 *   for A, then two for B; 00 leave it, 01 add, 10 subtract, 11 set), the A
 *   strength and the B strength (0–200; out of range counts as 0), then for
 *   A four waveform frequencies and four waveform intensities, then the same
 *   for B. Each frequency/intensity pair is 25 ms of output, so a B0 is
 *   100 ms. Frequency bytes are 10–240, intensity bytes 0–100; one value out
 *   of range and the box drops all four pairs of that channel.
 * - A nonzero sequence number asks for a B1 back with the same number once
 *   the strength has changed; the document says to wait for it before the
 *   next strength change. With 0 nothing comes back for that change.
 * - B1, on 0x150B: 0xB1, sequence number, actual A strength, actual B
 *   strength. Sent whenever the strength changes: with the B0's number when
 *   a B0 changed it, 0 otherwise (the box's own wheels).
 * - BF, 7 bytes, no answer: 0xBF, soft limit A and B (0–200; out of range
 *   leaves it as it was), frequency balance A and B, intensity balance A and
 *   B (0–255). The box keeps all of them through a power cycle, and neither
 *   the wheels nor B0 can take a channel past its soft limit. "Send BF after
 *   every reconnection" is the document's own warning.
 * - The frequency byte is really a period in milliseconds (10 ms = 100 Hz,
 *   1000 ms = 1 Hz), squeezed into a byte: 10–100 as is, 101–600 to
 *   (x − 100)/5 + 100, 601–1000 to (x − 600)/10 + 200 (integer division).
 *
 * The document does not say what the box does when B0 stops coming. Each B0
 * only covers 100 ms (and V2's document, coyote/v2/README.md, says outright
 * that each set plays for 0.1 s "and then stops"), and the other programs
 * stop writing to go quiet; still, this never relies on it: going quiet
 * always sends strength 0 and a silent waveform first.
 *
 * Seen in other programs, read not run:
 * - Howl (github.com/Amethyst-Sysadmin/Howl, OutputCoyote3.kt at 04e9aa9),
 *   a funscript player for the Coyote: a B1 with sequence 0 is the wheel and
 *   becomes the app's own setting; B0 goes as a write without response; the
 *   battery read can fail next to a stream of writes, so it is polled
 *   seldom and a failure ignored.
 * - DG-Lab-Coyote-Game-Hub (github.com/hyperzlib/DG-Lab-Coyote-Game-Hub,
 *   frontend/src/controllers/CoyoteBluetoothController.ts and
 *   workers/SocketToCoyote3.ts at adaf011), Web Bluetooth: name prefix and
 *   optionalServices for both services, 0A0A0A0A00000000 as a channel's
 *   silent waveform. It reads the B1 strengths as signed bytes, which would
 *   go wrong above 127; read unsigned here.
 * - dungeonctl (github.com/mebutkinky/dungeonctl, dungeonctl-device/src/
 *   coyote3.rs at 08c145e): BF's balance defaults, 160 and 0.
 */

/** A 16-bit Bluetooth number as the full UUID Web Bluetooth wants. */
const uuid16 = (n: number) => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`

export const COYOTE_SERVICE = uuid16(0x180C)
export const COYOTE_WRITE = uuid16(0x150A)
export const COYOTE_NOTIFY = uuid16(0x150B)
export const COYOTE_BATTERY_SERVICE = uuid16(0x180A)
export const COYOTE_BATTERY = uuid16(0x1500)
/** What the box advertises: 47L121000. Not 47L120, the wireless sensor. */
export const COYOTE_NAME_PREFIX = '47L121'

export const STRENGTH_MAX = 200
export const FREQ_BYTE_MIN = 10
export const FREQ_BYTE_MAX = 240
export const WAVE_INTENSITY_MAX = 100
/** One B0 is this long: four 25 ms pairs. */
export const B0_MS = 100
export const SLOTS = 4

/** BF's balance bytes. The box keeps them, so they are always sent the same; dungeonctl's defaults. */
export const FREQ_BALANCE = 160
export const INTENSITY_BALANCE = 0

const int = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number.isFinite(v) ? v : lo)))

/**
 * A waveform period in ms (10–1000) as the byte the box takes, DG-LAB's
 * formula with Kotlin's integer division. Outside 10–1000 the document's
 * answer is 10, the fastest; a slow end is clamped to 1000 here instead, so
 * asking for very slow pulses never turns into very fast ones.
 */
export function periodToFreqByte(ms: number): number {
  if (!Number.isFinite(ms))
    return FREQ_BYTE_MIN
  const x = Math.min(1000, Math.round(ms))
  if (x < 10)
    return FREQ_BYTE_MIN
  if (x <= 100)
    return x
  if (x <= 600)
    return Math.floor((x - 100) / 5) + 100
  return Math.floor((x - 600) / 10) + 200
}

/** A pulse rate in Hz (1–100) as the box's frequency byte. */
export function hzToFreqByte(hz: number): number {
  if (!(hz > 0))
    return FREQ_BYTE_MAX
  return periodToFreqByte(1000 / hz)
}

/** One channel's 100 ms: four frequency bytes and four intensity bytes. */
export interface Wave {
  freq: readonly number[]
  intensity: readonly number[]
}

/** Nothing on that channel, with valid bytes (an invalid byte would also do it, but says less). */
export const SILENT_WAVE: Wave = Object.freeze({
  freq: Object.freeze([FREQ_BYTE_MIN, FREQ_BYTE_MIN, FREQ_BYTE_MIN, FREQ_BYTE_MIN]),
  intensity: Object.freeze([0, 0, 0, 0]),
})

/** How B0 treats a channel's strength byte. */
export const MODE_KEEP = 0b00
export const MODE_UP = 0b01
export const MODE_DOWN = 0b10
export const MODE_SET = 0b11

export interface StrengthCommand {
  /** 0 asks for no B1; 1–15 asks for one with this number. */
  seq: number
  modeA: number
  modeB: number
  a: number
  b: number
}

export const NO_CHANGE: StrengthCommand = Object.freeze({ seq: 0, modeA: MODE_KEEP, modeB: MODE_KEEP, a: 0, b: 0 })

/** B0: the strength part and both channels' waveforms, every byte forced into its valid range. */
export function encodeB0(cmd: StrengthCommand, waveA: Wave, waveB: Wave): Uint8Array {
  const out = new Uint8Array(20)
  out[0] = 0xB0
  out[1] = (int(cmd.seq, 0, 15) << 4) | (int(cmd.modeA, 0, 3) << 2) | int(cmd.modeB, 0, 3)
  out[2] = int(cmd.a, 0, STRENGTH_MAX)
  out[3] = int(cmd.b, 0, STRENGTH_MAX)
  const put = (at: number, w: Wave) => {
    for (let i = 0; i < SLOTS; i++) {
      out[at + i] = int(w.freq[i] ?? FREQ_BYTE_MIN, FREQ_BYTE_MIN, FREQ_BYTE_MAX)
      out[at + SLOTS + i] = int(w.intensity[i] ?? 0, 0, WAVE_INTENSITY_MAX)
    }
  }
  put(4, waveA)
  put(12, waveB)
  return out
}

/** BF: the soft limits (the box's own ceiling, kept through a power cycle) and the balance bytes. */
export function encodeBF(limitA: number, limitB: number, freqBalance = FREQ_BALANCE, intensityBalance = INTENSITY_BALANCE): Uint8Array {
  const f = int(freqBalance, 0, 255)
  const i = int(intensityBalance, 0, 255)
  return Uint8Array.of(0xBF, int(limitA, 0, STRENGTH_MAX), int(limitB, 0, STRENGTH_MAX), f, f, i, i)
}

function bytesOf(data: DataView | Uint8Array | ArrayBuffer): Uint8Array {
  if (data instanceof Uint8Array)
    return data
  if (data instanceof DataView)
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return new Uint8Array(data)
}

export interface StrengthReport {
  seq: number
  a: number
  b: number
}

/** B1 from the notify characteristic, or null for anything else (BE, which is deprecated, or noise). */
export function parseB1(data: DataView | Uint8Array | ArrayBuffer): StrengthReport | null {
  const b = bytesOf(data)
  if (b.length < 4 || b[0] !== 0xB1)
    return null
  return { seq: b[1]!, a: b[2]!, b: b[3]! }
}

/** The battery byte, 0–100, or null when it makes no sense. */
export function parseBattery(data: DataView | Uint8Array | ArrayBuffer): number | null {
  const b = bytesOf(data)
  if (b.length < 1 || b[0]! > 100)
    return null
  return b[0]!
}

// ─── Strength changes and their answers ──────────────────────────────────────

/** No B1 by then: the write is taken as lost and sent again. */
export const ACK_TIMEOUT_MS = 600
/**
 * Sent this many times with no answer, the box is taken to be where it was
 * told. It may simply have had nothing to change (a B1 only comes when the
 * strength changes), and the silent waveform covers the rest.
 */
export const ACK_TRIES = 3

export interface StrengthSync {
  /** Where the box is: its last B1, or what it was last told when no B1 came. Null: not known yet. */
  box: { a: number, b: number } | null
  /** The change waiting for its B1; a channel not in it is null. */
  pending: { seq: number, a: number | null, b: number | null, at: number, tries: number } | null
  /** The last sequence number used, 1–15. */
  seq: number
}

export function createStrengthSync(): StrengthSync {
  return { box: null, pending: null, seq: 0 }
}

/**
 * The strength half of the next B0, toward `want` (whole numbers, 0–200).
 *
 * Changes are absolute (mode 11), so sending one twice does no harm. Going
 * down goes out at once, even while an earlier change waits for its B1: a
 * lower strength never waits. Going up waits for the B1 of the change before
 * it, as the document asks, or for that to time out. Nothing to change and
 * nothing is sent (mode 00), which leaves the box's wheels alone. `force`
 * sets both channels whatever the box is thought to be at (panic, stop).
 */
export function planStrength(
  sync: StrengthSync,
  want: { a: number, b: number },
  now: number,
  opts: { force?: boolean } = {},
): { cmd: StrengthCommand, sync: StrengthSync } {
  const a = int(want.a, 0, STRENGTH_MAX)
  const b = int(want.b, 0, STRENGTH_MAX)
  let { box, pending } = sync
  let retry = 0

  if (pending && now - pending.at >= ACK_TIMEOUT_MS) {
    if (pending.tries >= ACK_TRIES) {
      // Told often enough: take it as done.
      box = { a: pending.a ?? box?.a ?? 0, b: pending.b ?? box?.b ?? 0 }
    }
    else if ((pending.a === null || pending.a === a) && (pending.b === null || pending.b === b)) {
      retry = pending.tries
    }
    pending = null
  }

  const needA = opts.force || !box || box.a !== a
  const needB = opts.force || !box || box.b !== b
  if (!needA && !needB)
    return { cmd: NO_CHANGE, sync: { ...sync, box, pending } }

  // Already on its way: wait for its answer rather than repeat it. Forced
  // (panic, stop) it goes again anyway; twice is harmless, missing is not.
  const sameAsPending = pending && (needA ? pending.a === a : pending.a === null) && (needB ? pending.b === b : pending.b === null)
  const falling = !box || (needA && a < box.a) || (needB && b < box.b)
  if (pending && !opts.force && (sameAsPending || !falling))
    return { cmd: NO_CHANGE, sync: { ...sync, box, pending } }

  const seq = (sync.seq % 15) + 1
  return {
    cmd: { seq, modeA: needA ? MODE_SET : MODE_KEEP, modeB: needB ? MODE_SET : MODE_KEEP, a: needA ? a : 0, b: needB ? b : 0 },
    sync: { box, seq, pending: { seq, a: needA ? a : null, b: needB ? b : null, at: now, tries: retry + 1 } },
  }
}

/**
 * A B1 came. The box's word is taken as where it is now. `source`: 'ack'
 * answers the change waiting, 'wheel' is the box's own wheels (sequence 0),
 * 'stale' answers an older change that a later one overtook.
 */
export function onStrengthReport(sync: StrengthSync, r: StrengthReport): { sync: StrengthSync, source: 'ack' | 'wheel' | 'stale' } {
  const box = { a: r.a, b: r.b }
  if (r.seq === 0)
    return { sync: { ...sync, box }, source: 'wheel' }
  if (sync.pending && sync.pending.seq === r.seq)
    return { sync: { ...sync, box, pending: null }, source: 'ack' }
  return { sync: { ...sync, box }, source: 'stale' }
}
