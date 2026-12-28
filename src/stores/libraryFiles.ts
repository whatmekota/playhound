import type { VideoEntry } from './libraryStore'
/**
 * Renaming and deleting a video's files from the library (its menu's
 * Rename… and Delete…): the video, and with it its own scripts and
 * subtitles. The files are changed through the library folder's handle, so
 * the same code works in the browser, the desktop app (where a delete goes
 * to the Recycle Bin) and the Android app (a folder of the Folders plugin,
 * where a delete is for good). What playhound keeps by the video's name goes
 * with a rename (stores/videoRename), and a video that is playing is let go
 * of first and picked up again after (a file in use may refuse to move).
 * Some of a video's scripts can go on their own too, a take at a time with
 * its axes (Delete scripts…, and the Scripts panel's takes).
 */
import type { ReleasedVideo } from './playbackStore'
import type { DeleteItem } from '~/lib/fsDelete'
import type { ScriptTake } from '~/lib/scriptTakes'
import { toRaw } from 'vue'
import { rememberPath } from '~/lib/browserApi'
import { deleteFiles, deletesToBin } from '~/lib/fsDelete'
import { exists, renameEntry } from '~/lib/fsRename'
import { mayLeave } from '~/lib/leaveGuard'
import { matchScripts, pairingBase, scriptMapOf } from '~/lib/mediaFiles'
import { forgetMetadata, moveMetadata } from '~/lib/metadataFolder'
import { renamePlan } from '~/lib/renamePlan'
import { scriptTakes } from '~/lib/scriptTakes'
import { useLibraryStore } from './libraryStore'
import { usePlaybackStore } from './playbackStore'
import { carryVideoData } from './videoRename'

/** Bigger than this, a file is not copied to rename it where the browser can't move one. */
const COPY_LIMIT = 64 * 1024 * 1024

const sameEntry = (a: VideoEntry | null | undefined, b: VideoEntry) => !!a && toRaw(a) === toRaw(b)

/** "Videos/sub/new.mp4" for "Videos/sub/old.mp4". */
const renamedPath = (path: string, name: string) => path.replace(/[^/]*$/, name)

/**
 * Give a video a new name (without its extension), and its own scripts and
 * subtitles theirs, keeping what follows its name in each (" (Bounce)",
 * ".en"). Nothing is renamed if any new name is taken. Resolves the video's
 * new file name, or null when the user kept their unsaved script edits.
 * Throws with a message to show.
 */
export async function renameVideo(entry: VideoEntry, newBase: string): Promise<string | null> {
  const library = useLibraryStore()
  const playback = usePlaybackStore()
  if (!library.canChangeFiles(entry))
    throw new Error('This video can\'t be renamed from here')
  const companions = library.companionsOf(entry)
  const plan = renamePlan(entry.name, newBase, companions.map(f => f.name))
  if (typeof plan === 'string')
    throw new Error(plan)
  const files = [entry.file, ...companions]

  // The folders, writable: the browser asks now, while the click still counts.
  const spots: { dir: FileSystemDirectoryHandle, path: string }[] = []
  for (const f of files) {
    const spot = await library.handleOf(f, true)
    if (!spot)
      throw new Error(`playhound may not change files in the folder of “${f.name}”`)
    spots.push(spot)
  }
  for (const [i, { from, to }] of plan.steps.entries()) {
    // A change of case only is the same file on Windows and macOS.
    if (from.toLowerCase() !== to.toLowerCase() && await exists(spots[i].dir, to))
      throw new Error(`“${to}” is already in that folder`)
  }

  const playing = sameEntry(playback.currentEntry, entry)
  if (playing && !await mayLeave('Rename the video'))
    return null
  const was = playing ? playback.releaseCurrent() : null

  const changes = new Map<File, File>()
  let error: unknown = null
  try {
    for (const [i, { from, to }] of plan.steps.entries()) {
      const fileHandle = await spots[i].dir.getFileHandle(from)
      if (typeof (fileHandle as any).move !== 'function' && files[i].size > COPY_LIMIT)
        throw new Error('This browser can\'t rename a file this big in place')
      const moved = await renameEntry({ name: from, relPath: spots[i].path, dirRelPath: '', dirHandle: spots[i].dir, fileHandle, file: files[i] }, to)
      rememberPath(moved.file, renamedPath(spots[i].path, to))
      changes.set(files[i], moved.file)
    }
  }
  catch (err) {
    error = err
  }
  if (changes.has(entry.file)) {
    await carryVideoData(entry.name, plan.steps[0].to)
    // Its length, size and pictures in the folder's _metadata follow it.
    moveMetadata(entry.file, changes.get(entry.file)!)
  }
  // The entry stays the same object: the dialog, the queue and the player keep it.
  await library.filesChanged(changes, entry)
  if (was)
    await playback.reopen(was)
  if (error) {
    const msg = (error as Error)?.message ?? String(error)
    throw new Error(changes.size ? `Renamed ${changes.size} of ${files.length} files, then: ${msg}` : msg)
  }
  return plan.steps[0].to
}

