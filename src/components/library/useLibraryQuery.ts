import type { Reactive } from 'vue'
import type { MenuItem } from '~/components/ui/menu'
import type { FilterKey, SortKey, SortState } from '~/lib/libraryQuery'
import type { IntensityBand } from '~/lib/scriptIntensity'
import type { VideoEntry } from '~/stores/libraryStore'
import { refDebounced, useLocalStorage } from '@vueuse/core'
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { bandCounts, creatorCounts, creatorKey, filterCounts, HISTORY_SORTS, nextSort, playMarks, queryLibrary, SCRIPT_SORTS, SORT_LABELS, TASTE_SORTS, toggleBand as toggleBandIn, toggleCreator as toggleCreatorIn, toggleFilter as toggleFilterIn, toggleTag as toggleTagIn, usesSummaries } from '~/lib/libraryQuery'
import { KEYS } from '~/lib/persist'
import { autoTagDef, summaryFor } from '~/lib/tags'
import { TASTE_MIN, tasteFeatures, tasteProfile, tasteScore } from '~/lib/yourType'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { useQueueStore } from '~/stores/queueStore'
import { useStatsStore } from '~/stores/statsStore'
import { useScriptSummaries } from './useScriptSummaries'

/**
 * What a video played from the library does to the queue: line up the rest
 * of the list after it ('rest'), or play on its own ('one'), slotted in after
 * the current video with whatever was queued by hand kept. Play all, Shuffle
 * and a selection always line up their list.
 */
export type LibraryPlay = 'rest' | 'one'

export function useLibraryPlay() {
  return useLocalStorage<LibraryPlay>(KEYS.libraryPlay.key, 'rest')
}

export const FILTER_CHIPS: { key: FilterKey, label: string, icon: string }[] = [
  { key: 'scripted', label: 'Scripted', icon: 'i-carbon-chart-line-smooth' },
  { key: 'multi', label: 'Multi-axis', icon: 'i-carbon-chart-multi-line' },
  { key: 'starred', label: 'Starred', icon: 'i-carbon-star' },
  { key: 'unscripted', label: 'No script', icon: 'i-carbon-subtract-alt' },
  // Shown only once the library has an audio file (FilterChips).
  { key: 'audio', label: 'Audio', icon: 'i-carbon-music' },
]

const newSeed = () => Math.floor(Math.random() * 0x100000000)
/**
 * The Random order's seed: one for the session, so the order holds while you
 * search, filter and come back, in the view and the drawer alike. Picking
 * Random again deals a new one.
 */
const randomSeed = ref(newSeed())

/**
 * Search, chips and sort over the library, plus playing the result.
 *
 * Each caller gets its own search text and chips (the drawer panel is a
 * different place to look than the full view), but the sort is one saved
 * preference shared by both.
 */
