<script setup lang="ts">
import type { MenuItem } from '~/components/ui/menu'
import type { VideoEntry } from '~/stores/libraryStore'
import { useLocalStorage, watchDebounced } from '@vueuse/core'
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { bulkInfoFor } from '~/components/library/bulkInfo'
import CardScrub from '~/components/library/CardScrub.vue'
import { CARD_SHOW_ROWS, cardHasDetails, cardInfoHeight, listRowHeight, NARROW_CARD, useCardShow } from '~/components/library/cardShow'
import CardTags from '~/components/library/CardTags.vue'
import CodecNote from '~/components/library/CodecNote.vue'
import DeleteEntriesModal from '~/components/library/DeleteEntriesModal.vue'
import EntryInfoModal from '~/components/library/EntryInfoModal.vue'
import Equaliser from '~/components/library/Equaliser.vue'
import FilterChips from '~/components/library/FilterChips.vue'
import IntensityMeter from '~/components/library/IntensityMeter.vue'
import NewPlaylistModal from '~/components/library/NewPlaylistModal.vue'
import RenameEntryModal from '~/components/library/RenameEntryModal.vue'
import SortChip from '~/components/library/SortChip.vue'
import TagPill from '~/components/library/TagPill.vue'
import TagsModal from '~/components/library/TagsModal.vue'
import { vThumbFade } from '~/components/library/thumbFade'
import { useEntryActions } from '~/components/library/useEntryActions'
import { useLibraryQueryState } from '~/components/library/useLibraryQuery'
import { creatorFilterRequest, revealRequest, tagFilterRequest, useLibraryTags } from '~/components/library/useLibraryTags'
import { useWindowedRows } from '~/components/library/useWindowedRows'
import UiBadge from '~/components/ui/UiBadge.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiContextMenu from '~/components/ui/UiContextMenu.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiKbd from '~/components/ui/UiKbd.vue'
import UiMenu from '~/components/ui/UiMenu.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { motionReduced } from '~/composables/useMotionLevel'
import { toast } from '~/composables/useToast'
import { effectiveMeta, formatDate, formatSize, plural, scriptBadge } from '~/lib/entryInfo'
import { KEYS } from '~/lib/persist'
import { cancelGenerateAll, generateAllThumbs, hydrateLibrary, thumbBusy, thumbFailed, thumbJob, thumbsFor } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { useConvertStore } from '~/stores/convertStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { useMusicScriptStore } from '~/stores/musicScriptStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useQueueStore } from '~/stores/queueStore'
import { useUiStore } from '~/stores/uiStore'
import { useVrNamesStore } from '~/stores/vrNames'

defineOptions({ name: 'LibraryView' })

const library = useLibraryStore()
const playback = usePlaybackStore()
const queue = useQueueStore()
const player = usePlayerStore()
const ui = useUiStore()

const scroller = ref<HTMLElement | null>(null)

// ─── Preferences ──────────────────────────────────────────────────────────────
const viewMode = useLocalStorage<'grid' | 'list'>(KEYS.libraryView.key, 'grid')
/** Minimum card width in px; the grid fits as many columns as that allows. */
const cardSize = useLocalStorage(KEYS.libraryCard.key, 220)
/**
 * The phone layout (Android app): the header and toolbar fold up, and the
 * grid keeps two cards a row upright, more held sideways. The size slider's
 * sizes are a desktop's, so it isn't offered there.
 */
const compact = useCompactLayout()
const PHONE_CARD = 140
const cardMin = computed(() => compact.value ? PHONE_CARD : cardSize.value)
/** What a card shows (the menu beside the size slider); the row heights below follow it. */
const show = useCardShow()

// ─── Search, filters, sort (the same machinery as the drawer panel) ───────────
const lq = useLibraryQueryState(() => library.videos)

/** False while the shell's KeepAlive has the view cached and out of the page. */
const active = ref(true)
/**
 * What the view shows of the query. A cached view is still rendered behind
 * the others, and its list was filtered and sorted again on every change (each
 * script analysed, while sorted by intensity) with nobody looking: hidden, it
 * keeps the list it had, and catches up on return.
 */
let heldResults: VideoEntry[] = []
const results = computed(() => active.value ? (heldResults = lq.results) : heldResults)

/** The folder switcher: '' is every folder. */
const folderPick = computed({
  get: () => lq.folder ?? '',
  set: (v: string) => (lq.folder = v || null),
})
const folderOptions = computed(() => [
  { value: '', label: library.sources.length ? 'Everything' : `All ${library.folders.length} folders` },
  ...library.folders.map(f => ({ value: f, label: f })),
  // Videos plugins add from other apps sit under their source's name.
  ...library.sources.map(s => ({ value: s, label: `From ${s}` })),
])
/** Several folders or sources to pick between. */
const manyPlaces = computed(() => library.folders.length + library.sources.length > 1)
const scripts = lq.scripts
const tagView = useLibraryTags()

// "Filter library by tag" from the command palette, whether this view was open or not.
watch(tagFilterRequest, (tag) => {
  if (!tag)
    return
  lq.showTag(tag)
  tagFilterRequest.value = null
}, { immediate: true })
// "More by" a creator from Stats, the same way.
watch(creatorFilterRequest, (name) => {
  if (!name)
    return
  lq.showCreator(name)
  creatorFilterRequest.value = null
}, { immediate: true })

// ─── Now playing ──────────────────────────────────────────────────────────────
const currentName = computed(() => playback.currentEntry?.name ?? queue.current?.name ?? null)

function playList(entries: VideoEntry[], label = 'Selection') {
  if (entries.length)
    void playback.play(entries[0], entries, label)
}

// ─── Selection ────────────────────────────────────────────────────────────────
const selected = shallowRef(new Set<string>())
let anchor: string | null = null
/** When a click let go of the last of the selection: the rest of a double-tap must not play the video. */
let selectionEndedAt = 0
const justEnded = () => performance.now() - selectionEndedAt < 500

const selectedEntries = computed(() => {
  if (!selected.value.size)
    return []
  const shown = results.value.filter(v => selected.value.has(v.name))
  const shownSet = new Set(shown)
  return shown.concat(library.videos.filter(v => selected.value.has(v.name) && !shownSet.has(v)))
})

function toggleSelect(entry: VideoEntry) {
  const next = new Set(selected.value)
  if (next.has(entry.name))
    next.delete(entry.name)
  else
    next.add(entry.name)
  selected.value = next
  anchor = entry.name
  if (!next.size)
    selectionEndedAt = performance.now()
}

function selectRange(entry: VideoEntry) {
  const list = lq.results
  const a = anchor ? list.findIndex(v => v.name === anchor) : -1
  const b = list.findIndex(v => v.name === entry.name)
  if (a < 0 || b < 0) {
    toggleSelect(entry)
    return
  }
  const next = new Set(selected.value)
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++)
    next.add(list[i].name)
  selected.value = next
}

function clearSelection() {
  selected.value = new Set()
  anchor = null
}

function selectAll() {
  selected.value = new Set(lq.results.map(v => v.name))
}

/**
 * While anything is selected, a click or tap anywhere on a video only picks
 * it or lets it go, and nothing on the card goes off (see .is-selecting): on
 * a phone its buttons are small, and a tap beside one used to clear the
 * whole selection and play the video. Shift still picks a run.
 */
function onItemClick(e: MouseEvent, entry: VideoEntry) {
  if (e.ctrlKey || e.metaKey)
    return toggleSelect(entry)
  if (e.shiftKey)
    return selectRange(entry)
  if (selected.value.size)
    return toggleSelect(entry)
  if (!justEnded())
    lq.playEntry(entry)
}

function onItemDblclick() {
  if (!selected.value.size && !justEnded())
    ui.openView('player')
}