export interface DeletePlan {
  /** Every file, the videos first. */
  files: File[]
  /** Into the Recycle Bin (the desktop app), or for good. */
  toBin: boolean
}

/** The files deleting these videos would delete, with their scripts and subtitles or without. */
export function deletePlan(entries: readonly VideoEntry[], withCompanions: boolean): DeletePlan {
  const library = useLibraryStore()
  const targets = entries.filter(e => library.canChangeFiles(e))
  const counts = library.baseCounts()
  const files = [...new Set([
    ...targets.map(e => e.file),
    ...(withCompanions ? targets.flatMap(e => library.companionsOf(e, counts)) : []),
  ])]
  return { files, toBin: deletesToBin(files.map(f => ({ path: library.diskPathOfFile(f) }))) }
}

/** Whether any of these videos has a script or subtitle of its own (the dialog's "also delete" box). */
export function hasCompanions(entries: readonly VideoEntry[]): boolean {
  const library = useLibraryStore()
  const counts = library.baseCounts()
  return entries.some(e => library.companionsOf(e, counts).length > 0)
}

/**
 * Library files ready to delete (lib/fsDelete). Off the bin, removing from a
 * folder needs it writable: the browser asks here, while the click still counts.
 */
async function deleteItemsFor(files: readonly File[], toBin: boolean): Promise<DeleteItem[]> {
  const library = useLibraryStore()
  const spots = new Map<File, { dir: FileSystemDirectoryHandle } | null>()
  if (!toBin) {
    for (const f of files)
      spots.set(f, await library.handleOf(f, true))
  }
  return files.map(f => ({
    name: f.name,
    path: library.diskPathOfFile(f),
    remove: async () => {
      const spot = spots.get(f)
      if (!spot)
        throw new Error('No permission to change that folder')
      await spot.dir.removeEntry(f.name)
    },
  }))
}

export interface DeleteOutcome {
  /** Files deleted. */
  ok: number
  failed: { name: string, error: string }[]
  toBin: boolean
  /** Null when the user kept their unsaved script edits, and nothing was done. */
  cancelled?: boolean
}

/**
 * Delete videos, and their own scripts and subtitles with `withCompanions`:
 * into the Recycle Bin in the desktop app, for good elsewhere. They leave
 * the library and the queue; one that plays is stopped first.
 */
export async function deleteVideos(entries: readonly VideoEntry[], withCompanions: boolean): Promise<DeleteOutcome> {
  const library = useLibraryStore()
  const playback = usePlaybackStore()
  const { files, toBin } = deletePlan(entries, withCompanions)
  if (!files.length)
    return { ok: 0, failed: [], toBin }

  const items = await deleteItemsFor(files, toBin)

  const current = entries.find(e => sameEntry(playback.currentEntry, e))
  if (current && !await mayLeave('Delete the video'))
    return { ok: 0, failed: [], toBin, cancelled: true }
  const was: ReleasedVideo | null = current ? playback.releaseCurrent() : null

  const { failed } = await deleteFiles(items)
  const kept = new Set(failed.map(x => files[x.index]))
  const gone = files.filter(f => !kept.has(f))
  const goneVideos = entries.filter(e => gone.includes(e.file)).map(e => e.name)
  for (const e of entries) {
    if (gone.includes(e.file))
      forgetMetadata(e.file)
  }

  await library.filesChanged(new Map(gone.map(f => [f, null])))
  playback.forget(goneVideos)
  // Stopped for nothing: its file is still there.
  if (was && !goneVideos.includes(was.entry.name))
    await playback.reopen(was)
  return { ok: gone.length, failed: failed.map(({ name, error }) => ({ name, error })), toBin }
}

