import type { PostScript } from '~/lib/postScripts'
import { sanitizeFilename } from '~/lib/fsRename'
import { MEDIA_EXT } from '~/lib/mediaFiles'
import { nameLikeness } from '~/lib/postScripts'
import { readTag, SUBTITLE_EXT } from '~/lib/subtitles'

/**
 * File names for saving a video from a post together with its scripts.
 *
 * The library pairs a video with its scripts by name (`Name.mp4`,
 * `Name.funscript`, `Name.roll.funscript`), and a post's files rarely share
 * one. So everything is saved under the video's name, each script keeping the
 * axis it was found to drive (see postScripts.ts).
 */

/** A base name from a video title: no extension, nothing a file system rejects. */
export function baseNameFor(title: string): string {
  const base = sanitizeFilename(title.replace(MEDIA_EXT, ''))
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .slice(0, 150)
    .trim()
  return base || 'video'
}

/** The extension to save a video (or an audio file) with, from its title, its Content-Type, or mp4. */
export function videoExtFor(title: string, contentType?: string | null): string {
  const fromTitle = MEDIA_EXT.exec(title)?.[0]
  if (fromTitle)
    return fromTitle.toLowerCase()
  const type = (contentType ?? '').toLowerCase()
  if (type.startsWith('audio/')) {
    const sub = type.slice(6).split(';')[0].trim()
    return ({ 'mpeg': '.mp3', 'mp3': '.mp3', 'mp4': '.m4a', 'x-m4a': '.m4a', 'aac': '.aac', 'ogg': '.ogg', 'opus': '.opus', 'flac': '.flac', 'x-flac': '.flac', 'wav': '.wav', 'x-wav': '.wav', 'wave': '.wav' } as Record<string, string>)[sub] ?? '.mp3'
  }
  if (type.includes('webm'))
    return '.webm'
  if (type.includes('matroska'))
    return '.mkv'
  if (type.includes('quicktime'))
    return '.mov'
  return '.mp4'
}

export interface DownloadNames {
  video: string
  /** The post's file name → the name to save it under. */
  scripts: { filename: string, saveAs: string }[]
}

/**
 * Names for one video and its scripts. The first stroke script takes the bare
 * name; further ones become alternatives the library recognises, `Name (alt
 * 2).funscript`; an axis script whose axis is taken already gets the same
 * treatment rather than overwriting it.
 */
export function downloadNames(base: string, ext: string, scripts: PostScript[]): DownloadNames {
  const taken = new Set<string>()
  const out: DownloadNames = { video: `${base}${ext}`, scripts: [] }
  for (const s of scripts) {
    const axis = s.suffix === 'default' ? '' : `.${s.suffix}`
    let saveAs = `${base}${axis}.funscript`
    for (let n = 2; taken.has(saveAs.toLowerCase()); n++)
      saveAs = `${base} (alt ${n})${axis}.funscript`
    taken.add(saveAs.toLowerCase())
    out.scripts.push({ filename: s.filename, saveAs })
  }
  return out
}

/**
 * The language and flag tags that end a subtitle file's name ("Clip.en.srt"
 * → "en", "Clip.eng.forced.vtt" → "eng.forced"), or '' when it ends in none.
 */
export function subtitleTagOf(filename: string): string {
  const ext = SUBTITLE_EXT.exec(filename)?.[0] ?? ''
  const segs = filename.slice(0, filename.length - ext.length).split('.')
  const tags: string[] = []
  for (let i = segs.length - 1; i > 0 && tags.length < 2; i--) {
    const t = readTag(segs[i])
    if (!t.lang && !t.flags.length)
      break
    tags.unshift(segs[i])
  }
  return tags.join('.')
}

/**
 * Names for a post's subtitles saved beside the video named `base`, so the
 * player finds them: each keeps its language ("Name.en.srt"), one without
 * any gets the bare name ("Name.srt"), and a second of the same kind a number
 * ("Name.2.srt").
 */
export function subtitleSaveNames(base: string, filenames: string[]): { filename: string, saveAs: string }[] {
  const taken = new Set<string>()
  return filenames.map((filename) => {
    const ext = (SUBTITLE_EXT.exec(filename)?.[0] ?? '.srt').toLowerCase()
    const tag = subtitleTagOf(filename)
    const head = tag ? `${base}.${tag}` : base
    let saveAs = `${head}${ext}`
    for (let n = 2; taken.has(saveAs.toLowerCase()); n++)
      saveAs = `${head}.${n}${ext}`
    taken.add(saveAs.toLowerCase())
    return { filename, saveAs }
  })
}

/**
 * Which of a post's subtitle files go with one of its videos. With one video,
 * all of them. With several: those named like one of the scripts picked for
 * this video, or clearly closest by name to this video's title among all of
 * the post's titles. None when that can't be told: no subtitles beats the
 * wrong ones.
 */
export function subtitlesForVideo(subs: string[], video: { index: number, titles: string[], scripts: string[] }): string[] {
  if (video.titles.length <= 1)
    return subs
  const stems = video.scripts.map(s => s.replace(/\.funscript$/i, '').toLowerCase())
  return subs.filter((sub) => {
    const ext = SUBTITLE_EXT.exec(sub)?.[0] ?? ''
    const tag = subtitleTagOf(sub)
    const stem = sub.slice(0, sub.length - ext.length - (tag ? tag.length + 1 : 0)).toLowerCase()
    if (stems.some(s => s === stem || s.startsWith(`${stem}.`)))
      return true
    const scores = video.titles.map(t => nameLikeness(stem, t))
    const best = Math.max(...scores)
    return best > 0 && scores.filter(s => s === best).length === 1 && scores.indexOf(best) === video.index
  })
}

/** The same names with ` (n)` after the base, for when the first choice exists. */
export function withCopyNumber(names: DownloadNames, base: string, n: number): DownloadNames {
  const swap = (name: string) => `${base} (${n})${name.slice(base.length)}`
  return { video: swap(names.video), scripts: names.scripts.map(s => ({ ...s, saveAs: swap(s.saveAs) })) }
}

/**
 * The creator to give a saved video: the person who posted it, but only when
 * nothing names one already. Not over a creator its saved info has (set by
 * hand, or by an earlier download), and not when one of its scripts names
 * its own creator in its metadata: the library shows that one, and the
 * saved info would hide it.
 */
export function creatorToSave(poster: string | null | undefined, stored: string | null | undefined, scriptCreators: readonly (string | null | undefined)[]): string | null {
  const name = poster?.trim()
  if (!name || stored?.trim() || scriptCreators.some(c => c?.trim()))
    return null
  return name
}
