import type { AxisLimits } from '~/lib/tcodeEncoder'
import { logCommand } from '~/lib/serialLog'
import { encodeTCode, SEND_INTERVAL_MS } from '~/lib/tcodeEncoder'
import { resumeInterval } from '~/lib/tcodeNet'
import { useDeviceStore } from '~/stores/deviceStore'
import { useSerialPort } from './useSerialPort'
import { netIsRestim, netWrite } from './useTCodeNet'

let emuInstance: { write: (s: string) => void } | null = null
export function setEmuInstance(inst: { write: (s: string) => void } | null) { emuInstance = inst }
export const setEmuRef = setEmuInstance

/**
 * Last position sent per axis, after range and inversion: where the hardware
 * is being told to be, 0-1. A plain object rather than a ref on purpose - it
 * changes every frame, and the panels that show it read it on their own
 * animation frame instead of re-rendering through Vue.
 */
export const axisOutput: Record<string, number> = {}

/**
 * When each axis's output was worked out (performance.now()). A live trace
 * plots the output there rather than at the frame it read it on, which can
 * be a frame or three later (lib/traceSample).
 */
export const axisOutputAt: Record<string, number> = {}

/**
 * Last position sent per axis before range and inversion: the motion as it
 * is meant, 0 the bottom of the stroke whatever the device is set to. What
 * plugins read (motion.axes).
 */
export const axisPosition: Record<string, number> = {}

/**
 * Every position any part of the app sends, before range and inversion:
 * script, generators, plugins, derived axes, homing. The session recorder
 * listens here; null when nothing does, so it costs nothing then.
 * `intervalMs` 0 means "it is here now" (a script's reported position).
 */
export type AxisTap = (channel: string, position: number, intervalMs: number) => void
let axisTap: AxisTap | null = null
export function setAxisTap(fn: AxisTap | null) {
  axisTap = fn
}

/**
 * More listeners on the same positions, for outputs that follow the motion
 * themselves (e-stim audio). Returns a function that removes it.
 */
export type PositionAhead = (ms: number) => number
type AxisListener = (channel: string, position: number, intervalMs: number, ahead?: PositionAhead) => void
const axisListeners = new Set<AxisListener>()
export function addAxisListener(fn: AxisListener): () => void {
  axisListeners.add(fn)
  return () => void axisListeners.delete(fn)
}

function track(channel: string, position: number, limits: AxisLimits, intervalMs: number, ahead?: PositionAhead) {
  axisTap?.(channel, position, intervalMs)
  for (const fn of axisListeners)
    fn(channel, position, intervalMs, ahead)
  axisPosition[channel] = Math.max(0, Math.min(1, position))
  let p = limits.invert ? 1 - position : position
  p = limits.min + p * (limits.max - limits.min)
  axisOutput[channel] = Math.max(0, Math.min(1, p))
  axisOutputAt[channel] = performance.now()
}

/** How far ahead each move to restim aims: two updates. */
const RESTIM_HORIZON_MS = 2 * SEND_INTERVAL_MS

// Per-axis rate limiting: don't flood the serial port (min 33ms between writes per axis)
const lastSentAt: Record<string, number> = {}

/**
 * When the link (serial or network) last came up, or output was switched
 * back on, as seen by the first move sent after it: moves are stretched for
 * a moment then, so the device glides to the motion instead of jumping
 * (lib/tcodeNet, resumeInterval).
 */
/** Which links were up at the last move (1 serial, 2 network), so a link that joins another also glides in. */
let linksWere = 0
let linkUpAt = Number.NEGATIVE_INFINITY