// ── Deleting some of a video's scripts ────────────────────────────────────
export interface PlannedTake extends ScriptTake {
  /** Its files that are this video's own: what deleting the take deletes. */
  own: File[]
  /** Its files that are named after another video too, which stay. */
  shared: File[]
}

/**
 * A video's scripts as takes (lib/scriptTakes), each with the files deleting
 * it would delete. Only the video's own go (companionsOf): "Clip
 * 2.funscript" pairs with Clip as a take, but it is Clip 2's script. Empty
 * for a video whose files can't be changed from here (a browser without the
 * folder API, a dropped file, a plugin's video).
 */
export function scriptTakesOf(entry: VideoEntry | null | undefined): PlannedTake[] {
  const library = useLibraryStore()
  if (!entry || !library.canChangeFiles(entry))
    return []
  const own = new Set(library.companionsOf(entry))
  return scriptTakes(entry.name, entry.scriptMatches).map(t => ({
    ...t,
    own: t.files.filter(f => own.has(f)),
    shared: t.files.filter(f => !own.has(f)),
  }))
}

/** Whether any of a video's scripts can be deleted from here (its menu's Delete scripts…). */
export function canDeleteScripts(entry: VideoEntry | null | undefined): boolean {
  return scriptTakesOf(entry).some(t => t.own.length > 0)
}

/** The take that plays as the video's script once `files` are deleted, as the library pairs what is left; null for none. */
export function mainTakeAfter(entry: VideoEntry, files: readonly File[]): ScriptTake | null {
  const library = useLibraryStore()
  const gone = new Set(files)
  const left = entry.scriptMatches.map(m => m.file).filter(f => !gone.has(f))
  const base = pairingBase(entry.name)
  const others = new Set([...library.baseCounts().keys()].filter(b => b !== base))
  return scriptTakes(entry.name, matchScripts(entry.name, scriptMapOf(left), others)).find(t => t.main) ?? null
}

/**
 * Delete some of a video's scripts (whole takes, from DeleteScriptsModal):
 * into the Recycle Bin in the desktop app, for good elsewhere. Only its own
 * files go (scriptTakesOf). The video stays, the same library entry with
 * fewer scripts; if it plays, it plays on without them, an axis that lost
 * its take on the one left (playbackStore.scriptFilesDeleted). Unsaved edits
 * to a deleted script go with it: the dialog says so.
 */
export async function deleteScripts(entry: VideoEntry, files: readonly File[]): Promise<DeleteOutcome> {
  const library = useLibraryStore()
  const playback = usePlaybackStore()
  const own = new Set(library.canChangeFiles(entry) ? library.companionsOf(entry) : [])
  const targets = [...new Set(files)].filter(f => own.has(f))
  const toBin = deletesToBin(targets.map(f => ({ path: library.diskPathOfFile(f) })))
  if (!targets.length)
    return { ok: 0, failed: [], toBin }

  const items = await deleteItemsFor(targets, toBin)
  const { failed } = await deleteFiles(items)
  const kept = new Set(failed.map(x => targets[x.index]))
  const gone = targets.filter(f => !kept.has(f))

  const playing = sameEntry(playback.currentEntry, entry)
  await library.filesChanged(new Map(gone.map(f => [f, null])), entry)
  if (playing && gone.length)
    playback.scriptFilesDeleted(new Set(gone))
  return { ok: gone.length, failed: failed.map(({ name, error }) => ({ name, error })), toBin }
}
