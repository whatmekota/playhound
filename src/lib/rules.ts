/**
 * Rules: "when this happens, do that", for automation without a plugin.
 *
 * A rule has one trigger, any number of extra conditions (all must hold),
 * one or more actions and a cooldown. Triggers come in two shapes:
 *
 * - events, which happen at a moment: a video starts or ends, a chapter
 *   starts, an edge is called or ends, a finish is marked, a phase starts
 * - levels, which are true for a while: heart rate over 130, intensity at
 *   80% or more, 20 minutes into the session. A level fires when it *becomes*
 *   true, and has to go false again (past a small margin, for the noisy
 *   ones) before it can fire again
 *
 * Everything here is pure: `evaluate` takes the rules, a snapshot of the
 * session, the events since the last step and its own memory, and says
 * which rules fire. The composable (useRules) samples the stores, feeds it
 * and carries out the actions through the same functions the keyboard and
 * the phone use, so a rule can do nothing a key press could not.
 *
 * Loops are kept down three ways: each rule's cooldown, a cap on firings per
 * minute across all rules, and a rule never reacting to an event its own
 * action caused. Panic, or the master switch off, stops all firing, and
 * levels have to go false and true again afterwards before they fire.
 */

import type { StrokeCount } from './scriptTweaks'
import type { VibeCurve } from './vibeMap'
import { LINE_FLOOR_OVER_REST, lowerLine } from './heartRate'
import { TEMPO_TEXT } from './playerControls'
import { MAX_INTENSITY, MIN_INTENSITY } from './scriptScale'

export type RulePhase = 'entry' | 'build' | 'peak' | 'descent'

export const RULE_PHASES: { value: RulePhase, label: string }[] = [
  { value: 'entry', label: 'Warm-up' },
  { value: 'build', label: 'Build' },
  { value: 'peak', label: 'Peak' },
  { value: 'descent', label: 'Cool-down' },
]

export function phaseLabel(p: RulePhase | null | undefined): string {
  return RULE_PHASES.find(x => x.value === p)?.label ?? 'none'
}

// ─── Triggers ─────────────────────────────────────────────────────────────────

export type TriggerKind
  = | 'heart-above' | 'heart-below' | 'heart-rising' | 'heart-over-rest'
    | 'phase' | 'minutes'
    | 'video-start' | 'video-end' | 'chapter' | 'tag'
    | 'edge' | 'edge-end' | 'edges-reach' | 'finish'
    | 'intensity-up' | 'intensity-down'
    | 'speed-up' | 'speed-down' | 'strokes'
    | 'script-above'

export interface Trigger {
  kind: TriggerKind
  /** bpm, beats gained, minutes, percent, edges or a speed, depending on the kind. */
  value?: number
  phase?: RulePhase
  tag?: string
  strokes?: StrokeCount
  /** Heart lines: beats lower after each edge this session (heartLine). Absent: stays put. */
  lower?: number
}

/** What a field of a trigger, condition or action holds, for the editor. */
export type ParamKind
  = | 'bpm' | 'rise' | 'over' | 'minutes' | 'percent' | 'delta' | 'seconds' | 'count' | 'speed'
    | 'phase' | 'tag' | 'text' | 'source' | 'strokes' | 'curve' | 'command' | 'video' | null

export interface KindDef<K extends string> {
  kind: K
  label: string
  param: ParamKind
  /** Default for the param when the kind is picked. */
  value?: number
  icon: string
  /** A heart line that can come down after each edge (`lower`). */
  lowers?: boolean
  /** Where the param is kept, when not its kind's usual range: intensity goes up to the knob's 200%. */
  range?: readonly [number, number]
}

/** Intensity a rule can set or look for: the knob's own range, 10–200%. */
export const MIN_INTENSITY_PCT = Math.round(MIN_INTENSITY * 100)
export const MAX_INTENSITY_PCT = Math.round(MAX_INTENSITY * 100)

/** Params that may be below zero: the editor gives them a sign button, since phone number pads often have no minus. */
export function isSignedParam(p: ParamKind): boolean {
  return p === 'delta'
}

export const TRIGGERS: readonly KindDef<TriggerKind>[] = [
  { kind: 'heart-above', label: 'Heart rate goes over', param: 'bpm', value: 130, icon: 'i-carbon-favorite', lowers: true },
  { kind: 'heart-below', label: 'Heart rate drops under', param: 'bpm', value: 100, icon: 'i-carbon-favorite' },
  { kind: 'heart-rising', label: 'Heart rate climbs fast', param: 'rise', value: 12, icon: 'i-carbon-favorite' },
  { kind: 'heart-over-rest', label: 'Heart rate goes over resting by', param: 'over', value: 25, icon: 'i-carbon-favorite', lowers: true },
  { kind: 'phase', label: 'A phase starts', param: 'phase', icon: 'i-carbon-roadmap' },
  { kind: 'minutes', label: 'Minutes into the session', param: 'minutes', value: 20, icon: 'i-carbon-time' },
  { kind: 'video-start', label: 'A video starts', param: null, icon: 'i-carbon-play-filled-alt' },
  { kind: 'video-end', label: 'A video ends', param: null, icon: 'i-carbon-stop-filled-alt' },
  { kind: 'chapter', label: 'A chapter starts', param: null, icon: 'i-carbon-chart-line-data' },
  { kind: 'tag', label: 'A video with a tag starts', param: 'tag', icon: 'i-carbon-tag' },
  { kind: 'edge', label: 'An edge is called', param: null, icon: 'i-carbon-hourglass' },
  { kind: 'edge-end', label: 'An edge ends', param: null, icon: 'i-carbon-hourglass' },
  { kind: 'edges-reach', label: 'Edges this session reach', param: 'count', value: 3, icon: 'i-carbon-hourglass' },
  { kind: 'finish', label: 'You finish (I came)', param: null, icon: 'i-carbon-rain-drop' },
  { kind: 'intensity-up', label: 'Intensity rises to', param: 'percent', value: 80, icon: 'i-carbon-meter-alt', range: [0, MAX_INTENSITY_PCT] },
  { kind: 'intensity-down', label: 'Intensity falls to', param: 'percent', value: 40, icon: 'i-carbon-meter-alt', range: [0, MAX_INTENSITY_PCT] },
  { kind: 'speed-up', label: 'Video speed rises to', param: 'speed', value: 1.5, icon: 'i-carbon-meter' },
  { kind: 'speed-down', label: 'Video speed falls to', param: 'speed', value: 0.75, icon: 'i-carbon-meter' },
  { kind: 'strokes', label: 'Strokes switch to', param: 'strokes', icon: 'i-carbon-chart-line' },
  { kind: 'script-above', label: 'The script gets more intense than', param: 'percent', value: 75, icon: 'i-carbon-fire' },
]

