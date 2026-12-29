import type { ComputedRef } from 'vue'
import type { Facet, FilterField, PickField, Status, VideoChoice } from '~/lib/topicFilters'
import type { TopicRecord } from '~/lib/topicIndex'
import { useLocalStorage } from '@vueuse/core'
import { computed, shallowRef } from 'vue'
import { downloadedMarks } from '~/composables/useDownloaded'
import { isSaved } from '~/composables/useSavedPosts'
import { withDownloaded } from '~/lib/downloaded'
import { topicDb } from '~/lib/idb'
import { KEYS } from '~/lib/persist'
import { activeFields, checkableTopics, clearField, emptyReason, facetCounts, filterTopics, noFilters, parseFilters, PICK_FIELDS, setVideoChoice, toggleValue, uncheckedCount } from '~/lib/topicFilters'
import { markSeen, noteLiked, topicRecord } from '~/lib/topicIndex'

/**
 * Local filters over the topics a list already shows, using what the topic index knows about them
 * (seen, axes, format, duration). The selection is kept (UI state); no request is made here.
 * The selection, the index and the opened topics are module state: every user of this composable
 * shares them, which is what keeps the panel and the list in step.
 */
const stored = useLocalStorage<unknown>(KEYS.esFilters.key, noFilters())
const filters = computed(() => parseFilters(stored.value))
const index = shallowRef(new Map<number, TopicRecord>())
/** When on, a topic leaves New, Unseen and Updated once opened. When off (default), it stays there until the next session. */
const openedLeave = useLocalStorage<boolean>(KEYS.esOpenedLeave.key, false)
/** Topics opened this session, as the index held them before: while the option is off they are presented that way. Not stored; it only grows within a session, one small entry per opened topic. */
const opened = shallowRef(new Map<number, Pick<TopicRecord, 'seenAt' | 'lastSeen'>>())
function present(r: TopicRecord): TopicRecord {
  const o = openedLeave.value ? undefined : opened.value.get(r.id)
  return o ? { ...r, seenAt: o.seenAt, lastSeen: o.lastSeen } : r
}
/** Wishlist is picked, so wishlisted topics stay in the list even when hidden. */
export const wishlistOn = computed(() => filters.value.status.includes('wishlist'))

/**
 * Read the index again, all of it or only the topics in `ids` (after a change to just those).
 * A failing store leaves things as they were.
 */
export async function loadFilterIndex(ids?: readonly number[]) {
  try {
    if (!ids) {
      index.value = new Map((await topicDb.all()).map(r => [r.id, r]))
      return
    }
    const next = new Map(index.value)
    ;(await topicDb.getMany(ids)).forEach((r) => {
      if (r)
        next.set(r.id, r)
    })
    index.value = next
  }
  catch {}
}

/** How many topics the index holds. */
export const indexCount = computed(() => index.value.size)

/** Every topic the index holds, as the lists present them: the All topics list. */
export function indexRecords(): TopicRecord[] {
  return Array.from(index.value.values(), present)
}

/** What the index holds on a topic, for what the lists mark on it (updated, last activity). */
export function indexRecord(id: number) {
  const r = index.value.get(id)
  return r && present(r)
}

/** The user opened a topic: the index records it as seen, the lists keep presenting it as before unless the option is on. */
export async function markOpened(topic: { id: number }) {
  if (!opened.value.has(topic.id)) {
    const r = index.value.get(topic.id)
    opened.value = new Map(opened.value).set(topic.id, { seenAt: r?.seenAt ?? null, lastSeen: r?.lastSeen })
  }
  await markSeen(topic)
  await loadFilterIndex([topic.id])
}

/** The user liked a topic or took the like back: the Liked filter goes by it at once. */
export async function markLiked(id: number, liked: boolean) {
  await noteLiked(id, liked)
  await loadFilterIndex([id])
}

/**
 * `items` is what the view would show before local filtering. `since` is when the user last
 * visited (ms; null on a first visit, when nothing is new): what the New toggle measures from.
 * `wished` says which topics are on the wishlist (default: the starred ones). `keepHidden` is for
 * lists made of what the user kept (Saved, Downloaded): their topics stay in the list when filtered
 * even if hidden. `since` does not change while the view is open, so it is a plain value.
 * `inLibrary` says which topics have a video in the open library, for the Library filter (the
 * view passes useLibraryTopics; without it nothing counts as in the library).
 */
