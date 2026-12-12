/**
 * A video's scripts as takes: the main one with its linked axes
 * ("Clip.funscript", "Clip.roll.funscript"), and each alternate with its own
 * ("Clip (soft).funscript", "Clip (soft).roll.funscript", or "Clip (alt
 * 2)…" where a take had no label, as a post saved by playhound names them,
 * see postDownload.ts). Deleting a take from the
 * Scripts panel or the library deletes these files together.
 *
 * Which take is the main one, and what each is called, can be changed for a
 * video in the Scripts panel: kept in its saved info (VideoMeta.mainTake and
 * takeNames, by takeIdOf), never by renaming files.
 *
 * Vue-free so it is unit tested directly.
 */
import type { ScriptMatch } from '~/stores/libraryStore'
import { AXIS_PRIORITY, knownAxis } from './axisMap'

const SCRIPT_EXT = /\.funscript$/i

/** The axis a script's name ends in (".roll" → "roll", restim's ".alpha" → "alpha"), or '' when none (a stroke, or a merged script). */
export function axisSuffixOf(fileName: string): string {
  const stem = fileName.replace(SCRIPT_EXT, '')
  const last = /\.([^.\s]+)$/.exec(stem)?.[1]?.toLowerCase()
  return last && knownAxis(last) ? last : ''
}

/** The channel a script's name says it drives: its axis (E… for restim's), or L0 for none. */
export function channelOfName(fileName: string): string {
  const axis = axisSuffixOf(fileName)
  return axis ? knownAxis(axis)!.channel : 'L0'
}

/** The script's name without ".funscript" and the axis it ends in, as written: "Clip (alt 2).roll.funscript" → "Clip (alt 2)". */
function takeStem(fileName: string, base: string): string {
  const stem = fileName.replace(SCRIPT_EXT, '')
  const axis = axisSuffixOf(fileName)
  const bare = axis ? stem.slice(0, -(axis.length + 1)) : stem
  // A video whose own name ends like an axis ("Clip.roll.mp4") keeps it.
  return bare.length >= base.length ? bare : stem
}

/**
 * Which take of a video a script is: its name without ".funscript" and any
 * axis, lower-cased. "Clip (alt 2).roll.funscript" and "Clip (alt
 * 2).funscript" are both "clip (alt 2)"; "Clip.roll.funscript" is "clip",
 * the video's main take. `base` is the video's pairing base (lower-cased,
 * no extension).
 */
export function takeKeyOf(fileName: string, base: string): string {
  return takeStem(fileName, base).toLowerCase()
}

/** What a take adds to the video's name, without the brackets and dashes around it: " (alt 2)" → "alt 2". */
export function takeNameOf(fileName: string, base: string): string {
  return takeStem(fileName, base).slice(base.length).replace(/^[\s\-_.(]+|[\s\-_.)]+$/g, '').trim()
}

/**
 * A take as a video's saved info names it: what the take's name adds to the
 * video's, lower-cased (" (soft)", " [pmv]"), '' for the take named like the
 * video. Not the whole name, so a choice holds through a rename of the video
 * (its scripts keep what they add). Null for a script not named after it.
 */
export function takeIdOf(fileName: string, videoName: string): string | null {
  const base = videoName.replace(/\.[^.]+$/, '').toLowerCase()
  const key = takeKeyOf(fileName, base)
  return key.startsWith(base) ? key.slice(base.length) : null
}

export interface ScriptTake {
  /** See takeKeyOf. */
  key: string
  /** See takeIdOf. */
  id: string
  /** "alt 2", "bounce"; '' for a take named like the video. */
  name: string
  /** The take that plays as the video's script: named like it, or one standing in (matchScripts). */
  main: boolean
  /** Its files: the stroke (or merged) script first, then its axes in the usual order. */
  files: File[]
}

/**
 * How a take is called in a list: "Main" (with its name when it has one:
 * "Main · soft"), or its name. `given` is a name given to it in the Scripts
 * panel, over the one from the file. The take named like the video is
 * "Original" once another is the main one.
 */
export function takeLabel(t: Pick<ScriptTake, 'main' | 'name'> & { id?: string | null }, given?: string): string {
  const name = given || t.name
  if (t.main)
    return name ? `Main · ${name}` : 'Main'
  return name || (t.id === '' ? 'Original' : 'Alternate')
}

/** The longest name a take can be given. */
export const MAX_TAKE_NAME = 40

