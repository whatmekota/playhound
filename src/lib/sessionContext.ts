import type { TraceContext } from './sessionTrace'

/**
 * What was going on in a session, as the History graph labels it: what drove
 * it (a programme, a plugin, the slideshow, generated motion, or just a
 * video), the effects on, script modifiers, how heart rate steered, and what
 * vibration followed. useSessionContext reads the stores into a snapshot
 * every few seconds; this turns it into plain labels, the same ones every
 * time, so a run of them makes one block on the graph.
 *
 * Vue-free so it is unit tested directly.
 */

export interface ContextSnapshot {
  /** A plugin driving it: its page on the stage with its own transport, or holding the stroke generator. By name. */
  plugin: string | null
  /** A programme running, by name. */
  programme: string | null
  /** A clip list playing, by its label. */
  clips: string | null
  slideshow: boolean
  wall: boolean
  /** The stroke generator running (no script): its source, and the mood with "Let playhound move it" (its label, and its id for the achievements). */
  motion: { source: string, direct: boolean, mood: string | null, moodId?: string | null } | null
  /** Something playing in the player. */
  playing: 'video' | 'audio' | null
  binaural: boolean
  hypno: boolean
  kerfus: { floating: boolean, window: boolean, cyd: boolean }
  /** Each tweaked script: its axis (null for the stroke) and what is set (describeTweaks). */
  tweaks: { axis: string | null, labels: string[] }[]
  /** Plugins reshaping the stroke (a motion filter), by name. */
  filters: string[]
  heart: { connected: boolean, steer: 'off' | 'calm' | 'push', guard: boolean }
  /** Vibrators connected: what each follows (labels), whether a toy has motor harmony on, and what an edge does to them; null with none. */
  vibe: { sources: string[], edge: 'follow' | 'keep' | 'rise' | null, harmony?: boolean } | null
}

const MOTION_LABEL: Record<string, string> = {
  session: 'Let playhound move it',
  beat: 'Moving to the binaural beat',
  pulse: 'Moving to the session pulse',
  music: 'Moving to the music',
}

const EDGE_VIBE_LABEL = {
  follow: 'Backs off on an edge',
  keep: 'Keeps going on an edge',
  rise: 'Goes up on an edge',
} as const

/** A script modifier's label, without the timing offset (a fix, not a change to the strokes). */
const isOffset = (label: string) => /^[+-]?\d+ ms$/.test(label)

export function describeContext(x: ContextSnapshot): TraceContext {
  const act: string[] = []
  if (x.plugin)
    act.push(`Plugin: ${x.plugin}`)
  if (x.programme)
    act.push(`Programme: ${x.programme}`)
  if (x.clips)
    act.push(`Clips: ${x.clips}`)
  if (x.slideshow)
    act.push('Slideshow')
  if (x.wall)
    act.push('Media wall')
  if (x.motion) {
    const m = x.motion
    if (m.source === 'manual')
      act.push(m.direct ? 'Stroke pad or gamepad' : 'Manual strokes')
    else if (m.source === 'session' && m.mood && !x.programme)
      act.push(`${MOTION_LABEL.session}: ${m.mood}`)
    else if (MOTION_LABEL[m.source] && !(m.source === 'session' && x.programme))
      act.push(MOTION_LABEL[m.source])
  }
  // A plain video only when nothing else drove it: a programme or the
  // slideshow plays one too, and saying so again adds nothing.
  if (!act.length && x.playing)
    act.push(x.playing === 'audio' ? 'Audio' : 'Video')

  const fx: string[] = []
  if (x.binaural)
    fx.push('Binaural beats')
  if (x.hypno)
    fx.push('Hypno')
  if (x.kerfus.floating)
    fx.push('Kerfus')
  if (x.kerfus.window)
    fx.push('Kerfus window')
  if (x.kerfus.cyd)
    fx.push('Kerfus on the CYD')

  const mod: string[] = []
  for (const t of x.tweaks) {
    for (const label of t.labels) {
      if (!isOffset(label))
        mod.push(t.axis ? `${t.axis}: ${label}` : label)
    }
  }
  for (const name of x.filters)
    mod.push(`${name} reshapes the stroke`)

  const steer: string[] = []
  if (x.heart.connected) {
    if (x.heart.steer === 'push')
      steer.push('Intensity up as arousal rises')
    else if (x.heart.steer === 'calm')
      steer.push('Intensity down as arousal rises')
    if (x.heart.guard)
      steer.push('Edges from heart rate')
  }

  const vmode: string[] = []
  if (x.vibe) {
    vmode.push(...new Set(x.vibe.sources.filter(Boolean)))
    if (x.vibe.harmony)
      vmode.push('Motor harmony')
    if (x.vibe.edge)
      vmode.push(EDGE_VIBE_LABEL[x.vibe.edge])
  }
  return { act, fx, mod: [...new Set(mod)], steer, vmode }
}

/**
 * What the achievements count time for, out of the same snapshot: 'kerfus',
 * 'kerfus-cyd', 'mod', 'steer', 'mood:<id>'. Only while something plays or
 * the stroke generator runs, so Kerfus left open with nothing going on counts
 * nothing. useSessionContext adds a sample's worth of seconds to each.
 */
export function contextMoments(x: ContextSnapshot): string[] {
  if (!x.playing && !x.motion)
    return []
  const out: string[] = []
  if (x.kerfus.floating || x.kerfus.window || x.kerfus.cyd)
    out.push('kerfus')
  if (x.kerfus.cyd)
    out.push('kerfus-cyd')
  // A timing offset is a fix, not a change to the strokes.
  if (x.filters.length || x.tweaks.some(t => t.labels.some(l => !isOffset(l))))
    out.push('mod')
  if (x.heart.connected && x.heart.steer !== 'off')
    out.push('steer')
  // A programme's own arc is the programme, not a mood picked.
  if (x.motion?.source === 'session' && x.motion.moodId && !x.programme)
    out.push(`mood:${x.motion.moodId}`)
  return out
}