// ─── Actions, context menu, dialogs ───────────────────────────────────────────
const actions = useEntryActions({ play: e => lq.playEntry(e), playMany: list => playList(list), showCreator: name => lq.showCreator(name), files: true })
const { ctx, infoEntry, newPlaylistFor, tagsFor, renameFor, deleteFor } = actions

function openCtx(e: MouseEvent, entry: VideoEntry) {
  // Right-clicking inside the selection acts on all of it; outside, on that one video.
  // Select is there for a long press, where there are no Ctrl and Shift.
  const many = selected.value.has(entry.name) && selected.value.size > 1
  const extra = many
    ? [{ label: 'Clear selection', icon: 'i-carbon-close', run: clearSelection }]
    : [{ label: selected.value.has(entry.name) ? 'Deselect' : 'Select', icon: 'i-carbon-checkbox-checked', run: () => toggleSelect(entry) }]
  actions.openMenu(e, many ? selectedEntries.value : [entry], extra)
}

const allSelectedStarred = computed(() => selectedEntries.value.every(e => e.starred))

/** Who made them, the date, the rating: one video's own dialog, or the shared one for several. */
function editSelectedInfo() {
  const list = selectedEntries.value
  if (list.length === 1)
    infoEntry.value = list[0]
  else if (list.length)
    bulkInfoFor.value = list
}

// ─── Folder ───────────────────────────────────────────────────────────────────
const rescanning = ref(false)

async function rescan() {
  rescanning.value = true
  try {
    await library.rescan()
    toast('Library rescanned', { detail: plural(library.videos.length, 'video'), icon: 'i-carbon-renew', key: 'rescan' })
  }
  finally {
    rescanning.value = false
  }
}

function showNew() {
  lq.setSort('date', false)
  library.watchNewCount = 0
  scroller.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

const unanalysed = computed(() => scripts.coverage.total - scripts.coverage.done)

const convert = useConvertStore()
const vrNames = useVrNamesStore()
const musicScripts = useMusicScriptStore()

const folderMenu = computed<MenuItem[]>(() => [
  thumbJob.running
    ? { label: 'Stop generating previews', icon: 'i-carbon-stop', run: cancelGenerateAll }
    : { label: 'Generate all previews', icon: 'i-carbon-image', run: () => void generateAllThumbs(library.videos), disabled: !library.hasVideos },
  scripts.sweeping
    ? { label: 'Stop analysing scripts', icon: 'i-carbon-stop', run: scripts.cancelAnalyse }
    : { label: unanalysed.value ? `Analyse all scripts (${unanalysed.value.toLocaleString()})` : 'All scripts analysed', icon: 'i-carbon-chart-average', run: () => void scripts.analyseAll(), disabled: !unanalysed.value },
  // The desktop app: WMV, AVI, HEVC the graphics card can't decode… to H.264 (stores/convertStore).
  ...(convert.available
    ? [convert.running
        ? { label: `Converting videos (${convert.doneCount} done)…`, icon: 'i-carbon-renew', run: () => (convert.open = true) }
        : { label: 'Convert videos that can\'t play…', icon: 'i-carbon-video-chat', run: () => void convert.openScan(), disabled: !library.hasVideos }]
    : []),
  musicScripts.running
    ? { label: `Making scripts (${musicScripts.settled} of ${musicScripts.jobs.length})…`, icon: 'i-carbon-renew', run: () => (musicScripts.open = true) }
    : { label: 'Make scripts from the music…', icon: 'i-carbon-music', run: () => musicScripts.openFor(), disabled: !library.hasVideos },
  // VR videos named so DeoVR, HereSphere and the phvr feed show them in VR (stores/vrNames).
  { label: 'Name VR videos for DeoVR…', icon: 'i-carbon-3d-cursor', run: () => vrNames.openScan(), disabled: !library.hasVideos },
  { separator: true },
  library.isWatching
    ? { label: 'Stop watching for new videos', icon: 'i-carbon-view-off', run: () => library.setWatching(false) }
    : { label: 'Watch for new videos', icon: 'i-carbon-view', run: () => library.setWatching(true), disabled: !library.folders.length },
  { label: 'Rescan folder', icon: 'i-carbon-renew', run: () => void rescan(), disabled: !library.folders.length },
  ...(library.folders.length > 1
    ? [
        { separator: true } as MenuItem,
        ...library.folders.map((f, i): MenuItem => ({ label: `Remove “${f}”`, icon: 'i-carbon-subtract-alt', run: () => void library.removeFolder(i) })),
      ]
    : []),
  { label: library.folders.length > 1 ? 'Forget all folders' : 'Forget folder', icon: 'i-carbon-folder-off', danger: true, run: () => void library.forgetFolder(), disabled: !library.hasVideos && !library.savedFolderName },
])

// ─── Windowed grid / list ─────────────────────────────────────────────────────
const gap = computed(() => compact.value ? 10 : 16)
const rowGap = computed(() => compact.value ? 12 : 22)
const listRowH = computed(() => listRowHeight(show.value))

const cardWidth = (w: number, n: number) => (w - gap.value * (n - 1)) / n
const infoH = (cardW: number) => cardInfoHeight(cardW, show.value)

const win = useWindowedRows({
  scroller,
  items: results,
  cols: w => viewMode.value === 'list' ? 1 : Math.max(1, Math.floor((w + gap.value) / (cardMin.value + gap.value))),
  rowH: (w, n) => {
    if (viewMode.value === 'list')
      return listRowH.value
    const cw = cardWidth(w, n)
    return Math.round(cw * 9 / 16 + infoH(cw) + rowGap.value)
  },
})
const { rows, totalH, cols, onScroll } = win
const cardW = computed(() => cardWidth(win.width.value, cols.value))

/**
 * The scrollbar's width: the list's header sits above the scroller, and has
 * to give up the same room or its columns stand that far right of the rows'.
 */
const barW = ref(0)
watch([win.width, totalH, viewMode], () => {
  const el = scroller.value
  barW.value = el ? Math.max(0, el.offsetWidth - el.clientWidth) : 0
}, { flush: 'post' })
const narrowCards = computed(() => cardW.value < NARROW_CARD)

// A new search or sort starts at the top.
watch(() => [lq.query, lq.filters, lq.bands, lq.tags, lq.creators, lq.sort], () => {
  win.scrollToTop()
  fadeList()
}, { deep: true })

const currentIndex = computed(() => currentName.value ? results.value.findIndex(v => v.name === currentName.value) : -1)

// "Show in library" from a clip: that video, picked and scrolled to, with
// nothing filtering it out. After the search settles (it is debounced), and
// after a new search has scrolled back to the top.
watch(revealRequest, (name) => {
  if (!name)
    return
  revealRequest.value = null
  if (!library.videos.some(v => v.name === name))
    return
  lq.clearFilters()
  // Later, too, for a view just opening: it clears the selection as it sets up.
  setTimeout(() => {
    selected.value = new Set([name])
    anchor = name
    win.scrollToIndex(lq.results.findIndex(v => v.name === name))
  }, 260)
}, { immediate: true })

// ─── Background work ──────────────────────────────────────────────────────────
const NOTHING: VideoEntry[] = []

// While the view is cached but hidden, drop its pending on-screen requests
// (and don't ask what is in view: that would run the query).
watchDebounced([() => active.value ? win.visible.value : NOTHING, () => lq.scriptAware], ([on]) => {
  thumbsFor(on, 'library')
  // Analyse the scripts of cards in view, except while the order depends on
  // it: cards would move under the pointer as their numbers arrived.
  scripts.want('library', lq.scriptAware ? [] : on)
}, { debounce: 90 })

watch(() => library.loadedAt, () => {
  void hydrateLibrary(library.videos, library.loadedAt)
  clearSelection()
}, { immediate: true })

// ─── Keyboard ─────────────────────────────────────────────────────────────────
const searchInput = ref<InstanceType<typeof UiInput> | null>(null)

function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
    return
  if (ui.paletteOpen || ui.settingsOpen || infoEntry.value || newPlaylistFor.value || tagsFor.value || renameFor.value || deleteFor.value || bulkInfoFor.value)
    return
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault()
    searchInput.value?.focus()
  }
  else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA' && library.hasVideos) {
    e.preventDefault()
    selectAll()
  }
}