export function useLibraryQuery(videos: () => VideoEntry[], label = 'Library') {
  const playback = usePlaybackStore()
  const library = useLibraryStore()
  const queue = useQueueStore()
  const scripts = useScriptSummaries()
  const stats = useStatsStore()

  const sort = useLocalStorage<SortState>(KEYS.librarySort.key, { key: 'name', asc: true }, { mergeDefaults: true })
  const search = ref('')
  const query = refDebounced(search, 120)
  const filters = shallowRef(new Set<FilterKey>())
  /**
   * One library folder (or one app plugins add videos from, by its name), or
   * null for all; one that leaves the library drops back to all.
   */
  const folder = ref<string | null>(null)
  watch(() => [...library.folders, ...library.sources], (list) => {
    if (folder.value && !list.includes(folder.value))
      folder.value = null
  })
  const bands = shallowRef(new Set<IntensityBand>())
  /** Tag chips; a video needs all of them. */
  const tags = shallowRef(new Set<string>())
  /** Creator chips (creatorKey); a video by any of them. */
  const creators = shallowRef(new Set<string>())

  function setSort(key: SortKey, asc?: boolean) {
    sort.value = nextSort(sort.value, key, asc)
  }
  function toggleFilter(f: FilterKey) {
    filters.value = toggleFilterIn(filters.value, f)
    // No tags of your own rules out your tag chips; automatic ones still go with it.
    if (f === 'untagged' && filters.value.has('untagged'))
      tags.value = new Set([...tags.value].filter(t => !!autoTagDef(t)))
  }
  function toggleBand(b: IntensityBand) {
    bands.value = toggleBandIn(bands.value, b)
  }
  function toggleTag(tag: string) {
    tags.value = toggleTagIn(tags.value, tag)
    if (tags.value.has(tag) && !autoTagDef(tag) && filters.value.has('untagged'))
      filters.value = toggleFilterIn(filters.value, 'untagged')
  }
  function toggleCreator(key: string) {
    creators.value = toggleCreatorIn(creators.value, creatorKey(key))
  }
  function clearFilters() {
    filters.value = new Set()
    bands.value = new Set()
    tags.value = new Set()
    creators.value = new Set()
    search.value = ''
    folder.value = null
  }
  /** Just this tag: what "Filter library by tag" from elsewhere means. */
  function showTag(tag: string) {
    clearFilters()
    tags.value = new Set([tag])
  }
  /** Just this creator's videos ("More by…" on a video's menu). */
  function showCreator(name: string) {
    clearFilters()
    creators.value = new Set([creatorKey(name)])
  }

  const filtering = computed(() => !!query.value.trim() || filters.value.size > 0 || bands.value.size > 0 || tags.value.size > 0 || creators.value.size > 0 || !!folder.value)
  /** Sorting or filtering on script shape, where lazy analysis would shuffle rows under the pointer. */
  const scriptAware = computed(() => usesSummaries({ bands: bands.value, sort: sort.value, tags: tags.value, query: query.value }))

  /**
   * "Your type" (lib/yourType): what your finishes, stars and replays have
   * in common, over the whole library, worked out only while sorted by it.
   */
  const taste = computed(() => {
    if (!TASTE_SORTS.includes(sort.value.key))
      return null
    void scripts.settledCount.value
    const rows = library.videos.map((v) => {
      const s = stats.stats[v.name]
      return {
        name: v.name,
        features: tasteFeatures(v, summaryFor(v, scripts.peek)),
        signal: { finishes: s?.finishEvents.length ?? 0, plays: s?.totalPlays ?? 0, starred: !!v.starred },
      }
    })
    const profile = tasteProfile(rows)
    return profile ? new Map(rows.map(r => [r.name, tasteScore(profile, r.features)])) : null
  })
  const tasteReady = computed(() => !!taste.value)

  /** Played and finished marks by name, built only when something reads them. */
  const marks = computed(() => playMarks(stats.stats))
  const playsOf = (name: string) => marks.value.get(name)

  const results = computed(() => {
    const q = { query: query.value, filters: filters.value, bands: bands.value, tags: tags.value, creators: creators.value, sort: sort.value, folder: folder.value }
    // Only a script-aware query re-runs as analyses land, and then calmly.
    if (usesSummaries(q))
      void scripts.settledCount.value
    const scores = taste.value
    // The stats and the seed only when the order goes by them, so a play counted doesn't re-sort a list by name.
    const extras = HISTORY_SORTS.includes(q.sort.key)
      ? { playsOf }
      : q.sort.key === 'random' ? { seed: randomSeed.value } : undefined
    return queryLibrary(videos(), q, scripts.peek, scores ? v => scores.get(v.name) : undefined, extras)
  })

  const counts = computed(() => filterCounts(videos()))
  /** How many there are before any search or chip: the "of M" beside Clear. */
  const total = computed(() => videos().length)
  /** Anything but the order a library starts in (name, A to Z). */
  const sorted = computed(() => sort.value.key !== 'name' || !sort.value.asc)
  /** Who made the scripts, with how many each: the creator filter's list. */
  const creatorTally = computed(() => creatorCounts(videos()))
  const bandTally = computed(() => {
    void scripts.settledCount.value
    return bandCounts(videos(), scripts.peek)
  })

  // ─── Playing ──────────────────────────────────────────────────────────────
  const libraryPlay = useLibraryPlay()
  function playEntry(entry: VideoEntry) {
    if (libraryPlay.value === 'one')
      void playback.play(entry)
    else
      void playback.play(entry, results.value, label)
  }

  function playAll() {
    const list = results.value
    if (!list.length)
      return
    // "Play" means in order, the way every music player treats it.
    if (queue.shuffle)
      queue.setShuffle(false)
    void playback.play(list[0], list, label)
  }

  function shuffleAll() {
    const list = results.value
    if (!list.length)
      return
    if (!queue.shuffle)
      queue.setShuffle(true)
    void playback.play(list[Math.floor(Math.random() * list.length)], list, label)
  }

  // ─── Menus ────────────────────────────────────────────────────────────────
  const sortMenu = computed<MenuItem[]>(() => {
    const plain = (Object.keys(SORT_LABELS) as SortKey[]).filter(k => !SCRIPT_SORTS.includes(k) && !TASTE_SORTS.includes(k) && !HISTORY_SORTS.includes(k) && k !== 'random' && k !== 'axes')
    const item = (k: SortKey): MenuItem => ({ label: SORT_LABELS[k], checked: sort.value.key === k, run: () => setSort(k, k === sort.value.key ? sort.value.asc : nextSort(sort.value, k).asc) })
    return [
      { heading: true, label: 'Sort by' },
      ...plain.map(item),
      {
        label: SORT_LABELS.random,
        checked: sort.value.key === 'random',
        hint: sort.value.key === 'random' ? 'Pick again to reshuffle' : undefined,
        run: () => {
          if (sort.value.key === 'random')
            randomSeed.value = newSeed()
          else
            setSort('random')
        },
      },
      { heading: true, label: 'Played' },
      ...HISTORY_SORTS.map(item),
      { heading: true, label: 'Script' },
      ...SCRIPT_SORTS.map(item),
      { ...item('axes'), hint: 'Videos with the same extra axes side by side, the most axes first' },
      { heading: true, label: 'For you' },
      ...TASTE_SORTS.map(k => ({
        ...item(k),
        hint: sort.value.key === k && !tasteReady.value ? `Finish to or star ${TASTE_MIN} videos first` : 'Most like what you finish to',
      })),
      { separator: true },
      { label: 'Ascending', icon: 'i-carbon-sort-ascending', checked: sort.value.asc, run: () => setSort(sort.value.key, true) },
      { label: 'Descending', icon: 'i-carbon-sort-descending', checked: !sort.value.asc, run: () => setSort(sort.value.key, false) },
    ]
  })

  const sortLabel = computed(() => SORT_LABELS[sort.value.key].replace(/ modified| \(.*\)/, ''))

  return {
    search,
    query,
    filters,
    bands,
    tags,
    creators,
    folder,
    sort,
    setSort,
    toggleFilter,
    toggleBand,
    toggleTag,
    toggleCreator,
    showTag,
    showCreator,
    clearFilters,
    filtering,
    scriptAware,
    results,
    playsOf,
    total,
    sorted,
    counts,
    creatorTally,
    bandTally,
    playEntry,
    playAll,
    shuffleAll,
    sortMenu,
    sortLabel,
    scripts,
    tasteReady,
  }
}

export type LibraryQueryState = Reactive<ReturnType<typeof useLibraryQuery>>

/** The same, unwrapped, so templates and child components can read it plainly. */
export function useLibraryQueryState(videos: () => VideoEntry[], label?: string): LibraryQueryState {
  return reactive(useLibraryQuery(videos, label))
}
