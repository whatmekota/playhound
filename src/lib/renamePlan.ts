/**
 * Naming the files that go with a video when it is renamed: its scripts
 * (main, extra axes, alternate takes) and its subtitles. Shared by the
 * Organizer and the library's Rename…, and pure, so it is tested as is.
 *
 * A file goes with a video when its name starts with the video's (case
 * ignored), followed by nothing more than its extension or a space,
 * bracket, dash, underscore or dot: "Clip.funscript", "Clip (Bounce).funscript",
 * "Clip.twist.funscript", "Clip.en.srt". Whatever follows the old name is kept.
 */
import { extOf, sanitizeFilename } from './fsRename'

/** What may follow a video's name in the name of a file that goes with it. */
const SEPARATOR = /^[\s\-_.([{]/

/** "Clip" for "Clip.mp4". */
export function stemOf(name: string): string {
  return name.slice(0, name.length - extOf(name).length)
}

/** Whether `fileName` is named after a video whose name without its extension is `base`. */
export function namedAfter(fileName: string, base: string): boolean {
  const n = fileName.toLowerCase()
  const b = base.toLowerCase()
  return !!b && n.startsWith(b) && SEPARATOR.test(n.slice(b.length))
}

/**
 * Whether a script paired with a video is the video's own, to be renamed or
 * deleted with it: named after it, and not after another video whose name is
 * as long or longer ("Clip 2 (alt).funscript" is Clip 2's, not Clip's; a
 * script two videos of the same name share is left alone). `isOther` says
 * whether a name (lower-cased, without its extension) is another video's.
 */
export function ownsCompanion(fileName: string, base: string, isOther: (base: string) => boolean): boolean {
  return namedAfter(fileName, base) && !claimedByOther(fileName, base.length, isOther)
}

/**
 * Whether a file named like a video whose name is `from` long is named after
 * another video with a name as long or longer ("Clip 2.roll.funscript" is
 * Clip 2's when there is a Clip 2, though it starts with "Clip" too).
 */
export function claimedByOther(fileName: string, from: number, isOther: (base: string) => boolean): boolean {
  // Only names the file's own name starts with can claim it: try each.
  const n = fileName.toLowerCase()
  for (let k = from; k < n.length; k++) {
    if (SEPARATOR.test(n[k]) && isOther(n.slice(0, k)))
      return true
  }
  return false
}

/** A file that goes with a video, named for the video's new name: " (Bounce).funscript" or ".en.srt" stays. */
export function companionName(name: string, oldBase: string, newBase: string): string {
  return newBase + name.slice(oldBase.length)
}

export interface RenameStep {
  from: string
  to: string
}

/**
 * The renames for giving `videoName` the new name `newBaseRaw` (without its
 * extension, which stays), and its `companions` (names that go with it)
 * theirs. The video's own step comes first. A string when it can't be done.
 */
export function renamePlan(videoName: string, newBaseRaw: string, companions: readonly string[]): { base: string, steps: RenameStep[] } | string {
  const ext = extOf(videoName)
  const oldBase = videoName.slice(0, videoName.length - ext.length)
  const base = sanitizeFilename(newBaseRaw).replace(/\.+$/, '')
  if (!base)
    return 'Give it a name'
  if (base === oldBase)
    return 'That is its name already'
  return {
    base,
    steps: [
      { from: videoName, to: base + ext },
      ...companions.map(c => ({ from: c, to: companionName(c, oldBase, base) })),
    ],
  }
}