// Inside the shell's KeepAlive these follow activation; the mount hooks cover
// being rendered without it. Adding the same listener twice is a no-op.
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
onActivated(() => {
  active.value = true
  window.addEventListener('keydown', onKey)
})
onDeactivated(() => {
  active.value = false
  window.removeEventListener('keydown', onKey)
})

// ─── Helpers for the template ─────────────────────────────────────────────────
function subline(entry: VideoEntry) {
  const m = effectiveMeta(entry)
  return [
    show.value.size && (entry.remote ? `From ${entry.remote.label}` : formatSize(entry.file.size)),
    show.value.creator && m.creator,
  ].filter(Boolean).join(' · ')
}

/** Whether any of the line under a card's name is on (as cardInfoHeight has it). */
const cardDetails = computed(() => cardHasDetails(cardW.value, show.value))

/** The video just starred by hand: its star pops once (not every starred card that scrolls in). */
const justStarred = ref<string | null>(null)
function star(entry: VideoEntry) {
  library.toggleStar(entry)
  justStarred.value = entry.starred ? entry.name : null
}

/**
 * A new result or the other layout fades in as one piece: the list's body,
 * never the cards one by one.
 */
const listBody = ref<HTMLElement | null>(null)
function fadeList() {
  if (!motionReduced.value)
    listBody.value?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' })
}
watch(viewMode, fadeList, { flush: 'post' })

/** Played and finished, for a card's mark; nothing for a video never played, so new ones stay clean. */
function playedMark(entry: VideoEntry) {
  return show.value.played ? lq.playsOf(entry.name) : undefined
}
function playedTip(m: { plays: number, finishes: number }) {
  return [m.plays ? `Played ${plural(m.plays, 'time')}` : '', m.finishes ? `finished ${plural(m.finishes, 'time')}` : ''].filter(Boolean).join(', ').replace(/^f/, 'F')
}

const sweepPct = computed(() => scripts.sweepTotal ? scripts.sweepDone / scripts.sweepTotal : 0)

/**
 * A click on empty space clears the selection, like a file manager. Not a
 * tap: between the cards is too easy to hit with a finger.
 */
let lastPointer = 'mouse'
function notePointer(e: PointerEvent) {
  lastPointer = e.pointerType
}
function onBackgroundClick(e: MouseEvent) {
  if (selected.value.size && lastPointer === 'mouse' && !(e.target as HTMLElement).closest('.card-item, .list-row'))
    clearSelection()
}
</script>