const EVENT_TRIGGERS = new Set<TriggerKind>(['phase', 'video-start', 'video-end', 'chapter', 'tag', 'edge', 'edge-end', 'finish'])

export function isEventTrigger(kind: TriggerKind): boolean {
  return EVENT_TRIGGERS.has(kind)
}

// ─── Conditions ───────────────────────────────────────────────────────────────

export type ConditionKind
  = | 'heart-above' | 'heart-below' | 'heart-over-rest'
    | 'phase' | 'not-phase'
    | 'minutes-over' | 'minutes-under'
    | 'edges-over' | 'edges-under' | 'edges-exactly'
    | 'intensity-above' | 'intensity-below'
    | 'speed-above' | 'speed-below' | 'strokes'
    | 'script-above' | 'script-below'
    | 'tag' | 'not-tag'
    | 'playing'

export interface Condition {
  kind: ConditionKind
  value?: number
  phase?: RulePhase
  tag?: string
  strokes?: StrokeCount
  /** Heart lines: beats lower after each edge this session (heartLine). */
  lower?: number
}

export const CONDITIONS: readonly KindDef<ConditionKind>[] = [
  { kind: 'phase', label: 'Phase is', param: 'phase', icon: 'i-carbon-roadmap' },
  { kind: 'not-phase', label: 'Phase is not', param: 'phase', icon: 'i-carbon-roadmap' },
  { kind: 'heart-above', label: 'Heart rate over', param: 'bpm', value: 120, icon: 'i-carbon-favorite', lowers: true },
  { kind: 'heart-below', label: 'Heart rate under', param: 'bpm', value: 110, icon: 'i-carbon-favorite' },
  { kind: 'heart-over-rest', label: 'Heart rate over resting by', param: 'over', value: 20, icon: 'i-carbon-favorite', lowers: true },
  { kind: 'minutes-over', label: 'Session longer than', param: 'minutes', value: 10, icon: 'i-carbon-time' },
  { kind: 'minutes-under', label: 'Session shorter than', param: 'minutes', value: 30, icon: 'i-carbon-time' },
  { kind: 'edges-over', label: 'Edges so far more than', param: 'count', value: 3, icon: 'i-carbon-hourglass' },
  { kind: 'edges-under', label: 'Edges so far fewer than', param: 'count', value: 3, icon: 'i-carbon-hourglass' },
  { kind: 'edges-exactly', label: 'Edges so far exactly', param: 'count', value: 3, icon: 'i-carbon-hourglass' },
  { kind: 'intensity-above', label: 'Intensity at least', param: 'percent', value: 50, icon: 'i-carbon-meter-alt', range: [0, MAX_INTENSITY_PCT] },
  { kind: 'intensity-below', label: 'Intensity at most', param: 'percent', value: 50, icon: 'i-carbon-meter-alt', range: [0, MAX_INTENSITY_PCT] },
  { kind: 'speed-above', label: 'Video speed at least', param: 'speed', value: 1.25, icon: 'i-carbon-meter' },
  { kind: 'speed-below', label: 'Video speed at most', param: 'speed', value: 1, icon: 'i-carbon-meter' },
  { kind: 'strokes', label: 'Strokes are', param: 'strokes', icon: 'i-carbon-chart-line' },
  { kind: 'script-above', label: 'Script more intense than', param: 'percent', value: 60, icon: 'i-carbon-fire' },
  { kind: 'script-below', label: 'Script less intense than', param: 'percent', value: 40, icon: 'i-carbon-fire' },
  { kind: 'tag', label: 'Video has tag', param: 'tag', icon: 'i-carbon-tag' },
  { kind: 'not-tag', label: 'Video does not have tag', param: 'tag', icon: 'i-carbon-tag' },
  { kind: 'playing', label: 'A video is playing', param: null, icon: 'i-carbon-play-filled-alt' },
]

// ─── Actions ──────────────────────────────────────────────────────────────────

export type MotionSourceName = 'funscript' | 'session' | 'beat' | 'pulse' | 'music' | 'manual'

export const MOTION_SOURCE_NAMES: { value: MotionSourceName, label: string }[] = [
  { value: 'funscript', label: 'Script' },
  { value: 'music', label: 'Music' },
  { value: 'session', label: 'Session' },
  { value: 'beat', label: 'Beat' },
  { value: 'pulse', label: 'Pulse' },
  { value: 'manual', label: 'Manual' },
]

/** The strokes a rule can ask for, as the player's ×1 button says them. */
export const STROKE_OPTIONS: { value: StrokeCount, label: string }[] = [
  { value: 'as-is', label: `${TEMPO_TEXT['as-is']} as written` },
  { value: 'double', label: `${TEMPO_TEXT.double} double` },
  { value: 'half', label: `${TEMPO_TEXT.half} half` },
]

/** The vibration curves, as the Device panel names them. */
export const VIBE_CURVE_OPTIONS: { value: VibeCurve, label: string }[] = [
  { value: 'gentle', label: 'Gentle' },
  { value: 'linear', label: 'Linear' },
  { value: 'punchy', label: 'Punchy' },
]

export type ActionKind
  = | 'edge'
    | 'intensity-set' | 'intensity-nudge'
    | 'vibe-strength' | 'vibe-curve'
    | 'motion-source' | 'strokes'
    | 'next' | 'random' | 'random-tag' | 'play-video'
    | 'keep-longer' | 'bookmark'
    | 'binaural-start' | 'binaural-stop'
    | 'hypno-on' | 'hypno-off'
    | 'cool-down' | 'pause'
    | 'plugin'
    | 'toast' | 'face'