export function useTopicFilters<T extends { id: number }>(items: () => readonly T[], since: number | null = null, wished: (id: number) => boolean = isSaved, keepHidden: () => boolean = () => false, inLibrary: (id: number) => boolean = () => false) {
  /** Records with the library mark laid on. */
  const withLibrary = <R extends TopicRecord>(list: R[]): R[] => list.map(r => ({ ...r, inLibrary: inLibrary(r.id) }))
  /** The index record of each item, or one made from the item when it is not indexed yet. */
  const records = computed(() => withLibrary(withDownloaded(items().flatMap((t) => {
    const r = index.value.get(t.id) ?? topicRecord(t)
    return r ? [{ ...present(r), wishlisted: wished(t.id), ...(keepHidden() && { hidden: false }) }] : []
  }), downloadedMarks.value)))
  const active = computed(() => activeFields(filters.value))
  /** How many topics the list holds before filtering. */
  const total = computed(() => items().length)
  const shown = computed(() => {
    if (!active.value.length)
      return items()
    const keep = new Set(filterTopics(records.value, filters.value, since).map(r => r.id))
    return items().filter(t => keep.has(t.id))
  })
  const reason = computed(() => emptyReason(records.value, filters.value, since))
  const unchecked = computed(() => uncheckedCount(records.value, filters.value, since))
  /** What the streamable check would read now (see useStreamCheck.ts). */
  const toCheck = computed(() => checkableTopics(records.value, filters.value, since))
  const set = (f: ReturnType<typeof noFilters>) => { stored.value = f }
  /** One count per field, worked out only when something reads it (a closed panel reads none). */
  const facets = Object.fromEntries(PICK_FIELDS.map(k => [k, computed(() => facetCounts(records.value, filters.value, k, since))])) as Record<PickField, ComputedRef<Facet[]>>

  /**
   * A field's counts over every topic the index holds (the All topics list), not only the list
   * on screen, under the other filters; a value on screen but not indexed yet is kept. For the
   * author picker, which offers everyone the app has seen. Worked out on each call.
   */
  function facetsEverywhere(field: PickField): Facet[] {
    const all = withLibrary(withDownloaded(Array.from(index.value.values(), r => ({ ...present(r), wishlisted: wished(r.id) })), downloadedMarks.value))
    const out = new Map(facetCounts(all, filters.value, field, since).map(x => [x.value, x]))
    for (const x of facets[field].value) {
      if ((out.get(x.value)?.count ?? -1) < x.count)
        out.set(x.value, x)
    }
    return [...out.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  }

  return {
    filters,
    openedLeave,
    setOpenedLeave: (on: boolean) => { openedLeave.value = on },
    active,
    total,
    shown,
    reason,
    unchecked,
    toCheck,
    facets: (field: PickField) => facets[field].value,
    facetsEverywhere,
    toggle: (field: PickField, value: string) => set(toggleValue(filters.value, field, value)),
    setStatus: (s: Status[]) => set({ ...filters.value, status: s }),
    setDuration: (min: number | null, max: number | null) => set({ ...filters.value, minDuration: min, maxDuration: max }),
    setUnknown: (k: 'axes' | 'formats' | 'duration', on: boolean) => set({ ...filters.value, includeUnknown: { ...filters.value.includeUnknown, [k]: on } }),
    setNew: (on: boolean) => set({ ...filters.value, onlyNew: on }),
    setStreamableOnly: (on: boolean) => set(setVideoChoice(filters.value, on ? 'streamable' : filters.value.scriptOnly ? 'scripts' : filters.value.multiOnly ? 'multi' : 'any')),
    /** Only script posts with no streamable video; switches "streamable only" off. */
    setScriptOnly: (on: boolean) => set(setVideoChoice(filters.value, on ? 'scripts' : filters.value.streamableOnly ? 'streamable' : filters.value.multiOnly ? 'multi' : 'any')),
    /** Any post, only those with a streamable video, or only scripts: the Video filter in one go. */
    setVideo: (choice: VideoChoice) => set(setVideoChoice(filters.value, choice)),
    setIncludeUnchecked: (on: boolean) => set({ ...filters.value, includeUnchecked: on }),
    clearField: (k: FilterField) => set(clearField(filters.value, k)),
    clear: () => set(noFilters()),
    /** Take a whole selection (a saved view); parts it cannot read are dropped. */
    replace: (f: unknown) => set(parseFilters(f)),
  }
}