<template>
  <div class="bg-surface-950 flex flex-col h-full min-h-0 relative">
    <!-- ══ Header ═════════════════════════════════════════════════════════════ -->
    <header class="shrink-0" :class="compact ? 'px-4 pb-2 pt-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 items-center' : 'px-6 pb-3 pt-5 flex gap-4 items-end'">
      <div :class="compact ? 'contents' : 'flex-1 min-w-0'">
        <h1 class="h-view" :class="compact && 'row-start-1 col-start-1'">
          Library
        </h1>
        <div class="text-[12.5px] text-fg-muted mt-1 flex flex-wrap gap-x-2 gap-y-1 min-h-5 items-center" :class="compact && 'row-start-2 col-span-2 min-w-0'">
          <template v-if="library.hasVideos">
            <span v-if="manyPlaces" class="flex gap-1.5 min-w-0 items-center">
              <span class="i-carbon-folders text-fg-faint shrink-0" />
              <UiSelect v-model="folderPick" :options="folderOptions" class="max-w-56" />
            </span>
            <span v-else class="flex gap-1.5 min-w-0 items-center">
              <span class="i-carbon-folder text-fg-faint shrink-0" />
              <span class="text-fg font-medium truncate">{{ library.folderName }}</span>
            </span>
            <span class="text-fg-faint">·</span>
            <span class="num">{{ plural(library.videos.length, 'video') }}</span>
            <span class="text-fg-faint">·</span>
            <span class="num">{{ lq.counts.scripted.toLocaleString() }} scripted</span>
            <!-- On a desktop the Clear button says it, beside the chips; a phone's is off the end of its strip -->
            <span v-if="lq.filtering && compact" class="text-accent-300 num">· {{ results.length.toLocaleString() }} shown</span>
            <UiBadge
              v-if="library.isWatching"
              v-tip="library.watchNative ? 'New videos show up as they arrive' : 'Checking for new videos every minute, while nothing plays'"
              tone="ok" size="xs" dot pulse class="ml-1"
            >
              Watching
            </UiBadge>
            <Transition name="t-pop">
              <button
                v-if="library.watchNewCount > 0"
                v-tip="'Show newest first'"
                type="button"
                class="focusable rounded-[var(--radius-xs)] pressable"
                @click="showNew"
              >
                <UiBadge tone="accent" size="xs" icon="i-carbon-new-tab">
                  {{ library.watchNewCount }} new
                </UiBadge>
              </button>
            </Transition>
          </template>
          <span v-else-if="library.savedFolderName" class="flex gap-1.5 items-center">
            <span class="i-carbon-folder text-fg-faint" />{{ library.savedFolderName }}
          </span>
          <span v-else>Your videos and their matched scripts</span>
        </div>
      </div>

      <div class="flex shrink-0 gap-1.5 items-center" :class="compact && 'row-start-1 col-start-2 gap-0.5'">
        <!-- Watching or not: with watching off it is the only way new files come in -->
        <UiIconButton
          v-if="library.folders.length"
          data-testid="library-rescan"
          icon="i-carbon-renew"
          :label="library.refreshing ? 'Refreshing the library…' : 'Rescan folder'"
          :class="rescanning || library.refreshing ? 'animate-spin keep-motion' : ''"
          :disabled="rescanning || library.refreshing"
          @click="rescan"
        />
        <template v-if="compact && library.hasVideos">
          <UiIconButton icon="i-carbon-folder-add" label="Add folder" @click="library.addFolder()" />
          <UiIconButton icon="i-carbon-folder-open" label="Open folder" :disabled="library.scanning" @click="library.pickFolder()" />
        </template>
        <UiButton
          v-else-if="library.hasVideos"
          v-tip="'Another folder in the same library: one on another drive, say'"
          icon="i-carbon-folder-add"
          @click="library.addFolder()"
        >
          Add folder
        </UiButton>
        <UiButton
          v-if="!compact || !library.hasVideos"
          v-tip="library.hasVideos ? 'Another folder, in place of this library' : undefined"
          icon="i-carbon-folder-open"
          :loading="library.scanning && library.hasVideos"
          @click="library.pickFolder()"
        >
          Open folder
        </UiButton>
        <UiPopover placement="bottom" align="end" flush>
          <template #trigger="{ toggle, open }">
            <UiIconButton icon="i-carbon-overflow-menu-horizontal" label="More" :active="open" @click="toggle" />
          </template>
          <template #default="{ close }">
            <div class="p-1">
              <UiMenu :items="folderMenu" @done="close" />
            </div>
          </template>
        </UiPopover>
      </div>
    </header>

    <!-- ══ Toolbar ════════════════════════════════════════════════════════════ -->
    <!-- On a phone: the search, the filters in a row that scrolls sideways, then sort, view and play. -->
    <div v-if="library.hasVideos && compact" class="px-4 pb-2 flex shrink-0 flex-col gap-2">
      <UiInput
        v-model="lq.search"
        icon="i-carbon-search"
        placeholder="Search names, tags, creators"
        clearable
        class="w-full"
      />
      <div class="chip-strip px-4 overflow-x-auto -mx-4">
        <FilterChips :lq="lq" :shown="results.length" compact nowrap />
      </div>
      <div class="flex gap-1 items-center">
        <UiPopover placement="bottom" align="start" flush>
          <template #trigger="{ toggle, open }">
            <UiButton variant="ghost" size="sm" :active="open || lq.sorted" :icon="lq.sort.asc ? 'i-carbon-sort-ascending' : 'i-carbon-sort-descending'" @click="toggle">
              {{ lq.sortLabel }}
            </UiButton>
          </template>
          <template #default="{ close }">
            <div class="p-1">
              <UiMenu :items="lq.sortMenu" @done="close" />
            </div>
          </template>
        </UiPopover>
        <UiIconButton
          v-if="currentIndex >= 0"
          icon="i-carbon-center-circle"
          label="Scroll to now playing"
          @click="win.scrollToIndex(currentIndex)"
        />
        <div class="flex-1" />
        <UiSegmented
          v-model="viewMode"
          :options="[
            { value: 'grid', icon: 'i-carbon-grid', title: 'Grid' },
            { value: 'list', icon: 'i-carbon-list', title: 'List' },
          ]"
        />
        <UiIconButton icon="i-carbon-shuffle" label="Shuffle all" :disabled="!results.length" @click="lq.shuffleAll()" />
        <UiButton variant="primary" size="sm" icon="i-carbon-play-filled-alt" :disabled="!results.length" @click="lq.playAll()">
          Play all
        </UiButton>
      </div>
    </div>
    <!-- Two rows that stay put: find, look and play above; what is shown, and in which order, below.
         (As one wrapping row, picking a filter could push the play buttons to the next line.) -->
    <div v-else-if="library.hasVideos" class="lib-bar px-6 pb-3 flex shrink-0 flex-col gap-2">
      <div class="flex gap-2 items-center">
        <UiInput
          ref="searchInput"
          v-model="lq.search"
          icon="i-carbon-search"
          placeholder="Search names, tags, creators"
          clearable
          class="flex-[0_1_260px] min-w-36"
          @escape="searchInput?.el?.blur()"
        >
          <template #suffix>
            <UiKbd v-if="!lq.search" class="mr-1.5">
              /
            </UiKbd>
          </template>
        </UiInput>

        <div class="flex-1" />

        <UiIconButton
          v-if="currentIndex >= 0"
          icon="i-carbon-center-circle"
          label="Scroll to now playing"
          @click="win.scrollToIndex(currentIndex)"
        />

        <!-- On a narrow window the sort moves up here, and the chips keep the row below to themselves -->
        <span class="sort-narrow shrink-0"><SortChip :lq="lq" /></span>

        <!-- The list has no card size, but the slider keeps its place, so nothing beside it jumps -->
        <div v-tip="viewMode === 'grid' ? 'Card size' : 'Card size, for the grid'" class="text-fg-faint flex shrink-0 gap-1.5 w-28 items-center">
          <span class="i-carbon-zoom-out text-[13px] shrink-0" :class="viewMode === 'grid' ? '' : 'opacity-45'" />
          <UiSlider v-model="cardSize" :min="160" :max="380" :step="10" hide-value :disabled="viewMode !== 'grid'" class="flex-1" />
          <span class="i-carbon-zoom-in text-[13px] shrink-0" :class="viewMode === 'grid' ? '' : 'opacity-45'" />
        </div>

        <UiPopover placement="bottom" align="end" width="15rem">
          <template #trigger="{ toggle, open }">
            <UiIconButton icon="i-carbon-settings-adjust" label="What a card shows" :active="open" @click="toggle" />
          </template>
          <div class="flex flex-col gap-2.5">
            <p class="eyebrow">
              What a card shows
            </p>
            <UiSwitch v-for="r in CARD_SHOW_ROWS" :key="r.key" v-model="show[r.key]" size="sm" :label="r.label" />
            <div class="bg-edge h-px" />
            <UiSwitch v-model="show.compactList" size="sm" label="Compact list rows" />
          </div>
        </UiPopover>

        <UiSegmented
          v-model="viewMode"
          size="xs"
          :options="[
            { value: 'grid', icon: 'i-carbon-grid', title: 'Grid' },
            { value: 'list', icon: 'i-carbon-list', title: 'List' },
          ]"
        />

        <div class="mx-1 divider-x" />

        <UiButton variant="primary" icon="i-carbon-play-filled-alt" :disabled="!results.length" @click="lq.playAll()">
          Play all
        </UiButton>
        <UiIconButton icon="i-carbon-shuffle" label="Shuffle all" variant="solid" :disabled="!results.length" @click="lq.shuffleAll()" />
      </div>

      <div class="flex gap-2 items-start">
        <FilterChips :lq="lq" :shown="results.length" class="flex-1 min-w-0" />
        <span class="sort-wide shrink-0"><SortChip :lq="lq" /></span>
      </div>
    </div>

    <!-- Thumbnail generation / script analysis / scanning progress -->
    <Transition name="t-collapse">
      <div v-if="thumbJob.running || scripts.sweeping || (library.scanning && library.hasVideos) || (library.refreshing && library.hasVideos) || (library.hasVideos && lq.scriptAware && unanalysed > 0)">
        <div class="min-h-0 overflow-hidden">
          <div class="text-[12px] text-fg-muted px-6 pb-3 flex gap-3 items-center">
            <template v-if="thumbJob.running">
              <span class="i-carbon-image text-accent-300 shrink-0" />
              <span class="num shrink-0">Generating previews {{ thumbJob.done.toLocaleString() }} / {{ thumbJob.total.toLocaleString() }}</span>
              <UiProgress :value="thumbJob.total ? thumbJob.done / thumbJob.total : 0" class="flex-1 max-w-[320px]" />
              <UiButton variant="ghost" size="xs" @click="cancelGenerateAll">
                Stop
              </UiButton>
            </template>
            <template v-else-if="scripts.sweeping">
              <span class="i-carbon-chart-average text-accent-300 shrink-0" />
              <span class="num shrink-0">Analysing scripts {{ scripts.sweepDone.toLocaleString() }} / {{ scripts.sweepTotal.toLocaleString() }}</span>
              <UiProgress :value="sweepPct" class="flex-1 max-w-[320px]" />
              <UiButton variant="ghost" size="xs" @click="scripts.cancelAnalyse()">
                Stop
              </UiButton>
            </template>
            <template v-else-if="library.scanning">
              <UiSpinner :size="13" />
              <span class="num">Rescanning {{ library.totalFiles.toLocaleString() }} files…</span>
              <UiProgress class="flex-1 max-w-[320px]" />
            </template>
            <template v-else-if="library.refreshing">
              <UiSpinner :size="13" />
              <span class="num">Showing the last listing while the folders are checked…</span>
            </template>
            <template v-else>
              <span class="i-carbon-information text-fg-faint shrink-0" />
              <span class="num">Intensity is known for {{ scripts.coverage.done.toLocaleString() }} of {{ plural(scripts.coverage.total, 'scripted video') }}; {{ lq.sort.key === 'intensity' || lq.sort.key === 'peak' ? 'the rest are listed last' : 'the rest are left out for now' }}.</span>
              <UiButton variant="ghost" size="xs" icon="i-carbon-chart-average" @click="scripts.analyseAll()">
                Analyse all
              </UiButton>
            </template>
          </div>
        </div>
      </div>
    </Transition>

    <!-- ══ Body ═══════════════════════════════════════════════════════════════ -->
    <div class="lib-body border-t border-edge flex flex-1 flex-col min-h-0 relative">
      <!-- Restoring the remembered folder -->
      <div v-if="library.restoring && !library.hasVideos" class="center flex-1 min-h-0">
        <UiEmpty icon="i-carbon-folder-open" title="Opening your library" :description="`Reading ${library.savedFolderName || 'the last folder'}…`">
          <UiSpinner :size="18" />
        </UiEmpty>
      </div>

      <!-- First scan: skeleton cards so the layout is there before the data -->
      <div v-else-if="library.scanning && !library.hasVideos" class="px-6 pt-5 flex-1 min-h-0 overflow-hidden">
        <div class="text-[12.5px] text-fg-muted mb-4 flex gap-2 items-center">
          <UiSpinner :size="13" />
          <span class="num">Scanning {{ library.totalFiles.toLocaleString() }} files and matching scripts…</span>
        </div>
        <div class="gap-4 grid" :style="{ gridTemplateColumns: `repeat(auto-fill, minmax(${cardMin}px, 1fr))` }">
          <div v-for="i in 18" :key="i" class="flex flex-col gap-2" :style="{ animationDelay: `${i * 30}ms` }">
            <div class="skeleton rounded-[var(--radius-md)] aspect-video" />
            <div class="skeleton rounded h-3 w-3/4" />
            <div class="skeleton rounded h-2.5 w-1/3" />
          </div>
        </div>
      </div>

      <!-- The browser wants a click before it re-reads the folder -->
      <div v-else-if="library.needsReconnect && !library.hasVideos" class="center flex-1 min-h-0">
        <UiEmpty
          icon="i-carbon-folder-off"
          size="lg"
          :title="`Reconnect “${library.savedFolderName}”`"
          description="The browser asks for permission again after a restart. One click and your library is back, thumbnails and all."
        >
          <UiButton variant="primary" size="lg" icon="i-carbon-unlocked" @click="library.reconnect()">
            Reconnect folder
          </UiButton>
          <UiButton size="lg" icon="i-carbon-folder-open" @click="library.pickFolder()">
            Choose another
          </UiButton>
        </UiEmpty>
      </div>

      <!-- No folder at all -->
      <div v-else-if="!library.hasVideos" class="center flex-1 min-h-0">
        <UiEmpty
          icon="i-carbon-folder-add"
          size="lg"
          title="Open a folder to build your library"
          description="Videos are matched with their .funscript files automatically, including multi-axis and alternate takes. The folder is remembered and watched for new videos."
        >
          <UiButton variant="primary" size="lg" icon="i-carbon-folder-open" @click="library.pickFolder()">
            Open folder
          </UiButton>
          <template #description>
            <p class="hint mt-2">
              You can also drop a folder anywhere on the window.
            </p>
          </template>
        </UiEmpty>
      </div>

      <!-- Nothing matches -->
      <div v-else-if="!results.length" class="center flex-1 min-h-0">
        <UiEmpty
          icon="i-carbon-search"
          title="Nothing matches"
          :description="lq.query ? `No videos match “${lq.query}” with the current filters.` : lq.bands.size && !scripts.coverage.done ? 'No scripts have been analysed yet, so none has an intensity.' : 'No videos match the current filters.'"
        >
          <UiButton icon="i-carbon-close" @click="lq.clearFilters()">
            Clear search and filters
          </UiButton>
          <UiButton v-if="lq.bands.size && unanalysed > 0 && !scripts.sweeping" icon="i-carbon-chart-average" @click="scripts.analyseAll()">
            Analyse scripts
          </UiButton>
        </UiEmpty>
      </div>

      <template v-else>
        <!-- List header -->
        <div v-if="viewMode === 'list'" class="list-cols eyebrow px-2 border-b border-edge shrink-0 h-8 items-center" :class="compact ? 'mx-4 phone-cols' : 'mx-6'" :style="barW ? { paddingRight: `calc(0.5rem + ${barW}px)` } : undefined">
          <span class="col-index" />
          <span />
          <button type="button" class="sort-head" :class="lq.sort.key === 'name' ? 'text-fg' : ''" @click="lq.setSort('name')">
            Name<span v-if="lq.sort.key === 'name'" :class="lq.sort.asc ? 'i-carbon-arrow-up' : 'i-carbon-arrow-down'" />
          </button>
          <span class="col-actions" />
          <button v-tip="'Sort by intensity'" type="button" class="sort-head col-script" :class="lq.sort.key === 'intensity' ? 'text-fg' : ''" @click="lq.setSort('intensity')">
            Script<span v-if="lq.sort.key === 'intensity'" :class="lq.sort.asc ? 'i-carbon-arrow-up' : 'i-carbon-arrow-down'" />
          </button>
          <button type="button" class="sort-head justify-end" :class="lq.sort.key === 'duration' ? 'text-fg' : ''" @click="lq.setSort('duration')">
            <span v-if="lq.sort.key === 'duration'" :class="lq.sort.asc ? 'i-carbon-arrow-up' : 'i-carbon-arrow-down'" />Length
          </button>
          <button type="button" class="sort-head col-size justify-end" :class="lq.sort.key === 'size' ? 'text-fg' : ''" @click="lq.setSort('size')">
            <span v-if="lq.sort.key === 'size'" :class="lq.sort.asc ? 'i-carbon-arrow-up' : 'i-carbon-arrow-down'" />Size
          </button>
          <button type="button" class="sort-head col-date justify-end" :class="lq.sort.key === 'date' ? 'text-fg' : ''" @click="lq.setSort('date')">
            <span v-if="lq.sort.key === 'date'" :class="lq.sort.asc ? 'i-carbon-arrow-up' : 'i-carbon-arrow-down'" />Modified
          </button>
        </div>

        <div
          ref="scroller"
          class="scroll-y flex-1"
          :class="[compact ? 'px-4' : 'px-6', viewMode === 'list' ? 'pt-1' : compact ? 'pt-3' : 'pt-5', selected.size ? 'is-selecting' : '']"
          @scroll.passive="onScroll"
          @pointerdown.capture="notePointer"
          @click="onBackgroundClick"
        >
          <div ref="listBody" class="relative" :style="{ height: `${totalH}px` }">
            <!-- ── Grid ─────────────────────────────────────────────────────── -->
            <template v-if="viewMode === 'grid'">
              <div
                v-for="row in rows"
                :key="row.index"
                class="grid inset-x-0 absolute"
                :style="{ top: `${row.top}px`, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, columnGap: `${gap}px` }"
              >
                <div
                  v-for="{ item: entry } in row.cells"
                  :key="entry.name"
                  class="card-item group focusable rounded-[var(--radius-md)] cursor-pointer relative"
                  :class="{ 'is-selected': selected.has(entry.name), 'is-current': entry.name === currentName }"
                  tabindex="0"
                  role="button"
                  :aria-label="entry.basename"
                  @click="onItemClick($event, entry)"
                  @dblclick="onItemDblclick"
                  @keydown.enter="lq.playEntry(entry)"
                  @contextmenu.prevent="openCtx($event, entry)"
                >
                  <div class="thumb rounded-[var(--radius-md)] bg-surface-800 aspect-video relative overflow-hidden" :class="`kind-${entry.scriptType}`">
                    <img
                      v-if="entry.thumbnailUrl"
                      v-thumb-fade
                      :src="entry.thumbnailUrl"
                      class="thumb-img h-full w-full inset-0 absolute object-cover"
                      alt=""
                      decoding="async"
                      draggable="false"
                    >
                    <div v-else-if="thumbFailed.has(entry.name)" class="text-fg-faint flex flex-col gap-1.5 items-center inset-0 justify-center absolute">
                      <span :class="entry.kind === 'audio' ? 'i-carbon-music' : 'i-carbon-video-off'" class="text-[22px]" />
                      <CodecNote v-if="entry.kind !== 'audio'" :entry="entry" />
                    </div>
                    <!-- Shimmer only while this one is being made; one still in the queue is a plain tile -->
                    <div v-else-if="thumbBusy.has(entry.name)" class="skeleton inset-0 absolute" />

                    <!-- Hover: scrub through the video by moving across the card -->
                    <CardScrub v-if="show.scrub" :entry="entry" />

                    <!-- The scrim is for a picture: on an empty tile it read as a smudge -->
                    <div v-if="entry.thumbnailUrl" class="shade inset-0 absolute" />

                    <!-- Hover: play -->
                    <div class="hover-play opacity-0 center pointer-events-none transition-opacity inset-0 absolute duration-200 group-hover:opacity-100">
                      <span class="play-btn text-white rounded-full center h-11 w-11">
                        <span class="i-carbon-play-filled-alt text-[20px] ml-0.5" />
                      </span>
                    </div>

                    <!-- Select -->
                    <button
                      type="button"
                      class="select-dot rounded-full center h-6 w-6 transition-opacity left-2 top-2 absolute"
                      :class="selected.has(entry.name) ? 'opacity-100 is-on' : selected.size ? 'opacity-70' : 'opacity-0 group-hover:opacity-80'"
                      :aria-label="selected.has(entry.name) ? 'Deselect' : 'Select'"
                      @click.stop="toggleSelect(entry)"
                    >
                      <span class="i-carbon-checkmark text-[13px]" />
                    </button>

                    <!-- Star -->
                    <button
                      v-tip="entry.starred ? 'Unstar' : 'Star'"
                      type="button"
                      class="star-btn rounded-full center h-7 w-7 right-1.5 top-1.5 absolute active:scale-90"
                      :class="entry.starred ? 'opacity-100 is-on' : compact ? 'opacity-0' : 'reveal'"
                      :aria-label="entry.starred ? 'Unstar' : 'Star'"
                      @click.stop="star(entry)"
                    >
                      <span :class="[entry.starred ? 'i-carbon-star-filled' : 'i-carbon-star', justStarred === entry.name ? 'animate-scale-in' : '']" class="text-[15px]" />
                    </button>
                    <!-- Share card, without playing it first -->
                    <button
                      v-if="entry.hasScript"
                      v-tip="'Share card'"
                      type="button"
                      class="star-btn rounded-full center h-7 w-7 right-1.5 top-10 absolute active:scale-90"
                      :class="compact ? 'opacity-0' : 'reveal'"
                      aria-label="Share card"
                      @click.stop="ui.shareCard = { kind: 'entry', entry }"
                    >
                      <span class="i-carbon-image text-[14px]" />
                    </button>

                    <!-- Bottom row: playing, script, duration -->
                    <div class="bottom-row flex gap-1 transition-opacity items-center bottom-1.5 left-1.5 right-1.5 absolute">
                      <span v-if="entry.name === currentName" class="chip-over on-pic-accent gap-1 animate-scale-in">
                        <Equaliser :playing="player.isPlaying" />
                      </span>
                      <span v-if="entry.kind === 'audio'" v-tip="'Audio: plays with the slideshow, the media wall or the hypno overlay'" class="chip-over text-white">
                        <span class="i-carbon-music text-[12px]" />
                        <span class="text-[10.5px] font-semibold">Audio</span>
                      </span>
                      <span
                        v-if="entry.scriptType !== 'none'"
                        v-tip="scriptBadge(entry).title"
                        class="chip-over"
                        :class="entry.scriptType === 'merged' ? 'on-pic-info' : 'on-pic-accent'"
                      >
                        <span :class="entry.scriptType === 'single' ? 'i-carbon-chart-line-smooth' : 'i-carbon-chart-multi-line'" class="text-[12px]" />
                        <span v-if="scriptBadge(entry).short" class="text-white num">{{ scriptBadge(entry).short }}</span>
                        <span v-if="entry.scriptType === 'merged'" class="text-[9.5px] text-white/70 font-semibold">M</span>
                      </span>
                      <span v-if="playedMark(entry)" v-tip="playedTip(playedMark(entry)!)" class="chip-over text-white/85">
                        <span v-if="playedMark(entry)!.plays" class="i-carbon-checkmark text-[12px]" />
                        <span v-if="playedMark(entry)!.plays > 1 && !narrowCards" class="num">{{ playedMark(entry)!.plays.toLocaleString() }}</span>
                        <span v-if="playedMark(entry)!.finishes" class="i-carbon-rain-drop text-[11px]" />
                      </span>
                      <span class="flex-1" />
                      <span v-if="entry.remote" v-tip="`From ${entry.remote.label}, added by a plugin`" class="chip-over text-white/85">
                        <span class="i-carbon-data-share text-[11px]" />{{ entry.remote.label }}
                      </span>
                      <span v-if="entry.duration" class="chip-over text-white num">{{ formatTime(entry.duration) }}</span>
                    </div>
                  </div>

                  <div class="px-0.5 pt-2" :style="{ height: `${infoH(cardW)}px` }">
                    <p class="text-[13px] leading-[18px] font-medium truncate transition-colors" :class="entry.name === currentName ? 'text-accent-300' : 'text-fg'" :title="entry.name">
                      {{ entry.basename }}
                    </p>
                    <p v-if="cardDetails" class="text-[11.5px] text-fg-faint leading-4 mt-0.5 flex gap-1.5 items-center">
                      <span class="truncate">{{ subline(entry) }}</span>
                      <span v-if="show.rating && effectiveMeta(entry).rating" class="text-warn shrink-0">
                        {{ '★'.repeat(effectiveMeta(entry).rating ?? 0) }}
                      </span>
                      <!-- Two tags at most, under the picture rather than on it: the hover scrub covers anything on the frame.
                           Whole chips only: one that doesn't fit drops to a second line, out of sight (the spacer lets the first drop too). -->
                      <span v-if="!narrowCards && show.tags" class="flex flex-1 flex-wrap gap-x-1 h-4 min-w-0 overflow-hidden">
                        <i class="h-4 w-0" aria-hidden="true" />
                        <TagPill v-for="t in tagView.shown(entry, true).slice(0, 2)" :key="t.tag" :tag="t.tag" :auto="t.auto" class="shrink-0 !h-4 !max-w-[96px]" />
                      </span>
                      <span v-else class="flex-1" />
                      <IntensityMeter v-if="show.intensity" :summary="scripts.summaryOf(entry)" />
                    </p>
                    <CardTags v-if="narrowCards && show.tags" :tags="tagView.shown(entry, true)" :width="cardW - 4" class="mt-1" />
                  </div>
                </div>
              </div>
            </template>

            <!-- ── List ─────────────────────────────────────────────────────── -->
            <template v-else>
              <div
                v-for="row in rows"
                :key="row.index"
                class="inset-x-0 absolute"
                :style="{ top: `${row.top}px`, height: `${listRowH}px` }"
              >
                <div
                  v-for="{ item: entry, index } in row.cells"
                  :key="entry.name"
                  class="list-cols list-row group px-2 focusable rounded-[var(--radius-sm)] h-full cursor-pointer items-center"
                  :class="{ 'is-selected': selected.has(entry.name), 'is-current': entry.name === currentName, 'phone-cols': compact }"
                  tabindex="0"
                  role="button"
                  :aria-label="entry.basename"
                  @click="onItemClick($event, entry)"
                  @dblclick="onItemDblclick"
                  @keydown.enter="lq.playEntry(entry)"
                  @contextmenu.prevent="openCtx($event, entry)"
                >
                  <span class="col-index text-[11.5px] text-fg-faint num">
                    <Equaliser v-if="entry.name === currentName" class="text-accent-300" :playing="player.isPlaying" />
                    <button
                      v-else
                      type="button"
                      class="select-box rounded center h-4 w-4"
                      :class="selected.has(entry.name) ? 'is-on' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'"
                      :aria-label="selected.has(entry.name) ? 'Deselect' : 'Select'"
                      @click.stop="toggleSelect(entry)"
                    >
                      <span class="i-carbon-checkmark text-[11px]" />
                    </button>
                    <span v-if="entry.name !== currentName && !selected.has(entry.name)" class="group-hover:hidden">{{ index + 1 }}</span>
                  </span>
                  <span class="rounded-[var(--radius-xs)] bg-surface-800 relative overflow-hidden" :class="show.compactList ? 'h-7 w-12 justify-self-center' : 'h-9 w-16'">
                    <img v-if="entry.thumbnailUrl" v-thumb-fade :src="entry.thumbnailUrl" class="h-full w-full object-cover" alt="" decoding="async" draggable="false">
                    <span v-else-if="thumbBusy.has(entry.name)" class="skeleton inset-0 absolute" />
                    <span v-else-if="thumbFailed.has(entry.name) && entry.kind !== 'audio'" class="center inset-0 absolute"><CodecNote :entry="entry" compact /></span>
                    <!-- A phone's list has no tick column: the tick goes on the picture -->
                    <span v-if="compact && selected.has(entry.name)" class="list-tick center inset-0 absolute">
                      <span class="i-carbon-checkmark text-[16px]" />
                    </span>
                  </span>
                  <span class="min-w-0">
                    <span class="text-[13px] block truncate" :class="entry.name === currentName ? 'text-accent-300 font-medium' : 'text-fg'" :title="entry.name">{{ entry.basename }}</span>
                    <span v-if="!show.compactList" class="text-[11.5px] text-fg-faint flex gap-1.5 items-center">
                      <UiBadge v-if="entry.kind === 'audio'" size="xs" icon="i-carbon-music" class="shrink-0">Audio</UiBadge>
                      <span v-if="show.creator && effectiveMeta(entry).creator" class="truncate">{{ effectiveMeta(entry).creator }}</span>
                      <template v-if="show.tags">
                        <TagPill v-for="t in tagView.shown(entry, true).slice(0, 3)" :key="t.tag" :tag="t.tag" :auto="t.auto" class="shrink-0 !h-4" />
                      </template>
                      <span v-if="show.rating && effectiveMeta(entry).rating" class="text-warn shrink-0">{{ '★'.repeat(effectiveMeta(entry).rating ?? 0) }}</span>
                      <span v-if="playedMark(entry)" v-tip="playedTip(playedMark(entry)!)" class="flex shrink-0 gap-0.5 items-center">
                        <span v-if="playedMark(entry)!.plays" class="i-carbon-checkmark text-[12px]" />
                        <span v-if="playedMark(entry)!.plays > 1" class="num">{{ playedMark(entry)!.plays.toLocaleString() }}</span>
                        <span v-if="playedMark(entry)!.finishes" class="i-carbon-rain-drop text-[11px]" />
                      </span>
                    </span>
                  </span>
                  <!-- Beside the name, so the numbers run to the edge -->
                  <span class="col-actions flex items-center justify-end">
                    <button
                      v-if="entry.hasScript"
                      v-tip="'Share card'"
                      type="button"
                      class="text-fg-faint rounded reveal center h-7 w-7 hover:text-fg"
                      aria-label="Share card"
                      @click.stop="ui.shareCard = { kind: 'entry', entry }"
                    >
                      <span class="i-carbon-image text-[14px]" />
                    </button>
                    <button
                      type="button"
                      class="star-inline rounded center h-7 w-7"
                      :class="entry.starred ? 'text-warn' : 'text-fg-faint reveal hover:text-fg'"
                      :aria-label="entry.starred ? 'Unstar' : 'Star'"
                      @click.stop="star(entry)"
                    >
                      <span :class="[entry.starred ? 'i-carbon-star-filled' : 'i-carbon-star', justStarred === entry.name ? 'animate-scale-in' : '']" class="text-[14px]" />
                    </button>
                  </span>
                  <span class="col-script flex gap-2 min-w-0 items-center">
                    <UiBadge
                      v-if="entry.scriptType !== 'none'"
                      v-tip="scriptBadge(entry).title"
                      size="xs"
                      :tone="entry.scriptType === 'merged' ? 'info' : 'accent'"
                      :icon="entry.scriptType === 'single' ? 'i-carbon-chart-line-smooth' : 'i-carbon-chart-multi-line'"
                    >
                      {{ scriptBadge(entry).long }}
                    </UiBadge>
                    <span v-else class="text-[11.5px] text-fg-faint">—</span>
                    <IntensityMeter :summary="scripts.summaryOf(entry)" />
                  </span>
                  <span class="text-[12px] text-fg-muted num text-right">{{ entry.duration ? formatTime(entry.duration) : '' }}</span>
                  <span v-if="entry.remote" v-tip="`From ${entry.remote.label}, added by a plugin`" class="col-size text-[12px] text-fg-muted text-right truncate">{{ entry.remote.label }}</span>
                  <span v-else class="col-size text-[12px] text-fg-muted num text-right">{{ formatSize(entry.file.size) }}</span>
                  <span class="col-date text-[12px] text-fg-faint text-right">{{ entry.remote ? '' : formatDate(entry.file.lastModified) }}</span>
                </div>
              </div>
            </template>
          </div>
          <!-- Room for the mini player and the selection bar -->
          <div class="h-28" />
        </div>
      </template>
    </div>

    <!-- ══ Selection bar ══════════════════════════════════════════════════════ -->
    <!-- On a phone: the screen's width, the lesser actions as icons. -->
    <div class="flex pointer-events-none bottom-5 justify-center absolute z-20" :class="compact ? 'inset-x-3' : 'inset-x-0'">
      <Transition name="t-slide-up">
        <div
          v-if="selected.size"
          class="pop flex pointer-events-auto ring-1 ring-edge-strong items-center"
          :class="compact ? 'sel-strip p-1 pl-3 gap-0.5 max-w-full overflow-x-auto' : 'p-1.5 pl-4 gap-1'"
        >
          <span class="text-[13px] text-fg font-medium num mr-2 whitespace-nowrap">{{ selected.size.toLocaleString() }}{{ compact ? '' : ' selected' }}</span>
          <UiButton variant="primary" icon="i-carbon-play-filled-alt" class="shrink-0" @click="playList(selectedEntries)">
            Play
          </UiButton>
          <template v-if="compact">
            <UiIconButton icon="i-carbon-skip-forward" label="Play next" @click="playback.playNextInQueue(selectedEntries)" />
            <UiIconButton icon="i-carbon-list-boxes" label="Add to the queue" @click="playback.addToQueue(selectedEntries)" />
          </template>
          <template v-else>
            <UiButton variant="ghost" icon="i-carbon-skip-forward" @click="playback.playNextInQueue(selectedEntries)">
              Play next
            </UiButton>
            <UiButton variant="ghost" icon="i-carbon-list-boxes" @click="playback.addToQueue(selectedEntries)">
              Queue
            </UiButton>
          </template>
          <UiPopover placement="top" flush>
            <template #trigger="{ toggle, open }">
              <UiIconButton v-if="compact" icon="i-carbon-playlist" label="Add to a playlist" :active="open" @click="toggle" />
              <UiButton v-else variant="ghost" icon="i-carbon-playlist" :active="open" @click="toggle">
                Playlist
              </UiButton>
            </template>
            <template #default="{ close }">
              <div class="p-1">
                <UiMenu :items="actions.playlistItems(selectedEntries)" @done="close" />
              </div>
            </template>
          </UiPopover>
          <UiIconButton
            :icon="allSelectedStarred ? 'i-carbon-star-filled' : 'i-carbon-star'"
            :label="allSelectedStarred ? 'Unstar' : 'Star'"
            @click="actions.setStar(selectedEntries, !allSelectedStarred)"
          />
          <UiIconButton icon="i-carbon-tag" label="Tags" @click="tagsFor = selectedEntries" />
          <UiIconButton icon="i-carbon-information" label="Edit info" @click="editSelectedInfo" />
          <div class="mx-1 divider-x" />
          <UiButton variant="ghost" size="sm" @click="selectAll">
            All
          </UiButton>
          <UiIconButton icon="i-carbon-close" label="Clear selection" @click="clearSelection" />
        </div>
      </Transition>
    </div>

    <UiContextMenu v-model="ctx" />
    <NewPlaylistModal v-model="newPlaylistFor" />
    <EntryInfoModal v-model="infoEntry" />
    <TagsModal v-model="tagsFor" />
    <RenameEntryModal v-model="renameFor" />
    <DeleteEntriesModal v-model="deleteFor" />
  </div>