export interface RuleAction {
  kind: ActionKind
  /** Percent for intensity and vibration, seconds for a cool-down. */
  value?: number
  source?: MotionSourceName
  tag?: string
  text?: string
  strokes?: StrokeCount
  curve?: VibeCurve
  /** A plugin command: the plugin's id and the command's. */
  plugin?: string
  command?: string
  /** A video to play: its library name (VideoEntry.name), as playlists keep them. */
  video?: string
  /** What was picked, in words, for when it is not there any more: "phboard: Roll", a video's title. */
  label?: string
}

export const ACTIONS: readonly KindDef<ActionKind>[] = [
  { kind: 'edge', label: 'Call an edge', param: null, icon: 'i-carbon-hourglass' },
  { kind: 'intensity-set', label: 'Set intensity to', param: 'percent', value: 60, icon: 'i-carbon-meter-alt', range: [MIN_INTENSITY_PCT, MAX_INTENSITY_PCT] },
  { kind: 'intensity-nudge', label: 'Change intensity by', param: 'delta', value: 10, icon: 'i-carbon-meter-alt', range: [MIN_INTENSITY_PCT - MAX_INTENSITY_PCT, MAX_INTENSITY_PCT - MIN_INTENSITY_PCT] },
  { kind: 'vibe-strength', label: 'Set vibration strength to', param: 'percent', value: 70, icon: 'i-carbon-activity' },
  { kind: 'vibe-curve', label: 'Set the vibration curve to', param: 'curve', icon: 'i-carbon-activity' },
  { kind: 'motion-source', label: 'Switch motion source to', param: 'source', icon: 'i-carbon-wave-height' },
  { kind: 'strokes', label: 'Set strokes to', param: 'strokes', icon: 'i-carbon-chart-line' },
  { kind: 'next', label: 'Play the next video', param: null, icon: 'i-carbon-skip-forward-filled' },
  { kind: 'random', label: 'Play a random video', param: null, icon: 'i-carbon-shuffle' },
  { kind: 'random-tag', label: 'Play a random video tagged', param: 'tag', icon: 'i-carbon-tag' },
  { kind: 'play-video', label: 'Play a video', param: 'video', icon: 'i-carbon-video' },
  { kind: 'keep-longer', label: 'Keep this clip longer (programme)', param: null, icon: 'i-carbon-time' },
  { kind: 'bookmark', label: 'Add a bookmark here', param: null, icon: 'i-carbon-bookmark-add' },
  { kind: 'binaural-start', label: 'Start the binaural tone', param: null, icon: 'i-carbon-headphones' },
  { kind: 'binaural-stop', label: 'Stop the binaural tone', param: null, icon: 'i-carbon-headphones' },
  { kind: 'hypno-on', label: 'Turn the hypno overlay on', param: null, icon: 'i-carbon-circle-dash' },
  { kind: 'hypno-off', label: 'Turn the hypno overlay off', param: null, icon: 'i-carbon-circle-dash' },
  { kind: 'cool-down', label: 'Cool down, then pause', param: 'seconds', value: 20, icon: 'i-carbon-temperature-frigid' },
  { kind: 'pause', label: 'Pause the video', param: null, icon: 'i-carbon-pause-filled' },
  { kind: 'plugin', label: 'Run a plugin command', param: 'command', icon: 'i-carbon-plug' },
  { kind: 'toast', label: 'Show a message', param: 'text', icon: 'i-carbon-chat' },
  { kind: 'face', label: 'Say a line on the face', param: 'text', icon: 'i-carbon-face-wink' },
]

/** Every field a trigger, condition or action can carry besides its kind, for the editor. */
export type RuleParams = Partial<Omit<Trigger, 'kind'> & Omit<Condition, 'kind'> & Omit<RuleAction, 'kind'>>

// ─── Rules ────────────────────────────────────────────────────────────────────

export interface Rule {
  id: string
  name: string
  enabled: boolean
  trigger: Trigger
  conditions: Condition[]
  actions: RuleAction[]
  cooldownSec: number
}

export interface RulesConfig {
  /** Master switch: off, nothing fires. */
  enabled: boolean
  /** Across every rule. */
  maxPerMinute: number
  rules: Rule[]
}

export const MIN_COOLDOWN_SEC = 5
export const MAX_COOLDOWN_SEC = 3600
export const DEFAULT_COOLDOWN_SEC = 60
export const DEFAULT_MAX_PER_MINUTE = 6
export const MAX_PER_MINUTE_LIMIT = 30
export const MAX_RULES = 50
export const MAX_ACTIONS = 6
export const MAX_CONDITIONS = 6
export const MAX_TEXT = 120
/** A cool-down takes this long at most. */
export const MAX_COOL_DOWN_SEC = 120
/** A heart line comes down at most this much per edge (lib/heartRate caps the total). */
export const MAX_LOWER_PER_EDGE = 20
/** Vibration strength a rule can set: low enough to feel, never quite off. */
export const MIN_VIBE_PCT = 5

/** Margins a noisy level has to fall back past before it can fire again. */
export const HEART_MARGIN = 3
export const SCRIPT_MARGIN = 5

/** Events within this long of a rule's action are counted as caused by it. */
export const CAUSE_WINDOW_MS = 2500