export function useTCode() {
  const deviceStore = useDeviceStore()
  const { write: serialWrite } = useSerialPort()

  /**
   * To every TCode link that is open: the serial port and the network can
   * both be (see useTCodeNet), and each ignores a write when closed.
   */
  async function write(data: string) {
    await Promise.all([serialWrite(data), netWrite(data)])
  }

  function sendPosition(
    channel: string,
    position: number,
    interval: number,
    opts: { reported?: number, force?: boolean, ahead?: PositionAhead } = {},
  ) {
    const axisCfg = deviceStore.axisConfigs[channel]
    const ver = deviceStore.tcodeVersion
    const limits: AxisLimits = axisCfg
      ? { min: axisCfg.min, max: axisCfg.max, invert: axisCfg.invert }
      : { min: 0, max: 1, invert: false }

    const cmd = encodeTCode({ channel, position, interval }, limits, ver)
    // A script's frame command aims ahead; `reported` is where it is now.
    track(channel, opts.reported ?? position, limits, opts.reported === undefined ? interval : 0, opts.ahead)

    logCommand(cmd)
    emuInstance?.write(cmd)

    const now = performance.now()
    const links = deviceStore.deviceEnabled ? (deviceStore.serialUp ? 1 : 0) | (deviceStore.netUp ? 2 : 0) : 0
    const up = links !== 0
    if (links & ~linksWere)
      linkUpAt = now
    linksWere = links

    if (!axisCfg || !up || !axisCfg.enabled)
      return

    // Rate-limit per axis — skip if sent too recently
    if (!opts.force && (now - (lastSentAt[channel] ?? 0)) < SEND_INTERVAL_MS)
      return
    lastSentAt[channel] = now

    // restim keeps a point it was already given when a newer move ends later
    // (stim_math/axis.py, ShortMemoryTimeline.add), so a look-ahead move that
    // changes on the way (soft start, the knob, an edge, panic) is followed
    // late and then jumps. Give it where the stroke will be a moment ahead.
    let pos = position
    let ivl = interval
    if (opts.reported !== undefined && interval > RESTIM_HORIZON_MS && netIsRestim()) {
      pos = opts.reported + (position - opts.reported) * (RESTIM_HORIZON_MS / interval)
      ivl = RESTIM_HORIZON_MS
    }
    const gentle = resumeInterval(ivl, now - linkUpAt)
    const out = gentle === interval && pos === position ? cmd : encodeTCode({ channel, position: pos, interval: gentle }, limits, ver)

    // Fire-and-forget — do NOT await, RAF can't block waiting for serial
    write(out).catch(e => console.warn('TCode write error:', e.message))
  }

  /** `skip`: channels something else is easing home itself (a plugin's held axes). */
  async function homeAllAxes(interval = 500, skip?: ReadonlySet<string>) {
    const ver = deviceStore.tcodeVersion
    const channels = new Set([...deviceStore.enabledAxes.map(a => a.channel), 'L0'].filter(ch => !skip?.has(ch)))
    for (const channel of channels) {
      const axisCfg = deviceStore.axisConfigs[channel]
      if (!axisCfg)
        continue
      const limits: AxisLimits = { min: axisCfg.min, max: axisCfg.max, invert: axisCfg.invert }
      const cmd = encodeTCode({ channel, position: axisCfg.defaultPos, interval }, limits, ver)
      track(channel, axisCfg.defaultPos, limits, interval)
      logCommand(cmd)
      emuInstance?.write(cmd)
    }
    if (deviceStore.connected && deviceStore.deviceEnabled) {
      const cmds = [...channels].map((ch) => {
        const a = deviceStore.axisConfigs[ch]
        if (!a)
          return ''
        const limits: AxisLimits = { min: a.min, max: a.max, invert: a.invert }
        return encodeTCode({ channel: ch, position: a.defaultPos, interval }, limits, ver)
      }).filter(Boolean).join('')
      await write(cmds)
    }
  }

  async function testAxis(channel: string) {
    const axisCfg = deviceStore.axisConfigs[channel]
    if (!axisCfg)
      return
    const ver = deviceStore.tcodeVersion
    const limits: AxisLimits = { min: axisCfg.min, max: axisCfg.max, invert: axisCfg.invert }
    const send = (pos: number, ivl: number) => {
      const cmd = encodeTCode({ channel, position: pos, interval: ivl }, limits, ver)
      track(channel, pos, limits, ivl)
      logCommand(cmd)
      emuInstance?.write(cmd)
      if (deviceStore.connected)
        write(cmd).catch(() => {})
    }
    send(0, 1000)
    setTimeout(() => send(1, 1000), 1100)
    setTimeout(() => send(axisCfg.defaultPos, 500), 2200)
  }

  return { sendPosition, homeAllAxes, testAxis }
}