</template>

<style scoped>
/* The phone's filter row and selection bar scroll sideways under a finger; no bar for them. */
.chip-strip,
.sel-strip {
  scrollbar-width: none;
}
.chip-strip::-webkit-scrollbar,
.sel-strip::-webkit-scrollbar {
  display: none;
}
/* ── Toolbar ──────────────────────────────────────────────────────────────── */
/* Named, so the chips can tell this bar's width from the drawer's (FilterChips). */
.lib-bar {
  container: libbar / inline-size;
}
/* The sort chip sits at the end of the chips' row; on a narrow window, in the row above. */
.sort-narrow {
  display: none;
}
@container libbar (max-width: 880px) {
  .sort-narrow {
    display: block;
  }
  .sort-wide {
    display: none;
  }
}
/* ── Grid cards ───────────────────────────────────────────────────────────── */
.card-item .thumb {
  box-shadow: 0 0 0 1px var(--border);
  transition:
    transform var(--dur) var(--ease-out),
    box-shadow var(--dur) var(--ease-out);
}
.card-item:hover .thumb {
  transform: translateY(-3px);
  box-shadow:
    0 0 0 1px var(--border-strong),
    var(--shadow-lg);
}
.card-item:active .thumb {
  transform: translateY(-1px) scale(0.99);
}
/* Multi-axis and merged scripts get a faint glow, the old library's tell. */
.thumb.kind-multi {
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent);
}
.thumb.kind-merged {
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--info) 40%, transparent);
}
.card-item.is-current .thumb {
  box-shadow:
    0 0 0 2px var(--accent),
    0 8px 24px -8px var(--accent);
}
.card-item.is-selected .thumb {
  box-shadow: 0 0 0 2px var(--accent-light);
  transform: scale(0.96);
}
.thumb-img {
  transition: transform 600ms var(--ease-out);
}
.card-item:hover .thumb-img {
  transform: scale(1.045);
}
/* While scrubbing the frame is the point: the play button and chips step aside. */
.card-item:has(.scrub.is-on) .hover-play,
.card-item:has(.scrub.is-on) .bottom-row {
  opacity: 0;
}
/* Over the picture: white on dark is right regardless of theme, and so are
   the colours on the dark chips (a light theme's accent is a dark one). */