let seq = 0
export function ruleId(): string {
  seq = (seq + 1) % 1e6
  return `r${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

// ─── Templates ────────────────────────────────────────────────────────────────

/** Starters, all off until switched on. Fixed ids so a reset finds them again. */
export const TEMPLATES: readonly Rule[] = [
  {
    id: 'tpl-heart-build',
    name: 'Heart rate over 130 during Build → edge',
    enabled: false,
    trigger: { kind: 'heart-above', value: 130 },
    conditions: [{ kind: 'phase', phase: 'build' }],
    actions: [{ kind: 'edge' }],
    cooldownSec: 90,
  },
  {
    id: 'tpl-twenty-minutes',
    name: 'After 20 minutes → intensity +10%',
    enabled: false,
    trigger: { kind: 'minutes', value: 20 },
    conditions: [],
    actions: [{ kind: 'intensity-nudge', value: 10 }, { kind: 'toast', text: '20 minutes in. A little more.' }],
    cooldownSec: 60,
  },
  {
    id: 'tpl-finish-cool',
    name: 'On finish → cool down and pause',
    enabled: false,
    trigger: { kind: 'finish' },
    conditions: [],
    actions: [{ kind: 'cool-down', value: 20 }],
    cooldownSec: 60,
  },
  {
    id: 'tpl-peak-hypno',
    name: 'Peak starts → hypno overlay on',
    enabled: false,
    trigger: { kind: 'phase', phase: 'peak' },
    conditions: [],
    actions: [{ kind: 'hypno-on' }],
    cooldownSec: 60,
  },
  {
    id: 'tpl-edge-breathe',
    name: 'Edge called → "breathe" on the face',
    enabled: false,
    trigger: { kind: 'edge' },
    conditions: [],
    actions: [{ kind: 'face', text: 'breathe' }],
    cooldownSec: 10,
  },
]

export function defaultRulesConfig(): RulesConfig {
  return {
    enabled: true,
    maxPerMinute: DEFAULT_MAX_PER_MINUTE,
    rules: TEMPLATES.map(cloneRule),
  }
}

export function cloneRule(r: Rule): Rule {
  return {
    ...r,
    trigger: { ...r.trigger },
    conditions: r.conditions.map(c => ({ ...c })),
    actions: r.actions.map(a => ({ ...a })),
  }
}

/** The trigger, conditions and actions of a rule that name a tag ("A video with a tag starts", "Video has tag", ...). */
function tagParts(r: Rule, tag: string): { tag?: string }[] {
  const t = cleanTag(tag)
  return t ? [r.trigger, ...r.conditions, ...r.actions].filter(p => p.tag !== undefined && cleanTag(p.tag) === t) : []
}

/** Whether a rule names this library tag anywhere. */
export function ruleNamesTag(r: Rule, tag: string): boolean {
  return tagParts(r, tag).length > 0
}

/** A library tag renamed (or merged into another): rules that name it follow. Changes `cfg` in place; returns the rules that changed. */
export function renameTagInRules(cfg: RulesConfig, from: string, to: string): Rule[] {
  const t = cleanTag(to)
  if (!t || cleanTag(from) === t)
    return []
  return cfg.rules.filter((r) => {
    const parts = tagParts(r, from)
    for (const p of parts)
      p.tag = t
    return parts.length > 0
  })
}

export function newRule(): Rule {
  return {
    id: ruleId(),
    name: 'New rule',
    enabled: false,
    trigger: { kind: 'edge' },
    conditions: [],
    actions: [{ kind: 'toast', text: 'Edge' }],
    cooldownSec: DEFAULT_COOLDOWN_SEC,
  }
}

// ─── Sanitising (storage and backups) ───────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function num(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback
}

function str(v: unknown, max = MAX_TEXT): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

function phaseOf(v: unknown): RulePhase {
  return RULE_PHASES.some(p => p.value === v) ? v as RulePhase : 'build'
}

/** Normalised the way library tags are: lower case, single spaces. */
export function cleanTag(v: unknown): string {
  return str(v, 40).replace(/[",\s]+/g, ' ').trim().replace(/^#+\s*/, '').toLowerCase()
}

/** Range a param of each kind is kept in. */
function paramRange(p: ParamKind): readonly [number, number] {
  switch (p) {
    case 'bpm': return [30, 230]
    case 'rise': return [2, 60]
    case 'over': return [3, 100]
    case 'minutes': return [1, 600]
    case 'percent': return [0, 100]
    case 'delta': return [-90, 90]
    case 'seconds': return [0, MAX_COOL_DOWN_SEC]
    case 'count': return [0, 500]
    case 'speed': return [0.25, 4]
    default: return [0, 0]
  }
}

/** Range a trigger's, condition's or action's number is kept in. */
export function kindRange(def: KindDef<string>): readonly [number, number] {
  return def.range ?? paramRange(def.param)
}

/** A number as a param of this kind holds it: speeds in 0.05 steps, the rest whole. */
export function roundParam(p: ParamKind, v: number): number {
  return p === 'speed' ? Math.round(v * 20) / 20 : Math.round(v)
}

const STROKE_VALUES = new Set<unknown>(STROKE_OPTIONS.map(o => o.value))
const CURVE_VALUES = new Set<unknown>(VIBE_CURVE_OPTIONS.map(o => o.value))

function sanitiseParams<T extends { value?: number, phase?: RulePhase, tag?: string, text?: string, source?: MotionSourceName }>(
  raw: Record<string, unknown>,
  def: KindDef<string>,
): Partial<T> {
  const out: Record<string, unknown> = {}
  switch (def.param) {
    case 'strokes':
      out.strokes = STROKE_VALUES.has(raw.strokes) ? raw.strokes : 'double'
      break
    case 'curve':
      out.curve = CURVE_VALUES.has(raw.curve) ? raw.curve : 'linear'
      break
    case 'command':
      out.plugin = str(raw.plugin, 120)
      out.command = str(raw.command, 120)
      out.label = str(raw.label, 160)
      break
    case 'video':
      out.video = str(raw.video, 400)
      out.label = str(raw.label, 200)
      break
    case 'phase':
      out.phase = phaseOf(raw.phase)
      break
    case 'tag':
      out.tag = cleanTag(raw.tag)
      break
    case 'text':
      out.text = str(raw.text)
      break
    case 'source':
      out.source = MOTION_SOURCE_NAMES.some(s => s.value === raw.source) ? raw.source : 'funscript'
      break
    case null:
      break
    default: {
      const [lo, hi] = kindRange(def)
      out.value = roundParam(def.param, num(raw.value, lo, hi, def.value ?? lo))
    }
  }
  // Only a line that does come down keeps the field, so older rules round-trip as they were.
  if (def.lowers) {
    const lower = Math.round(num(raw.lower, 0, MAX_LOWER_PER_EDGE, 0))
    if (lower > 0)
      out.lower = lower
  }
  return out as Partial<T>
}

export function normaliseTrigger(raw: unknown): Trigger | null {
  const r = raw as Record<string, unknown> | null
  const def = TRIGGERS.find(t => t.kind === r?.kind)
  if (!r || !def)
    return null
  const t: Trigger = { kind: def.kind, ...sanitiseParams<Trigger>(r, def) }
  // Reaching none is true from the start, so it could never fire.
  if (t.kind === 'edges-reach')
    t.value = Math.max(1, t.value ?? 1)
  return t
}

export function normaliseCondition(raw: unknown): Condition | null {
  const r = raw as Record<string, unknown> | null
  const def = CONDITIONS.find(t => t.kind === r?.kind)
  if (!r || !def)
    return null
  return { kind: def.kind, ...sanitiseParams<Condition>(r, def) }
}

export function normaliseAction(raw: unknown): RuleAction | null {
  const r = raw as Record<string, unknown> | null
  const def = ACTIONS.find(t => t.kind === r?.kind)
  if (!r || !def)
    return null
  const a: RuleAction = { kind: def.kind, ...sanitiseParams<RuleAction>(r, def) }
  if (a.kind === 'intensity-set')
    a.value = Math.max(MIN_INTENSITY_PCT, a.value ?? 60)
  if (a.kind === 'vibe-strength')
    a.value = Math.max(MIN_VIBE_PCT, a.value ?? 70)
  return a
}

export function normaliseRule(raw: unknown): Rule | null {
  const r = raw as Record<string, unknown> | null
  if (!r || typeof r !== 'object')
    return null
  const trigger = normaliseTrigger(r.trigger)
  if (!trigger)
    return null
  const actions = (Array.isArray(r.actions) ? r.actions : [])
    .map(normaliseAction)
    .filter((a): a is RuleAction => !!a)
    .slice(0, MAX_ACTIONS)
  return {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 64) : ruleId(),
    name: str(r.name, 80).trim() || 'Rule',
    enabled: r.enabled === true,
    trigger,
    conditions: (Array.isArray(r.conditions) ? r.conditions : [])
      .map(normaliseCondition)
      .filter((c): c is Condition => !!c)
      .slice(0, MAX_CONDITIONS),
    actions,
    cooldownSec: Math.round(num(r.cooldownSec, MIN_COOLDOWN_SEC, MAX_COOLDOWN_SEC, DEFAULT_COOLDOWN_SEC)),
  }
}

/** Whatever storage or a backup file holds, as a config that is safe to run. */
export function normaliseRulesConfig(raw: unknown): RulesConfig {
  const r = raw as Record<string, unknown> | null
  if (!r || typeof r !== 'object' || !Array.isArray(r.rules))
    return defaultRulesConfig()
  const seen = new Set<string>()
  const rules: Rule[] = []
  for (const x of r.rules) {
    const rule = normaliseRule(x)
    if (!rule)
      continue
    if (seen.has(rule.id))
      rule.id = ruleId()
    seen.add(rule.id)
    rules.push(rule)
    if (rules.length >= MAX_RULES)
      break
  }
  return {
    enabled: r.enabled !== false,
    maxPerMinute: Math.round(num(r.maxPerMinute, 1, MAX_PER_MINUTE_LIMIT, DEFAULT_MAX_PER_MINUTE)),
    rules,
  }
}

// ─── The session, as rules see it ───────────────────────────────────────────────

export interface RuleState {
  /** Wall clock, ms. */
  now: number
  /** Smoothed bpm, null with no monitor (or no reading). */
  bpm: number | null
  /** Beats gained over the last ~15 s. */
  heartRise: number | null
  /** The session engine's or a programme's phase; null when idle. */
  phase: RulePhase | null
  /** Minutes since the session started; null with no session. */
  sessionMinutes: number | null
  /** The intensity knob, percent. */
  intensity: number
  /** How hard the script is going right here against the rest of it, percent; null without one playing. */
  script: number | null
  /** The current video's tags, manual and automatic. */
  tags: readonly string[]
  playing: boolean
  panicked: boolean
  /** Resting heart rate: the one set by hand, or as measured; null until known. */
  resting: number | null
  /** Edges called this session (0 with none). */
  edges: number
  /** The video's playback speed, 1 at normal. */
  speed: number
  /** The stroke script's strokes, as written, doubled or halved; null without one. */
  strokes: StrokeCount | null
}

export type RuleEventKind = 'phase' | 'video-start' | 'video-end' | 'chapter' | 'edge' | 'edge-end' | 'finish'

export interface RuleEvent {
  kind: RuleEventKind
  /** For `phase`. */
  phase?: RulePhase
  /** The rule whose action caused it, so that rule does not answer itself. */
  causedBy?: string | null
  /** Short words for the log: a video name, a chapter. */
  detail?: string
}

export interface RuleMemory {
  /** When each rule last fired, ms. */
  lastFired: Record<string, number>
  /** Level triggers: armed to fire on the next false → true. Missing means not yet seen. */
  armed: Record<string, boolean>
  /** When anything fired in the last minute, for the cap. */
  recent: number[]
  /** The last time the cap held something back, so the log says it once a minute. */
  cappedAt: number
}

export function emptyMemory(): RuleMemory {
  return { lastFired: {}, armed: {}, recent: [], cappedAt: 0 }
}

export interface Firing {
  rule: Rule
  /** Why, in words: "heart rate 134 bpm, over 130". */
  reason: string
}

export interface StepResult {
  fired: Firing[]
  /** Rules that would have fired but for the per-minute cap. */
  capped: Rule[]
  memory: RuleMemory
}

// ─── Levels ─────────────────────────────────────────────────────────────────────

/** Speeds are decimals: ×1.5 set and ×1.5 played should match. */
const SPEED_EPS = 0.001

/**
 * Where a heart line sits now, in bpm. One set over resting needs a resting
 * rate (null without one). A line with `lower` comes down after each edge
 * this session, so it fires sooner as you get closer (lib/heartRate
 * lowerLine: 30 bpm at most, and never within 5 of resting).
 */
export function heartLine(x: { kind: string, value?: number, lower?: number }, s: Pick<RuleState, 'edges' | 'resting'>): number | null {
  const v = x.value ?? 0
  if (x.kind === 'heart-over-rest')
    return s.resting === null ? null : s.resting + lowerLine(v, x.lower, s.edges, LINE_FLOOR_OVER_REST)
  return lowerLine(v, x.lower, s.edges, s.resting === null ? 0 : s.resting + LINE_FLOOR_OVER_REST)
}

/** Whether a level trigger is true now; null when it cannot be known (no monitor). */
export function levelOn(t: Trigger, s: RuleState): boolean | null {
  const v = t.value ?? 0
  switch (t.kind) {
    case 'heart-above':
    case 'heart-over-rest': {
      const line = heartLine(t, s)
      return s.bpm === null || line === null ? null : s.bpm > line
    }
    case 'heart-below': return s.bpm === null ? null : s.bpm < v
    case 'heart-rising': return s.heartRise === null ? null : s.heartRise >= v
    case 'minutes': return s.sessionMinutes === null ? false : s.sessionMinutes >= v
    case 'edges-reach': return s.edges >= v
    case 'intensity-up': return s.intensity >= v
    case 'intensity-down': return s.intensity <= v
    case 'speed-up': return s.speed >= v - SPEED_EPS
    case 'speed-down': return s.speed <= v + SPEED_EPS
    case 'strokes': return s.strokes === null ? null : s.strokes === t.strokes
    case 'script-above': return s.script === null ? null : s.script > v
    default: return null
  }
}

/** Whether a level has fallen back far enough to fire again. */
export function levelRearmed(t: Trigger, s: RuleState): boolean {
  const v = t.value ?? 0
  switch (t.kind) {
    case 'heart-above':
    case 'heart-over-rest': {
      const line = heartLine(t, s)
      return s.bpm === null || line === null || s.bpm <= line - HEART_MARGIN
    }
    case 'heart-below': return s.bpm === null || s.bpm >= v + HEART_MARGIN
    case 'heart-rising': return s.heartRise === null || s.heartRise < v / 2
    case 'minutes': return s.sessionMinutes === null || s.sessionMinutes < v
    case 'edges-reach': return s.edges < v
    case 'intensity-up': return s.intensity < v
    case 'intensity-down': return s.intensity > v
    case 'speed-up': return s.speed < v - SPEED_EPS
    case 'speed-down': return s.speed > v + SPEED_EPS
    case 'strokes': return s.strokes !== t.strokes
    case 'script-above': return s.script === null || s.script <= v - SCRIPT_MARGIN
    default: return true
  }
}

export function conditionHolds(c: Condition, s: RuleState): boolean {
  const v = c.value ?? 0
  switch (c.kind) {
    case 'heart-above':
    case 'heart-over-rest': {
      const line = heartLine(c, s)
      return s.bpm !== null && line !== null && s.bpm > line
    }
    case 'heart-below': return s.bpm !== null && s.bpm < v
    case 'phase': return s.phase === c.phase
    case 'not-phase': return s.phase !== c.phase
    case 'minutes-over': return s.sessionMinutes !== null && s.sessionMinutes >= v
    case 'minutes-under': return s.sessionMinutes === null || s.sessionMinutes < v
    case 'edges-over': return s.edges > v
    case 'edges-under': return s.edges < v
    case 'edges-exactly': return s.edges === v
    case 'intensity-above': return s.intensity >= v
    case 'intensity-below': return s.intensity <= v
    case 'speed-above': return s.speed >= v - SPEED_EPS
    case 'speed-below': return s.speed <= v + SPEED_EPS
    case 'strokes': return s.strokes !== null && s.strokes === c.strokes
    case 'script-above': return s.script !== null && s.script > v
    case 'script-below': return s.script !== null && s.script < v
    case 'tag': return !!c.tag && s.tags.includes(c.tag)
    case 'not-tag': return !c.tag || !s.tags.includes(c.tag)
    case 'playing': return s.playing
  }
}

/** Whether an event is the one a trigger waits for. */
export function eventMatches(t: Trigger, e: RuleEvent, s: RuleState): boolean {
  switch (t.kind) {
    case 'phase': return e.kind === 'phase' && e.phase === t.phase
    case 'tag': return e.kind === 'video-start' && !!t.tag && s.tags.includes(t.tag)
    case 'video-start':
    case 'video-end':
    case 'chapter':
    case 'edge':
    case 'edge-end':
    case 'finish':
      return e.kind === t.kind
    default:
      return false
  }
}

// ─── Words ──────────────────────────────────────────────────────────────────────

function fmtMin(m: number): string {
  return m === 1 ? '1 minute' : `${m} minutes`
}

function fmtEdges(n: number): string {
  return n === 1 ? '1 edge' : `${n} edges`
}

/** ×1.5, ×0.75 */
export function fmtSpeed(v: number): string {
  return `×${Number(v.toFixed(2))}`
}

const strokesText = (s: StrokeCount | null | undefined) => TEMPO_TEXT[s ?? 'as-is'] ?? TEMPO_TEXT['as-is']

/** The session as the words need it, to say where a lowering heart line is now. */
export interface DescribeContext {
  edges: number
  resting: number | null
}

/**
 * ", 3 less per edge (124 now)": a heart line that comes down, and where it is
 * after the edges so far, in the line's own terms (over resting for one set
 * over resting).
 */
function lowerWords(x: { kind: string, value?: number, lower?: number }, ctx?: DescribeContext): string {
  if (!x.lower)
    return ''
  let now = ''
  if (ctx && ctx.edges > 0) {
    const line = heartLine(x, ctx)
    const shown = line === null ? null : x.kind === 'heart-over-rest' ? line - (ctx.resting ?? 0) : line
    if (shown !== null && shown !== x.value)
      now = ` (${shown} now)`
  }
  return `, ${x.lower} less per edge${now}`
}

/** "heart rate goes over 130 bpm" */
export function describeTrigger(t: Trigger, ctx?: DescribeContext): string {
  const v = t.value ?? 0
  switch (t.kind) {
    case 'heart-above': return `heart rate goes over ${v} bpm${lowerWords(t, ctx)}`
    case 'heart-below': return `heart rate drops under ${v} bpm`
    case 'heart-rising': return `heart rate climbs ${v} bpm in a few seconds`
    case 'heart-over-rest': return `heart rate goes ${v} bpm over resting${lowerWords(t, ctx)}`
    case 'phase': return `${phaseLabel(t.phase)} starts`
    case 'minutes': return `the session reaches ${fmtMin(v)}`
    case 'video-start': return 'a video starts'
    case 'video-end': return 'a video ends'
    case 'chapter': return 'a chapter starts'
    case 'tag': return `a video tagged "${t.tag || '?'}" starts`
    case 'edge': return 'an edge is called'
    case 'edge-end': return 'an edge ends'
    case 'edges-reach': return `edges this session reach ${v}`
    case 'finish': return 'you finish'
    case 'intensity-up': return `intensity rises to ${v}%`
    case 'intensity-down': return `intensity falls to ${v}%`
    case 'speed-up': return `video speed rises to ${fmtSpeed(v)}`
    case 'speed-down': return `video speed falls to ${fmtSpeed(v)}`
    case 'strokes': return `strokes switch to ${strokesText(t.strokes)}`
    case 'script-above': return `the script gets more intense than ${v}%`
  }
}

export function describeCondition(c: Condition, ctx?: DescribeContext): string {
  const v = c.value ?? 0
  switch (c.kind) {
    case 'heart-above': return `heart rate over ${v}${lowerWords(c, ctx)}`
    case 'heart-below': return `heart rate under ${v}`
    case 'heart-over-rest': return `heart rate ${v} over resting${lowerWords(c, ctx)}`
    case 'phase': return `in ${phaseLabel(c.phase)}`
    case 'not-phase': return `not in ${phaseLabel(c.phase)}`
    case 'minutes-over': return `${fmtMin(v)} or more in`
    case 'minutes-under': return `under ${fmtMin(v)} in`
    case 'edges-over': return `more than ${fmtEdges(v)} so far`
    case 'edges-under': return `fewer than ${fmtEdges(v)} so far`
    case 'edges-exactly': return `exactly ${fmtEdges(v)} so far`
    case 'intensity-above': return `intensity ${v}% or more`
    case 'intensity-below': return `intensity ${v}% or less`
    case 'speed-above': return `speed ${fmtSpeed(v)} or faster`
    case 'speed-below': return `speed ${fmtSpeed(v)} or slower`
    case 'strokes': return `strokes ${strokesText(c.strokes)}`
    case 'script-above': return `script over ${v}%`
    case 'script-below': return `script under ${v}%`
    case 'tag': return `tagged "${c.tag || '?'}"`
    case 'not-tag': return `not tagged "${c.tag || '?'}"`
    case 'playing': return 'a video playing'
  }
}

export function describeAction(a: RuleAction): string {
  const v = a.value ?? 0
  switch (a.kind) {
    case 'edge': return 'edge'
    case 'intensity-set': return `intensity to ${v}%`
    case 'intensity-nudge': return `intensity ${v >= 0 ? '+' : ''}${v}%`
    case 'vibe-strength': return `vibration ${v}%`
    case 'vibe-curve': return `vibration ${(VIBE_CURVE_OPTIONS.find(o => o.value === a.curve)?.label ?? 'Linear').toLowerCase()}`
    case 'motion-source': return `motion from ${MOTION_SOURCE_NAMES.find(s => s.value === a.source)?.label ?? a.source}`
    case 'strokes': return `strokes ${strokesText(a.strokes)}`
    case 'next': return 'next video'
    case 'random': return 'random video'
    case 'random-tag': return `random "${a.tag || '?'}" video`
    case 'play-video': return `play "${a.label || a.video || '?'}"`
    case 'keep-longer': return 'keep the clip longer'
    case 'bookmark': return 'bookmark'
    case 'plugin': return a.label || a.command ? `run ${a.label || a.command}` : 'run a plugin command (none picked)'
    case 'binaural-start': return 'binaural on'
    case 'binaural-stop': return 'binaural off'
    case 'hypno-on': return 'hypno on'
    case 'hypno-off': return 'hypno off'
    case 'cool-down': return `cool down ${v}s and pause`
    case 'pause': return 'pause'
    case 'toast': return `say "${a.text || '…'}"`
    case 'face': return `face says "${a.text || '…'}"`
  }
}

/**
 * One line for the list: "When heart rate goes over 130 bpm, in Build: edge".
 * Given the session, a heart line that comes down says where it is now.
 */
export function describeRule(r: Rule, ctx?: DescribeContext): string {
  const when = describeTrigger(r.trigger, ctx)
  const cond = r.conditions.map(c => describeCondition(c, ctx)).join(', ')
  const then = r.actions.length ? r.actions.map(describeAction).join(', ') : 'nothing yet'
  return `When ${when}${cond ? `, ${cond}` : ''}: ${then}`
}

/** What made a trigger fire, with the reading that did it. */
export function firingReason(t: Trigger, s: RuleState, e?: RuleEvent): string {
  switch (t.kind) {
    case 'heart-above':
      return `Heart rate ${s.bpm ?? '?'} bpm (over ${heartLine(t, s) ?? t.value})`
    case 'heart-below':
      return `Heart rate ${s.bpm ?? '?'} bpm (under ${t.value})`
    case 'heart-over-rest': {
      const line = heartLine(t, s)
      const over = s.bpm !== null && s.resting !== null ? s.bpm - s.resting : '?'
      return `Heart rate ${s.bpm ?? '?'} bpm, ${over} over resting (line ${line === null || s.resting === null ? t.value : line - s.resting})`
    }
    case 'heart-rising':
      return `Heart rate up ${Math.round(s.heartRise ?? 0)} bpm in a few seconds`
    case 'minutes':
      return `${Math.floor(s.sessionMinutes ?? 0)} minutes into the session`
    case 'edges-reach':
      return `${fmtEdges(s.edges)} this session`
    case 'intensity-up':
    case 'intensity-down':
      return `Intensity at ${Math.round(s.intensity)}%`
    case 'speed-up':
    case 'speed-down':
      return `Video speed ${fmtSpeed(s.speed)}`
    case 'strokes':
      return `Strokes ${strokesText(s.strokes)}`
    case 'script-above':
      return `Script at ${Math.round(s.script ?? 0)}% here`
    case 'phase':
      return `${phaseLabel(e?.phase)} started`
    case 'tag':
      return `Tagged "${t.tag}"${e?.detail ? `: ${e.detail}` : ''}`
    case 'video-start':
      return `Started${e?.detail ? `: ${e.detail}` : ''}`
    case 'video-end':
      return `Ended${e?.detail ? `: ${e.detail}` : ''}`
    case 'chapter':
      return `Chapter${e?.detail ? `: ${e.detail}` : ''}`
    case 'edge':
      return `Edge called${e?.detail ? ` (${e.detail})` : ''}`
    case 'edge-end':
      return 'Edge over'
    case 'finish':
      return 'Finish marked'
  }
}

// ─── The step ───────────────────────────────────────────────────────────────────

const MINUTE = 60_000

/**
 * One step: given the session now and what happened since the last step,
 * which rules fire. Pure; the returned memory replaces the old one.
 */
export function evaluate(
  cfg: RulesConfig,
  state: RuleState,
  events: readonly RuleEvent[],
  memory: RuleMemory,
): StepResult {
  const mem: RuleMemory = {
    lastFired: { ...memory.lastFired },
    armed: { ...memory.armed },
    recent: memory.recent.filter(t => state.now - t < MINUTE),
    cappedAt: memory.cappedAt,
  }
  const fired: Firing[] = []
  const capped: Rule[] = []
  // Off, or in a panic: nothing fires, and every level has to go false and
  // true again afterwards, so nothing goes off the moment it is resumed.
  const live = cfg.enabled && !state.panicked

  for (const rule of cfg.rules) {
    const t = rule.trigger
    const event = isEventTrigger(t.kind)

    if (!live || !rule.enabled) {
      if (!event)
        mem.armed[rule.id] = false
      continue
    }

    let reason: string | null = null
    if (event) {
      const e = events.find(x => x.causedBy !== rule.id && eventMatches(t, x, state))
      if (e)
        reason = firingReason(t, state, e)
    }
    else {
      const on = levelOn(t, state)
      const seen = rule.id in mem.armed
      if (!seen) {
        // First look: true already is not a crossing.
        mem.armed[rule.id] = on !== true
        continue
      }
      if (!mem.armed[rule.id]) {
        if (levelRearmed(t, state))
          mem.armed[rule.id] = true
        continue
      }
      if (on === true)
        reason = firingReason(t, state)
    }
    if (reason === null)
      continue

    // Held back by a condition or the cooldown, a level stays armed and fires
    // as soon as they allow while it is still true; an event is simply missed.
    if (!rule.conditions.every(c => conditionHolds(c, state)))
      continue
    const last = mem.lastFired[rule.id]
    if (last !== undefined && state.now - last < rule.cooldownSec * 1000)
      continue
    if (!rule.actions.length)
      continue
    if (mem.recent.length >= cfg.maxPerMinute) {
      if (state.now - mem.cappedAt >= MINUTE) {
        mem.cappedAt = state.now
        capped.push(rule)
      }
      continue
    }

    mem.lastFired[rule.id] = state.now
    mem.recent.push(state.now)
    if (!event)
      mem.armed[rule.id] = false
    fired.push({ rule, reason })
  }

  // Forget rules that are gone.
  const ids = new Set(cfg.rules.map(r => r.id))
  for (const id of Object.keys(mem.armed)) {
    if (!ids.has(id))
      delete mem.armed[id]
  }
  for (const id of Object.keys(mem.lastFired)) {
    if (!ids.has(id))
      delete mem.lastFired[id]
  }
  return { fired, capped, memory: mem }
}

// ─── Log ──────────────────────────────────────────────────────────────────────

export interface RuleLogEntry {
  at: number
  ruleId: string
  name: string
  reason: string
  /** What it did, or why it could not. */
  did: string
  tone: 'ok' | 'warn' | 'muted'
}

export const LOG_MAX = 50

export function pushLog(log: readonly RuleLogEntry[], entry: RuleLogEntry): RuleLogEntry[] {
  const next = [entry, ...log]
  return next.length > LOG_MAX ? next.slice(0, LOG_MAX) : next
}

// ─── Intensity ramps ───────────────────────────────────────────────────────────

/** How fast a rule moves the intensity knob, per second (0–1 scale). */
export const RAMP_PER_SEC = 0.05

/** The knob's next value on the way from `from` to `to`, `dt` seconds on. */
export function rampStep(from: number, to: number, dt: number, perSec = RAMP_PER_SEC): number {
  const step = Math.max(0, perSec * dt)
  if (Math.abs(to - from) <= step)
    return to
  return from + Math.sign(to - from) * step
}

/** Where a set or nudge takes the knob from where it is now, inside the knob's own 10–200%. */
export function intensityTarget(a: RuleAction, current: number): number {
  const v = (a.value ?? 0) / 100
  const raw = a.kind === 'intensity-set' ? v : current + v
  return Math.min(MAX_INTENSITY, Math.max(MIN_INTENSITY, Math.round(raw * 100) / 100))
}

// ─── Vibration ─────────────────────────────────────────────────────────────────

/** Floor and ceiling keep this far apart, as the Device panel keeps them. */
export const VIBE_SPAN = 0.05

/**
 * A toy's floor and ceiling once a rule sets its strength (the ceiling) to
 * `pct`: the floor comes down with it when it would be left above.
 */
export function vibeCeiling(cur: { min: number, max: number }, pct: number): { min: number, max: number } {
  const max = Math.min(1, Math.max(VIBE_SPAN, Math.round(pct) / 100))
  return { min: Math.max(0, Math.min(cur.min, Math.round((max - VIBE_SPAN) * 100) / 100)), max }
}

// ─── Plugin commands ───────────────────────────────────────────────────────────

/** What a rule needs to know of a plugin; pluginStore's PluginInfo fits. */
export interface CommandHost {
  manifest: { id: string, name: string }
  status: string
  commands: readonly { id: string, title: string }[]
}

/**
 * The command a rule names, or why it cannot run: none picked, the plugin
 * gone or switched off, or the command no longer there. Said plainly, since
 * the panel shows it, and the log says it when the rule fires and nothing
 * happens.
 */
export function findPluginCommand<P extends CommandHost>(
  plugins: readonly P[],
  a: Pick<RuleAction, 'plugin' | 'command' | 'label'>,
): { plugin: P, command: P['commands'][number] } | { why: string } {
  if (!a.plugin || !a.command)
    return { why: 'No command picked' }
  const p = plugins.find(x => x.manifest.id === a.plugin)
  if (!p)
    return { why: `${a.label?.split(':')[0] || a.plugin} isn't installed` }
  if (p.status === 'off')
    return { why: `${p.manifest.name} is switched off` }
  if (p.status === 'error')
    return { why: `${p.manifest.name} failed to start` }
  if (p.status !== 'on')
    return { why: `${p.manifest.name} is still starting` }
  const command = p.commands.find(c => c.id === a.command)
  if (!command)
    return { why: `${p.manifest.name} has no such command now` }
  return { plugin: p, command }
}
