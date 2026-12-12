// Axis suffix → TCode channel mapping
// Based on XTPlayer / buttplug-js / OSR2/SR6 conventions

export interface AxisDef {
  channel: string // TCode channel, e.g. "L0"
  label: string // human-readable name
  defaultPos: number // 0–1, default resting position
  isLinear: boolean
}

export const AXIS_MAP: Record<string, AxisDef> = {
  // Primary stroke axis (default funscript → L0)
  default: { channel: 'L0', label: 'Stroke', defaultPos: 0.5, isLinear: true },
  stroke: { channel: 'L0', label: 'Stroke', defaultPos: 0.5, isLinear: true },
  l0: { channel: 'L0', label: 'Stroke', defaultPos: 0.5, isLinear: true },
  // Additional linear axes
  surge: { channel: 'L1', label: 'Surge', defaultPos: 0.5, isLinear: true },
  l1: { channel: 'L1', label: 'Surge', defaultPos: 0.5, isLinear: true },
  sway: { channel: 'L2', label: 'Sway', defaultPos: 0.5, isLinear: true },
  l2: { channel: 'L2', label: 'Sway', defaultPos: 0.5, isLinear: true },
  // Rotational axes
  twist: { channel: 'R0', label: 'Twist', defaultPos: 0.5, isLinear: false },
  r0: { channel: 'R0', label: 'Twist', defaultPos: 0.5, isLinear: false },
  roll: { channel: 'R1', label: 'Roll', defaultPos: 0.5, isLinear: false },
  r1: { channel: 'R1', label: 'Roll', defaultPos: 0.5, isLinear: false },
  pitch: { channel: 'R2', label: 'Pitch', defaultPos: 0.5, isLinear: false },
  r2: { channel: 'R2', label: 'Pitch', defaultPos: 0.5, isLinear: false },
  // Vibration axes. A toy with two motors (the Lovense Edge 2, Dolce,
  // Gemini) comes with a script per motor, "video.vibe1" and "video.vibe2":
  // the first is the usual vibe script, the second goes to V1, which the
  // toy's second motor follows (useVibeSync).
  vib: { channel: 'V0', label: 'Vibrate', defaultPos: 0.0, isLinear: false },
  vibe: { channel: 'V0', label: 'Vibrate', defaultPos: 0.0, isLinear: false },
  vibrate: { channel: 'V0', label: 'Vibrate', defaultPos: 0.0, isLinear: false },
  v0: { channel: 'V0', label: 'Vibrate', defaultPos: 0.0, isLinear: false },
  vib1: { channel: 'V0', label: 'Vibrate', defaultPos: 0.0, isLinear: false },
  vibe1: { channel: 'V0', label: 'Vibrate', defaultPos: 0.0, isLinear: false },
  vib2: { channel: 'V1', label: 'Vibrate 2', defaultPos: 0.0, isLinear: false },
  vibe2: { channel: 'V1', label: 'Vibrate 2', defaultPos: 0.0, isLinear: false },
  v1: { channel: 'V1', label: 'Vibrate 2', defaultPos: 0.0, isLinear: false },
  suck: { channel: 'A0', label: 'Suction', defaultPos: 0.0, isLinear: false },
  a0: { channel: 'A0', label: 'Suction', defaultPos: 0.0, isLinear: false },
  pump: { channel: 'A1', label: 'Pump', defaultPos: 0.0, isLinear: false },
  a1: { channel: 'A1', label: 'Pump', defaultPos: 0.0, isLinear: false },
}

/**
 * restim's script files ("Track.alpha.funscript", "Track.volume.funscript"):
 * a track made for e-stim comes as a set of them, named as restim's
 * Funscript / T-Code settings name them by default (github.com/diglet48/
 * restim, qt_ui/models/funscript_kit.py). They shape the e-stim signal
 * (useEstim), not a device's axis, so their channels start with E, which no
 * TCode axis does, and they never go to a device.
 *
 * Only the dotted form counts ("Track.beta"): "Track (beta)" stays an
 * alternate take named beta.
 */