.on-pic-accent {
  color: var(--accent-on-video, #f0abfc);
}
.on-pic-info {
  color: #2dd4bf;
}
.shade {
  background: linear-gradient(to top, rgba(0, 0, 0, 0.62), rgba(0, 0, 0, 0) 45%);
  pointer-events: none;
}
.play-btn {
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(8px);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.2);
  transform: scale(0.85);
  transition: transform var(--dur) var(--ease-out);
}
.card-item:hover .play-btn {
  transform: scale(1);
}
.chip-over {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--radius-xs);
  font-size: 11px;
  background: rgba(0, 0, 0, 0.72);
}
.star-btn,
.select-dot {
  color: white;
  background: rgba(0, 0, 0, 0.6);
}
.star-btn {
  transition-property: opacity, transform;
}
/* No blur on what every card carries: a page of cards was a hundred blurred
   layers to composite on each scroll frame. Only the play button, on the one
   card under the pointer, keeps it. The app has none at all, nor has a desktop
   with frosted glass switched off: nearly solid. Before the states below, which still win. */
:is(.ph-android, [data-glass='off']) .play-btn,
:is(.ph-android, [data-glass='off']) .star-btn,
:is(.ph-android, [data-glass='off']) .select-dot {
  background: rgba(0, 0, 0, 0.8);
}
:is(.ph-android, [data-glass='off']) .chip-over {
  background: rgba(0, 0, 0, 0.85);
}
.star-btn:hover {
  background: rgba(0, 0, 0, 0.78);
}
.star-btn.is-on {
  color: #fbbf24;
}
.select-dot {
  box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.7);
}
.select-dot > span {
  opacity: 0;
  transform: scale(0.6);
  transition: transform var(--dur-fast) var(--ease-spring);
}
.select-dot.is-on {
  background: var(--accent);
  color: var(--accent-contrast);
  box-shadow: none;
}
.select-dot.is-on > span {
  opacity: 1;
  transform: scale(1);
}
/* Selecting: a tap anywhere on a card or row picks it or lets it go. Nothing
   on it goes off by mistake, and what only shows on hover stays away. */