/** A name as typed, tidied: one line, single spaces, not too long. '' means none (the file's name shows). */
export function cleanTakeName(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_TAKE_NAME).trim() : ''
}

/** What a video's saved info says about its takes. */
export interface TakeChoice {
  /** The take picked as the main one (a takeIdOf); null for the usual one. */
  mainTake: string | null
  /** Names given to takes, by takeIdOf. */
  names: Record<string, string>
}

/** The take choice in a video's saved info, as far as it can be trusted (it may come from a backup). */
export function readTakeChoice(meta: { mainTake?: unknown, takeNames?: unknown } | null | undefined): TakeChoice {
  const mainTake = typeof meta?.mainTake === 'string' && meta.mainTake.length <= 200 ? meta.mainTake : null
  const names: Record<string, string> = {}
  const given = meta?.takeNames
  if (given && typeof given === 'object' && !Array.isArray(given)) {
    for (const [id, name] of Object.entries(given)) {
      const clean = cleanTakeName(name)
      if (clean && id.length <= 200)
        names[id] = clean
    }
  }
  return { mainTake, names }
}

/** Saved info with `choice` in it; the fields go when there is nothing to keep. */
export function withTakeChoice<M extends { mainTake?: string, takeNames?: Record<string, string> }>(meta: M, choice: TakeChoice): M {
  const next = { ...meta }
  if (choice.mainTake === null)
    delete next.mainTake
  else
    next.mainTake = choice.mainTake
  if (Object.keys(choice.names).length)
    next.takeNames = { ...choice.names }
  else
    delete next.takeNames
  return next
}

/** Takes with a video's picked main take as the main one, where it is one of them; the order stays. */
export function withMainTake<T extends Pick<ScriptTake, 'id' | 'main'>>(takes: T[], mainTake: string | null): T[] {
  if (mainTake === null || !takes.some(t => t.id === mainTake))
    return takes
  return takes.map(t => ({ ...t, main: t.id === mainTake }))
}

/** A loaded script, as much as picking takes needs of it. */
interface TakeScript {
  filename: string
  channel: string
  enabled: boolean
  isAlt: boolean
}

/** The main take that counts for these scripts: `mainTake` when one of them is of it, else null (the usual one). */
export function activeMainTake(list: readonly TakeScript[], videoName: string, mainTake: string | null): string | null {
  return mainTake !== null && list.some(s => takeIdOf(s.filename, videoName) === mainTake) ? mainTake : null
}

/**
 * Switch on what plays on each of `channels` (every channel when absent) as
 * the video opens: the main take's script where it has one for that axis,
 * else the axis's main script as the library paired it, else nothing. With
 * `mainTake` null, or of none of these scripts, that is what loading always
 * played.
 */
export function playMainTake(list: readonly TakeScript[], videoName: string, mainTake: string | null, channels?: ReadonlySet<string>): void {
  const chosen = activeMainTake(list, videoName, mainTake)
  for (const ch of new Set(list.map(s => s.channel))) {
    if (channels && !channels.has(ch))
      continue
    const here = list.filter(s => s.channel === ch)
    const pick = (chosen !== null ? here.find(s => takeIdOf(s.filename, videoName) === chosen) : undefined)
      ?? here.find(s => !s.isAlt)
      ?? null
    for (const s of here)
      s.enabled = s === pick
  }
}

/**
 * A video's scripts grouped into takes, the main take first, then the
 * alternates by name ("alt 2" before "alt 10"). `videoName` is the video's
 * file name, `matches` its scripts as the library paired them.
 */
export function scriptTakes(videoName: string, matches: readonly ScriptMatch[]): ScriptTake[] {
  const base = videoName.replace(/\.[^.]+$/, '').toLowerCase()
  const byKey = new Map<string, ScriptTake>()
  for (const m of matches) {
    const key = takeKeyOf(m.file.name, base)
    let take = byKey.get(key)
    if (!take) {
      take = { key, id: key.startsWith(base) ? key.slice(base.length) : key, name: takeNameOf(m.file.name, base), main: false, files: [] }
      byKey.set(key, take)
    }
    take.files.push(m.file)
    if (!m.isAlt)
      take.main = true
  }
  const rank = (f: File) => {
    const i = AXIS_PRIORITY.indexOf(channelOfName(f.name))
    return i < 0 ? AXIS_PRIORITY.length : i
  }
  for (const t of byKey.values())
    t.files.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  return [...byKey.values()].sort((a, b) =>
    Number(b.main) - Number(a.main)
    || Number(b.key === base) - Number(a.key === base)
    || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
}