export const ESTIM_AXIS_MAP: Record<string, AxisDef> = {
  alpha: { channel: 'EA', label: 'E-stim alpha', defaultPos: 0.5, isLinear: true },
  beta: { channel: 'EB', label: 'E-stim beta', defaultPos: 0.5, isLinear: true },
  gamma: { channel: 'EG', label: 'E-stim gamma', defaultPos: 0.5, isLinear: true },
  volume: { channel: 'EV', label: 'E-stim volume', defaultPos: 1, isLinear: false },
  frequency: { channel: 'EF', label: 'E-stim carrier frequency', defaultPos: 0.5, isLinear: false },
  pulse_frequency: { channel: 'EP', label: 'E-stim pulse frequency', defaultPos: 0.5, isLinear: false },
  pulse_width: { channel: 'EW', label: 'E-stim pulse width', defaultPos: 0.5, isLinear: false },
  pulse_interval_random: { channel: 'EI', label: 'E-stim pulse randomness', defaultPos: 0, isLinear: false },
  pulse_rise_time: { channel: 'ER', label: 'E-stim pulse rise time', defaultPos: 0.5, isLinear: false },
}

/** A channel that shapes the e-stim signal (ESTIM_AXIS_MAP), not a device axis. */
export const isEstimChannel = (channel: string) => channel[0] === 'E'

/** The axis a script file's suffix names: a device axis, or one of restim's (ESTIM_AXIS_MAP). */
export function knownAxis(suffix: string): AxisDef | undefined {
  const n = suffix.toLowerCase().trim()
  // Own keys only: "Clip.constructor.funscript" names no axis.
  return Object.hasOwn(AXIS_MAP, n) ? AXIS_MAP[n] : Object.hasOwn(ESTIM_AXIS_MAP, n) ? ESTIM_AXIS_MAP[n] : undefined
}

/** One of restim's script names (ESTIM_AXIS_MAP). */
export const isEstimAxisName = (name: string) => Object.hasOwn(ESTIM_AXIS_MAP, name.toLowerCase())

/** A vibe script's channel: V0, or V1 for a toy's second motor. */
export const isVibeChannel = (channel: string) => channel === 'V0' || channel === 'V1'

// Priority order for display
export const AXIS_PRIORITY = ['L0', 'L1', 'L2', 'R0', 'R1', 'R2', 'V0', 'V1', 'A0', 'A1', 'EV', 'EA', 'EB', 'EG', 'EF', 'EP', 'EW', 'ER', 'EI']

/**
 * Given a filename suffix (the part between the base name and .funscript),
 * return the matching AxisDef, or the default (L0 stroke) if not found.
 */
export function suffixToAxis(suffix: string): AxisDef {
  return knownAxis(suffix) ?? AXIS_MAP.default
}

/**
 * Extract suffix from a funscript filename relative to a video basename.
 * e.g. video.funscript → 'default'
 *      video.twist.funscript → 'twist'
 *      video.L0.funscript → 'l0'
 */
export function extractSuffix(videoBasename: string, scriptFilename: string): string {
  // Remove extension
  const base = scriptFilename.replace(/\.funscript$/i, '')
  const videoBase = videoBasename.replace(/\.[^.]+$/, '') // strip video extension

  if (base.toLowerCase() === videoBase.toLowerCase()) {
    return 'default'
  }

  if (!base.toLowerCase().startsWith(videoBase.toLowerCase()))
    return 'default'
  // ".twist", ".recorded", ".recorded.twist", " (alt 2).twist"
  const rest = base.slice(videoBase.length)
  const whole = rest.startsWith('.') ? rest.slice(1) : null
  if (whole !== null && knownAxis(whole))
    return whole
  // Another take of an axis ("video.recorded.twist") still drives that axis.
  const last = /\.([^.]+)$/.exec(rest)?.[1]
  if (last && knownAxis(last))
    return last
  return whole ?? 'default'
}