.is-selecting .card-item button,
.is-selecting .list-row button,
.is-selecting .scrub {
  pointer-events: none;
}
.is-selecting .hover-play,
.is-selecting .star-btn:not(.is-on),
.is-selecting .col-actions button:not(.text-warn) {
  opacity: 0 !important;
}

/* ── List ─────────────────────────────────────────────────────────────────── */
.lib-body {
  container-type: inline-size;
}
.list-cols {
  display: grid;
  grid-template-columns: 28px 64px minmax(0, 1fr) 56px 156px 56px 64px 92px;
  column-gap: 12px;
}
/* The number, the tick box and the now-playing bars share the one spot, level
   with the middle of the picture. */
.col-index {
  display: grid;
  align-items: center;
  justify-items: end;
}
.col-index > * {
  grid-area: 1 / 1;
}
@container (max-width: 820px) {
  .col-date {
    display: none;
  }
}
/* A phone: the picture, the name (with what's under it) and the length; the rest is a long press away. */
.list-cols.phone-cols {
  grid-template-columns: 56px minmax(0, 1fr) auto;
  column-gap: 10px;
}
.phone-cols > .col-index,
.phone-cols > .col-script,
.phone-cols > .col-size,
.phone-cols > .col-date,
.phone-cols > .col-actions {
  display: none;
}
.sort-head {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  text-align: left;
  text-transform: inherit;
  letter-spacing: inherit;
}
.sort-head:hover {
  color: var(--text);
}
.list-row {
  transition: background-color var(--dur-fast);
}
.list-row:hover {
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.list-row.is-current {
  background: var(--accent-soft);
}
.list-row.is-selected {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}
.select-box {
  margin-left: auto;
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
}
.select-box > span {
  opacity: 0;
}
.select-box.is-on {
  background: var(--accent);
  color: var(--accent-contrast);
  box-shadow: none;
}
.select-box.is-on > span {
  opacity: 1;
}
.list-tick {
  color: var(--accent-contrast);
  background: color-mix(in srgb, var(--accent) 70%, transparent);
}
</style>
