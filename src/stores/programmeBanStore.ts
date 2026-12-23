import type { BannedRange, ProgrammeBans } from '~/lib/programmeBans'
import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { KEYS } from '~/lib/persist'
import {
  banRange as addRange,
  banVideo as addVideo,
  unbanRange as dropRange,
  unbanVideo as dropVideo,
  EMPTY_BANS,
  isBannedVideo,
  normaliseBans,
  renameBanned,
  restoreRanges,
} from '~/lib/programmeBans'

/**
 * What one ban changed, so it can be taken back exactly: the video or the
 * stretch it added, and the stretches that went into it (a video covers its
 * own; a stretch swallows the ones it overlaps).
 */
export interface BanUndo {
  video?: string
  rangeId?: string
  ranges: BannedRange[]
}

/**
 * The never-use list (lib/programmeBans): videos and stretches of videos no
 * programme plays. One list for all programmes, kept with the rest of the
 * data (in the backup, by file name like stars and stats).
 *
 * Apart from the programme store, which applies it, so a video can be put on
 * it from anywhere.
 */
export const useProgrammeBanStore = defineStore('programmeBans', () => {
  const saved = useLocalStorage<ProgrammeBans>(KEYS.programmeBans.key, { ...EMPTY_BANS })
  saved.value = normaliseBans(saved.value)

  const bans = computed(() => saved.value)
  const count = computed(() => ({ videos: saved.value.videos.length, ranges: saved.value.ranges.length }))
  const empty = computed(() => !saved.value.videos.length && !saved.value.ranges.length)
  /** Banned videos by name, for a quick look-up. */
  const videoNames = computed<ReadonlySet<string>>(() => new Set(saved.value.videos.map(v => v.video)))

  /** The list's section in the Programme panel is open (asked for from the palette). */
  const listOpen = ref(false)

  const isBanned = (video: string) => videoNames.value.has(video)

  /** Never use this video. Null when it was on the list already. */
  function banVideo(video: string): BanUndo | null {
    if (!video || isBannedVideo(saved.value, video))
      return null
    const ranges = saved.value.ranges.filter(r => r.video === video)
    saved.value = addVideo(saved.value, video, Date.now())
    return { video, ranges }
  }

  /** Never use this stretch (video seconds). Null when nothing changed: banned already, or the video is. */
  function banRange(video: string, start: number, end: number, label: string): BanUndo | null {
    const res = addRange(saved.value, video, start, end, label, Date.now())
    if (!res.id)
      return null
    saved.value = res.bans
    return { rangeId: res.id, ranges: res.absorbed }
  }

  /** Take one ban back: what it added goes, what went into it returns. */
  function undo(u: BanUndo) {
    let b = saved.value
    if (u.video)
      b = dropVideo(b, u.video)
    if (u.rangeId)
      b = dropRange(b, u.rangeId)
    saved.value = restoreRanges(b, u.ranges)
  }

  function unbanVideo(video: string) {
    saved.value = dropVideo(saved.value, video)
  }

  function unbanRange(id: string) {
    saved.value = dropRange(saved.value, id)
  }

  /** Empty the list. Returns what was on it, for `restore`. */
  function clear(): ProgrammeBans {
    const was = saved.value
    saved.value = { version: 1, videos: [], ranges: [] }
    return was
  }

  /** Put a whole list back (the undo of `clear`). */
  function restore(b: ProgrammeBans) {
    saved.value = normaliseBans(b)
  }

  /** A video renamed on disk (stores/videoRename). */
  function renameVideo(oldName: string, newName: string) {
    saved.value = renameBanned(saved.value, oldName, newName)
  }

  return { bans, count, empty, videoNames, listOpen, isBanned, banVideo, banRange, undo, unbanVideo, unbanRange, clear, restore, renameVideo }
})
