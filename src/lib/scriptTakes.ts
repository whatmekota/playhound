/**
 * A video's scripts as takes: the main one with its linked axes
 * ("Clip.funscript", "Clip.roll.funscript"), and each alternate with its own
 * ("Clip (soft).funscript", "Clip (soft).roll.funscript", or "Clip (alt
 * 2)…" where a take had no label, as a post saved by playhound names them,
 * see postDownload.ts). Deleting a take from the
 * Scripts panel or the library deletes these files together.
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

export interface ScriptTake {
  /** See takeKeyOf. */
  key: string
  /** "alt 2", "bounce"; '' for a take named like the video. */
  name: string
  /** The take that plays as the video's script: named like it, or one standing in (matchScripts). */
  main: boolean
  /** Its files: the stroke (or merged) script first, then its axes in the usual order. */
  files: File[]
}

/** How a take is called in a list: "Main" (with its name when it stands in for one), or its name. */
export function takeLabel(t: Pick<ScriptTake, 'main' | 'name'>): string {
  if (t.main)
    return t.name ? `Main · ${t.name}` : 'Main'
  return t.name || 'Alternate'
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
      take = { key, name: takeNameOf(m.file.name, base), main: false, files: [] }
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
