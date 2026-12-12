import type { Ref } from 'vue'
import type { Nudge, NudgeInput, NudgeMemory, NudgeVideo } from '~/lib/thanksNudges'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { effectiveMeta } from '~/lib/entryInfo'
import { creatorCounts, creatorKey, creatorOf } from '~/lib/libraryQuery'
import { KEYS } from '~/lib/persist'
import { afterVideoNudge, emptyMemory, nextNudge, normaliseMemory, offeredAfter, putAway } from '~/lib/thanksNudges'
import { threadOfUrl } from '~/lib/threadThanks'
import { useLibraryStore } from '~/stores/libraryStore'
import { useStatsStore } from '~/stores/statsStore'

let memoryRef: Ref<NudgeMemory> | null = null
let onRef: Ref<boolean> | null = null

/** Settings → Network: whether Say thanks suggestions show at all. */
export function useThanksNudgesOn(): Ref<boolean> {
  return (onRef ??= useLocalStorage(KEYS.thanksNudgesOn.key, true))
}

function useMemory(): Ref<NudgeMemory> {
  return (memoryRef ??= useLocalStorage<NudgeMemory>(KEYS.thanksNudges.key, emptyMemory(), {
    serializer: {
      read: (raw) => {
        try {
          return normaliseMemory(JSON.parse(raw))
        }
        catch {
          return emptyMemory()
        }
      },
      write: v => JSON.stringify(v),
    },
  }))
}

/**
 * Say thanks suggestions (lib/thanksNudges) over the stats and the library as
 * they are now, and what was put away before. Nothing is suggested with the
 * setting off.
 */
export function useThanksNudges() {
  const library = useLibraryStore()
  const stats = useStatsStore()
  const on = useThanksNudgesOn()
  const memory = useMemory()

  const byName = computed(() => new Map(library.videos.map(v => [v.name, v])))
  const counts = computed(() => new Map(creatorCounts(library.videos).map(c => [c.key, c.count])))

  function lookup(name: string): NudgeVideo | null {
    const v = byName.value.get(name)
    if (!v)
      return null
    return { name, title: v.basename.replace(/\.[^.]+$/, ''), thread: threadOfUrl(effectiveMeta(v).url), creator: creatorOf(v) }
  }

  const input = (): NudgeInput => ({
    now: Date.now(),
    videos: stats.allStats(),
    history: stats.history,
    lookup,
    creatorVideos: name => counts.value.get(creatorKey(name)) ?? 0,
    memory: memory.value,
  })

  /** The one Stats shows, or null. Worked out when the stats or the library change, not on a clock. */
  const next = computed<Nudge | null>(() => (on.value ? nextNudge(input()) : null))

  /** Put away (or acted on): it never shows again, and the next one waits a few days. */
  function done(id: string) {
    memory.value = putAway(memory.value, id, Date.now())
  }

  /** What the player offers after `videoName` ended with nothing next, or null; offering it is remembered. */
  function afterVideo(videoName: string): Nudge | null {
    if (!on.value)
      return null
    const n = afterVideoNudge({ ...input(), videoName, sessionEdges: stats.edgesThisSession() })
    if (n)
      memory.value = offeredAfter(memory.value, n.id, Date.now())
    return n
  }

  return { on, next, done, afterVideo }
}
