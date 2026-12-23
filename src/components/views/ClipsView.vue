<script setup lang="ts">
import type { Directive } from 'vue'
import type { MenuItem } from '~/components/ui/menu'
import type { Clip, ClipList } from '~/lib/clips'
import type { VideoEntry } from '~/stores/libraryStore'
import { refDebounced } from '@vueuse/core'
import { computed, nextTick, onActivated, onDeactivated, ref, watch } from 'vue'
import AddClipsModal from '~/components/clips/AddClipsModal.vue'
import ClipThumb from '~/components/clips/ClipThumb.vue'
import Equaliser from '~/components/library/Equaliser.vue'
import { showInFolderItem } from '~/components/library/useEntryActions'
import { showInLibrary } from '~/components/library/useLibraryTags'
import UiButton from '~/components/ui/UiButton.vue'
import UiContextMenu from '~/components/ui/UiContextMenu.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiMenu from '~/components/ui/UiMenu.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import { deleteClip, isLoopingClip } from '~/composables/useClips'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { toast } from '~/composables/useToast'
import { useAndroidBack } from '~/lib/android/back'
import { clipLength, clipMatches, rangeLabel, uniqueName, videoTitle } from '~/lib/clips'
import { plural } from '~/lib/entryInfo'
import { clipFrameKey, clipFrames, ensureClipFrame } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { useClipRunStore } from '~/stores/clipRunStore'
import { useClipStore } from '~/stores/clipStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * Clips: A–B loops kept for later, from any video, and lists of them that
 * play one after another (a compilation without cutting a file). Laid out
 * like Playlists: the lists on the left, the one picked on the right; on a
 * phone the lists fill the screen and one opens over them.
 */
defineOptions({ name: 'ClipsView' })

const hotkeys = useHotkeyStore()
const clipStore = useClipStore()
const clipRun = useClipRunStore()
const library = useLibraryStore()
const player = usePlayerStore()
const ui = useUiStore()
const compact = useCompactLayout()

// ─── Selection ────────────────────────────────────────────────────────────────
/** The list shown, or null for all clips. */
const sel = computed({
  get: () => clipRun.prefs.list,
  set: (list: string | null) => (clipRun.prefs = { ...clipRun.prefs, list }),
})
const activeList = computed<ClipList | null>(() => (sel.value ? clipStore.lists.find(l => l.id === sel.value) ?? null : null))
// A deleted list (or one an import took away) falls back to all clips.
watch(activeList, (l) => {
  if (!l && sel.value)
    sel.value = null
}, { immediate: true })

const title = computed(() => activeList.value?.name ?? 'All clips')

const renaming = ref(false)
const renameVal = ref('')
const renameEl = ref<HTMLInputElement | null>(null)

/** Search by a clip's name, its video's or its range. */
const search = ref('')
const query = refDebounced(search, 120)
const filtering = computed(() => !!query.value.trim())

function select(id: string | null) {
  if (sel.value !== id) {
    renaming.value = false
    search.value = ''
  }
  sel.value = id
}

// On a phone the lists fill the screen and the one picked opens over them,
// with a Back button (and the phone's Back).
const detailOpen = ref(false)
function show(id: string | null) {
  select(id)
  detailOpen.value = true
}
const shown = ref(true)
onActivated(() => (shown.value = true))
onDeactivated(() => (shown.value = false))
useAndroidBack(() => compact.value && detailOpen.value && shown.value, () => (detailOpen.value = false))

// ─── Rows ─────────────────────────────────────────────────────────────────────
interface Row {
  clip: Clip
  /** Place in the list (or among all clips), for reordering. */
  index: number
  entry: VideoEntry | null
}

const allRows = computed<Row[]>(() => {
  const ids = activeList.value ? activeList.value.clipIds : clipStore.newestFirst.map(c => c.id)
  return ids.flatMap((id, index) => {
    const clip = clipStore.byId.get(id)
    return clip ? [{ clip, index, entry: clipRun.entryOf(clip) }] : []
  })
})
const rows = computed(() => (filtering.value ? allRows.value.filter(r => clipMatches(r.clip, query.value)) : allRows.value))
const playable = computed(() => rows.value.filter(r => r.entry))
const missingCount = computed(() => allRows.value.filter(r => !r.entry).length)
const totalSecs = computed(() => playable.value.reduce((s, r) => s + clipLength(r.clip), 0))

/** The clip playing: in a run, or one on repeat. */
function isCurrent(c: Clip) {
  return clipRun.currentId === c.id || (!clipRun.active && isLoopingClip(c))
}

// ─── Pictures ─────────────────────────────────────────────────────────────────
function frameOf(c: Clip | undefined): string | null {
  if (!c)
    return null
  return clipFrames.get(clipFrameKey(c)) ?? clipRun.entryOf(c)?.thumbnailUrl ?? null
}

/** Up to four pictures for the header's cover. */
const cover = computed(() => playable.value.slice(0, 4).map(r => frameOf(r.clip)).filter((u): u is string => !!u))
/** Each list's first clip's picture, for the side list. */
function listCover(l: ClipList) {
  return frameOf(clipStore.byId.get(l.clipIds[0] ?? ''))
}
// Side-list covers whose rows nobody has scrolled to yet.
watch(() => clipStore.lists.map(l => l.clipIds[0]), (firsts) => {
  for (const id of firsts) {
    const c = id ? clipStore.byId.get(id) : undefined
    const entry = c ? clipRun.entryOf(c) : null
    if (c && entry && entry.kind !== 'audio' && !entry.remote)
      void ensureClipFrame(entry, c)
  }
}, { immediate: true })

// ─── Playing ──────────────────────────────────────────────────────────────────
function playRow(row: Row) {
  if (!row.entry) {
    toast.warn('That video is not in the library', { detail: row.clip.videoName, key: 'clip-missing' })
    return
  }
  void clipRun.playOne(row.clip)
}

/** Play what is shown (all of it, or what the search found), one after another. */
function playAll(shuffle: boolean, first?: string) {
  const ids = rows.value.map(r => r.clip.id)
  void clipRun.start(ids, {
    label: filtering.value ? `${title.value} · “${query.value.trim()}”` : title.value,
    listId: activeList.value?.id ?? null,
    first,
    shuffle,
  })
}

// ─── Clips: rename, delete, lists ─────────────────────────────────────────────
const renamingId = ref<string | null>(null)
const renameClipVal = ref('')
const vFocus: Directive<HTMLInputElement> = {
  mounted: (el) => {
    el.focus()
    el.select()
  },
}

function startClipRename(c: Clip) {
  renamingId.value = c.id
  renameClipVal.value = c.label
}

function commitClipRename() {
  const id = renamingId.value
  if (!id)
    return
  clipStore.rename(id, renameClipVal.value)
  renamingId.value = null
}

function removeFromList(row: Row) {
  const l = activeList.value
  if (!l)
    return
  const { clip, index } = row
  clipStore.removeFromList(l.id, clip.id)
  toast('Removed from the list', {
    detail: clip.label,
    icon: 'i-carbon-subtract-alt',
    key: 'clip-list',
    action: {
      label: 'Undo',
      run: () => {
        if (clipStore.addToList(l.id, [clip.id]))
          clipStore.moveInList(l.id, l.clipIds.length - 1, Math.min(index, l.clipIds.length - 1))
      },
    },
  })
}

function toggleInList(l: ClipList, c: Clip) {
  if (clipStore.isInList(l.id, c.id)) {
    clipStore.removeFromList(l.id, c.id)
    toast(`Removed from ${l.name}`, { detail: c.label, icon: 'i-carbon-subtract-alt', key: 'clip-list' })
  }
  else {
    clipStore.addToList(l.id, [c.id])
    toast(`Added to ${l.name}`, { detail: c.label, icon: 'i-carbon-cut', key: 'clip-list', action: { label: 'Open', run: () => show(l.id) } })
  }
}

function newListWith(ids: string[]) {
  const l = clipStore.createList(uniqueName('New list', clipStore.lists.map(x => x.name)), ids)
  toast.success(ids.length ? `Added to ${l.name}` : `Made ${l.name}`, {
    detail: ids.length ? plural(ids.length, 'clip') : undefined,
    icon: 'i-carbon-cut',
    key: 'clip-list',
    action: {
      label: 'Rename',
      run: () => {
        show(l.id)
        startRename()
      },
    },
  })
  return l
}

/** "Add to list" items for one clip: each list (ticked when it is in), and a new one. */
function addToListItems(c: Clip): MenuItem[] {
  return [
    { heading: true, label: 'Add to list' },
    ...clipStore.lists.map<MenuItem>(l => ({ label: l.name, icon: 'i-carbon-list', checked: l.clipIds.includes(c.id), run: () => toggleInList(l, c) })),
    { label: 'New list', icon: 'i-carbon-add', run: () => void newListWith([c.id]) },
  ]
}

function moveItems(row: Row): MenuItem[] {
  const l = activeList.value
  if (!l || filtering.value)
    return []
  const last = l.clipIds.length - 1
  return [
    { label: 'Move up', icon: 'i-carbon-arrow-up', disabled: row.index === 0, run: () => clipStore.moveInList(l.id, row.index, row.index - 1) },
    { label: 'Move down', icon: 'i-carbon-arrow-down', disabled: row.index === last, run: () => clipStore.moveInList(l.id, row.index, row.index + 1) },
    { label: 'Move to top', icon: 'i-carbon-up-to-top', disabled: row.index === 0, run: () => clipStore.moveInList(l.id, row.index, 0) },
    { label: 'Move to bottom', icon: 'i-carbon-down-to-bottom', disabled: row.index === last, run: () => clipStore.moveInList(l.id, row.index, last) },
  ]
}

function rowItems(row: Row): MenuItem[] {
  const c = row.clip
  const items: MenuItem[] = [
    { label: 'Play on repeat', icon: 'i-carbon-play-filled-alt', disabled: !row.entry, run: () => playRow(row) },
    { label: activeList.value ? 'Play the list from here' : 'Play all from here', icon: 'i-carbon-skip-forward', disabled: !row.entry, run: () => playAll(false, c.id) },
    { label: 'Rename', icon: 'i-carbon-edit', run: () => startClipRename(c) },
    { separator: true },
    ...addToListItems(c),
  ]
  const moves = moveItems(row)
  if (moves.length)
    items.push({ separator: true }, ...moves)
  items.push(
    { separator: true },
    { label: 'Show in library', icon: 'i-carbon-video-chat', disabled: !row.entry, run: () => showInLibrary(c.videoName) },
    ...showInFolderItem(row.entry),
    { separator: true },
  )
  if (activeList.value)
    items.push({ label: 'Remove from the list', icon: 'i-carbon-subtract-alt', run: () => removeFromList(row) })
  items.push({ label: 'Delete clip', icon: 'i-carbon-trash-can', danger: true, run: () => deleteClip(c) })
  return items
}

const ctx = ref<{ x: number, y: number, items: MenuItem[] } | null>(null)

function openRowMenu(e: MouseEvent, row: Row) {
  ctx.value = { x: e.clientX, y: e.clientY, items: rowItems(row) }
}

function openAddMenu(e: MouseEvent, row: Row) {
  ctx.value = { x: e.clientX, y: e.clientY, items: addToListItems(row.clip) }
}

// ─── Lists: create, rename, delete ────────────────────────────────────────────
function newList() {
  const l = clipStore.createList(uniqueName('New list', clipStore.lists.map(x => x.name)))
  show(l.id)
  startRename()
}

function startRename() {
  if (!activeList.value)
    return
  renameVal.value = activeList.value.name
  renaming.value = true
  void nextTick(() => {
    renameEl.value?.focus()
    renameEl.value?.select()
  })
}

function commitRename() {
  if (!renaming.value)
    return
  if (activeList.value && renameVal.value.trim())
    clipStore.renameList(activeList.value.id, renameVal.value)
  renaming.value = false
}

function deleteActive() {
  const l = activeList.value
  if (!l)
    return
  detailOpen.value = false
  const removed = clipStore.deleteList(l.id)
  if (!removed)
    return
  select(null)
  toast(`Deleted ${l.name}`, {
    detail: 'Its clips are still in All clips',
    icon: 'i-carbon-trash-can',
    key: 'clip-list-delete',
    action: {
      label: 'Undo',
      run: () => {
        clipStore.restoreList(removed)
        select(removed.list.id)
      },
    },
  })
}

const addingTo = ref<ClipList | null>(null)

const detailMenu = computed<MenuItem[]>(() => {
  const items: MenuItem[] = []
  if (activeList.value) {
    items.push(
      { label: 'Add clips…', icon: 'i-carbon-add', run: () => (addingTo.value = activeList.value) },
      { label: 'Rename', icon: 'i-carbon-edit', run: startRename },
    )
  }
  items.push({
    label: filtering.value ? 'New list from these clips' : activeList.value ? 'Copy to a new list' : 'New list from all clips',
    icon: 'i-carbon-list',
    disabled: !rows.value.length,
    run: () => void newListWith(rows.value.map(r => r.clip.id)),
  })
  if (activeList.value)
    items.push({ separator: true }, { label: 'Delete list', icon: 'i-carbon-trash-can', danger: true, run: deleteActive })
  return items
})

function openListMenu(e: MouseEvent, l: ClipList) {
  select(l.id)
  void nextTick(() => (ctx.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      { label: 'Play', icon: 'i-carbon-play-filled-alt', disabled: !playable.value.length, run: () => playAll(false) },
      { label: 'Shuffle', icon: 'i-carbon-shuffle', disabled: !playable.value.length, run: () => playAll(true) },
      { separator: true },
      ...detailMenu.value,
    ],
  }))
}

// ─── Reorder (drag, in a list) ────────────────────────────────────────────────
// Rows swap live as the pointer crosses them, as in Playlists.
const canDrag = computed(() => !!activeList.value && !filtering.value && !compact.value)
const dragIndex = ref<number | null>(null)
let lastMove = 0

function onDragStart(e: DragEvent, row: Row) {
  if (!canDrag.value)
    return
  dragIndex.value = row.index
  e.dataTransfer!.effectAllowed = 'move'
  e.dataTransfer!.setData('text/plain', row.clip.label)
}

function onDragEnter(row: Row) {
  const l = activeList.value
  if (dragIndex.value === null || !l || row.index === dragIndex.value)
    return
  const now = performance.now()
  if (now - lastMove < 140)
    return
  lastMove = now
  clipStore.moveInList(l.id, dragIndex.value, row.index)
  dragIndex.value = row.index
}

function onDragEnd() {
  dragIndex.value = null
}
</script>

<template>
  <div class="bg-surface-950 flex h-full min-h-0 relative">
    <!-- ══ Side: all clips and the lists ═════════════════════════════════════ -->
    <aside class="flex flex-col" :class="compact ? 'flex-1 min-w-0' : 'border-r border-edge bg-surface-900/40 shrink-0 w-[264px]'">
      <div class="flex items-center justify-between" :class="compact ? 'pl-4 pr-3 pb-2 pt-3' : 'px-5 pb-3 pt-5'">
        <h1 class="h-view">
          Clips
        </h1>
      </div>

      <nav class="px-2.5 pb-4 scroll-y flex-1">
        <button
          type="button"
          class="side-item focusable"
          :class="{ 'is-active': !sel && !compact }"
          @click="show(null)"
        >
          <span class="side-cover is-all"><span class="i-carbon-cut text-[16px]" /></span>
          <span class="text-left flex-1 min-w-0">
            <span class="text-[13px] block truncate">All clips</span>
            <span class="text-[11.5px] text-fg-faint num block">{{ plural(clipStore.clips.length, 'clip') }}</span>
          </span>
        </button>

        <div class="pl-2.5 pr-1 pt-4 flex h-9 items-center justify-between">
          <span class="eyebrow">Clip lists</span>
          <UiIconButton icon="i-carbon-add" label="New list" :size="compact ? 'lg' : 'xs'" @click="newList" />
        </div>
        <TransitionGroup name="t-list" tag="div" class="flex flex-col gap-0.5 relative">
          <button
            v-for="l in clipStore.lists"
            :key="l.id"
            type="button"
            class="side-item focusable"
            :class="{ 'is-active': sel === l.id && !compact }"
            @click="show(l.id)"
            @dblclick="select(l.id); startRename()"
            @contextmenu.prevent="openListMenu($event, l)"
          >
            <span class="side-cover">
              <img v-if="listCover(l)" :src="listCover(l)!" alt="" class="h-full w-full object-cover">
              <span v-else class="i-carbon-list text-[15px]" />
            </span>
            <span class="text-left flex-1 min-w-0">
              <span class="text-[13px] block truncate">{{ l.name }}</span>
              <span class="text-[11.5px] text-fg-faint num block">{{ plural(l.clipIds.length, 'clip') }}</span>
            </span>
            <Equaliser v-if="clipRun.active && clipRun.listId === l.id" class="text-accent-300 shrink-0" :playing="player.isPlaying" />
          </button>
        </TransitionGroup>
        <p v-if="!clipStore.lists.length" class="hint px-2.5 py-1">
          Gather clips into a list to play them one after another, like a compilation.
        </p>
      </nav>
    </aside>

    <!-- ══ Detail ════════════════════════════════════════════════════════════ -->
    <!-- On a phone it is a page of its own: it slides in over the list, as the EroScripts and Organizer sheets do. -->
    <Transition name="t-slide-right">
      <section
        v-if="!compact || detailOpen"
        class="flex flex-1 flex-col min-w-0"
        :class="compact ? 'bg-surface-950 inset-0 absolute z-30' : ''"
      >
        <div v-if="compact" class="pl-1 pr-2 border-b border-edge flex shrink-0 gap-2 h-12 items-center">
          <UiButton size="lg" variant="ghost" icon="i-carbon-arrow-left" @click="detailOpen = false">
            Back
          </UiButton>
        </div>

        <div :key="sel ?? 'all'" class="flex flex-1 flex-col min-h-0 animate-fade-in">
          <!-- Header -->
          <!-- On a phone the buttons get a row of their own, under the cover. -->
          <header class="clips-head shrink-0" :class="compact ? 'is-compact' : ''">
            <div class="head-cover rounded-[var(--radius-lg)] shrink-0 shadow-[var(--shadow-lg)] relative overflow-hidden" :class="compact ? 'h-[88px] w-[88px]' : 'h-[132px] w-[132px]'">
              <div v-if="cover.length >= 4" class="grid grid-cols-2 grid-rows-2 h-full w-full">
                <img v-for="(src, i) in cover" :key="i" :src="src" alt="" class="h-full w-full animate-fade-in object-cover">
              </div>
              <img v-else-if="cover.length" :src="cover[0]" alt="" class="h-full w-full animate-fade-in object-cover">
              <div v-else class="cover-empty text-accent-300 center h-full w-full">
                <span :class="activeList ? 'i-carbon-list' : 'i-carbon-cut'" class="text-[44px]" />
              </div>
            </div>

            <div class="head-info min-w-0">
              <p class="eyebrow mb-1">
                {{ activeList ? 'Clip list' : 'Clips' }}
              </p>
              <input
                v-if="renaming"
                ref="renameEl"
                v-model="renameVal"
                class="text-fg leading-tight tracking-[-0.02em] font-semibold px-1.5 outline-none border border-accent/60 rounded-[var(--radius-sm)] bg-surface-900 w-full ring-3 ring-accent-soft -mx-1.5"
                :class="compact ? 'text-[20px]' : 'text-[28px]'"
                aria-label="List name"
                @keydown.enter="commitRename"
                @keydown.esc.stop="renaming = false"
                @blur="commitRename"
              >
              <h2
                v-else
                class="text-fg leading-tight tracking-[-0.02em] font-semibold truncate"
                :class="[compact ? 'text-[20px]' : 'text-[28px]', activeList ? 'cursor-text' : '']"
                @dblclick="startRename"
              >
                {{ title }}
              </h2>
              <p class="text-[12.5px] text-fg-muted mt-1.5 flex flex-wrap gap-x-2 items-center">
                <span class="num">{{ plural(playable.length, 'clip') }}</span>
                <template v-if="totalSecs > 0">
                  <span class="text-fg-faint">·</span>
                  <span class="num">{{ formatTime(totalSecs) }}</span>
                </template>
                <template v-if="missingCount">
                  <span class="text-fg-faint">·</span>
                  <span v-tip="'Their videos are not in the library folder that is open'" class="text-warn num">{{ missingCount }} missing</span>
                </template>
              </p>
            </div>
            <div class="head-actions flex gap-2 items-center">
              <UiButton variant="primary" :size="compact ? 'lg' : 'md'" :class="compact ? 'flex-1' : ''" icon="i-carbon-play-filled-alt" :disabled="!playable.length" @click="playAll(false)">
                Play
              </UiButton>
              <UiButton :size="compact ? 'lg' : 'md'" :class="compact ? 'flex-1' : ''" icon="i-carbon-shuffle" :disabled="!playable.length" @click="playAll(true)">
                Shuffle
              </UiButton>
              <UiIconButton
                icon="i-carbon-repeat"
                :label="clipRun.prefs.repeat ? 'Repeat: on — the clips start over after the last' : 'Repeat: off'"
                :size="compact ? 'lg' : 'md'"
                :active="clipRun.prefs.repeat"
                :class="clipRun.prefs.repeat ? '!text-accent-300' : ''"
                @click="clipRun.setRepeat(!clipRun.prefs.repeat)"
              />
              <UiPopover placement="bottom" align="end" flush>
                <template #trigger="{ toggle, open }">
                  <UiIconButton icon="i-carbon-overflow-menu-horizontal" label="More" :size="compact ? 'lg' : 'md'" :active="open" @click="toggle" />
                </template>
                <template #default="{ close }">
                  <div class="p-1">
                    <UiMenu :items="detailMenu" @done="close" />
                  </div>
                </template>
              </UiPopover>
            </div>
          </header>

          <!-- Clips playing one after another -->
          <Transition name="t-fade">
            <div v-if="clipRun.active" class="pb-3 shrink-0" :class="compact ? 'px-3' : 'px-6'">
              <div class="run-bar" :class="compact ? 'is-compact' : ''">
                <div class="flex flex-1 gap-3 min-w-0 items-center">
                  <span class="text-accent-300 rounded-[var(--radius-sm)] bg-accent-soft center shrink-0 h-8 w-8">
                    <Equaliser :playing="player.isPlaying && !clipRun.aside" />
                  </span>
                  <div class="flex-1 min-w-0">
                    <p class="text-[12.5px] text-fg font-medium truncate">
                      <span class="num">Clip {{ clipRun.position.at }} of {{ clipRun.position.of }}</span>
                      <span v-if="clipRun.current" class="text-fg-muted font-normal"> · {{ clipRun.current.label }}</span>
                    </p>
                    <p class="text-[11.5px] text-fg-faint truncate">
                      <template v-if="clipRun.aside">
                        Off the clip: Next carries on, Previous goes back to it
                      </template>
                      <template v-else>
                        {{ clipRun.label }}<template v-if="clipRun.current">
                          · {{ videoTitle(clipRun.current.videoName) }}
                        </template>
                      </template>
                    </p>
                  </div>
                </div>
                <div class="flex shrink-0 gap-1 items-center">
                  <UiIconButton icon="i-carbon-skip-back" label="Previous clip" :size="compact ? 'lg' : 'sm'" @click="clipRun.prev()" />
                  <UiIconButton icon="i-carbon-skip-forward" label="Next clip" :size="compact ? 'lg' : 'sm'" @click="clipRun.next()" />
                  <UiIconButton
                    icon="i-carbon-shuffle"
                    :label="clipRun.run?.shuffle ? 'Shuffle: on' : 'Shuffle: off'"
                    :size="compact ? 'lg' : 'sm'"
                    :active="!!clipRun.run?.shuffle"
                    :class="clipRun.run?.shuffle ? '!text-accent-300' : ''"
                    @click="clipRun.setShuffle(!clipRun.run?.shuffle)"
                  />
                  <UiIconButton
                    icon="i-carbon-repeat"
                    :label="clipRun.run?.repeat ? 'Repeat: on' : 'Repeat: off'"
                    :size="compact ? 'lg' : 'sm'"
                    :active="!!clipRun.run?.repeat"
                    :class="clipRun.run?.repeat ? '!text-accent-300' : ''"
                    @click="clipRun.setRepeat(!clipRun.run?.repeat)"
                  />
                  <UiButton :size="compact ? 'lg' : 'sm'" icon="i-carbon-stop-filled-alt" @click="clipRun.stop()">
                    Stop
                  </UiButton>
                </div>
              </div>
            </div>
          </Transition>

          <!-- Search, and adding to a list -->
          <div v-if="allRows.length" class="pb-3 flex shrink-0 gap-2 items-center" :class="compact ? 'px-3' : 'px-6'">
            <UiInput v-model="search" class="flex-1 max-w-[360px]" :size="compact ? 'lg' : 'sm'" icon="i-carbon-search" placeholder="Search clips or videos" clearable />
            <UiButton v-if="activeList" :size="compact ? 'lg' : 'sm'" icon="i-carbon-add" @click="addingTo = activeList">
              Add clips
            </UiButton>
          </div>

          <!-- Folder needs a click before anything can play -->
          <div v-if="library.needsReconnect && !library.hasVideos && allRows.length" class="pb-3 shrink-0" :class="compact ? 'px-3' : 'px-6'">
            <div class="text-[12.5px] px-3 py-2 border border-warn/25 rounded-[var(--radius-md)] bg-warn/10 flex gap-3 items-center">
              <span class="i-carbon-folder-off text-warn" />
              <span class="text-fg-muted flex-1">Reconnect <b class="text-fg font-medium">{{ library.savedFolderName }}</b> to play these clips.</span>
              <UiButton size="xs" variant="secondary" @click="library.reconnect()">
                Reconnect
              </UiButton>
            </div>
          </div>

          <!-- Clips -->
          <div class="scroll-y border-t border-edge flex-1" :class="compact ? 'px-2 pb-8' : 'px-6 pb-28'">
            <TransitionGroup v-if="rows.length" name="t-list" tag="div" class="pt-2 relative">
              <div
                v-for="(row, i) in rows"
                :key="row.clip.id"
                class="clip-row group focusable"
                :class="{
                  'is-missing': !row.entry,
                  'is-current': isCurrent(row.clip),
                  'is-dragging': dragIndex === row.index,
                  'is-compact': compact,
                }"
                tabindex="0"
                role="button"
                :aria-label="`Play ${row.clip.label}`"
                :draggable="canDrag"
                @click="renamingId !== row.clip.id && playRow(row)"
                @keydown.enter="renamingId !== row.clip.id && playRow(row)"
                @contextmenu.prevent="openRowMenu($event, row)"
                @dragstart="onDragStart($event, row)"
                @dragenter.prevent="onDragEnter(row)"
                @dragover.prevent
                @dragend="onDragEnd"
                @drop.prevent="onDragEnd"
              >
                <span v-if="!compact" class="text-[12px] text-fg-faint num center shrink-0 w-6">
                  <Equaliser v-if="isCurrent(row.clip)" class="text-accent-300" :playing="player.isPlaying" />
                  <template v-else>
                    <span class="group-hover:hidden">{{ i + 1 }}</span>
                    <span v-if="row.entry" class="i-carbon-play-filled-alt text-fg hidden group-hover:block" />
                    <span v-else class="i-carbon-unlink hidden group-hover:block" />
                  </template>
                </span>
                <ClipThumb :clip="row.clip" :entry="row.entry" :class="compact ? 'h-[50px] w-[88px]' : 'h-[54px] w-24'">
                  <span class="len-badge num">{{ formatTime(clipLength(row.clip)) }}</span>
                  <span v-if="compact && isCurrent(row.clip)" class="text-white bg-black/45 center inset-0 absolute">
                    <Equaliser :playing="player.isPlaying" />
                  </span>
                </ClipThumb>
                <span class="flex-1 min-w-0">
                  <input
                    v-if="renamingId === row.clip.id"
                    v-model="renameClipVal"
                    v-focus
                    class="text-[13px] text-fg px-2 outline-none border border-accent/60 rounded-[var(--radius-xs)] bg-surface-900 h-7 w-full ring-2 ring-accent-soft"
                    aria-label="Clip name"
                    @click.stop
                    @keydown.enter.stop="commitClipRename"
                    @keydown.esc.stop="renamingId = null"
                    @blur="commitClipRename"
                  >
                  <span
                    v-else
                    class="text-[13px] block truncate"
                    :class="isCurrent(row.clip) ? 'text-accent-300 font-medium' : 'text-fg'"
                    @dblclick.stop="startClipRename(row.clip)"
                  >{{ row.clip.label }}</span>
                  <span class="text-[11.5px] text-fg-faint mt-0.5 flex gap-1.5 min-w-0 items-center">
                    <span class="truncate">{{ videoTitle(row.clip.videoName) }}</span>
                    <span class="num shrink-0">· {{ rangeLabel(row.clip.start, row.clip.end) }}</span>
                  </span>
                  <span v-if="!row.entry" class="text-[11.5px] text-warn block">Not in the library</span>
                </span>
                <!-- A phone has no hover: there its menu button stays, and the rest is in that menu. -->
                <span v-if="!compact" class="reveal flex shrink-0 gap-0.5 items-center">
                  <UiIconButton icon="i-carbon-add-alt" label="Add to list" size="xs" @click.stop="openAddMenu($event, row)" />
                  <UiIconButton icon="i-carbon-edit" label="Rename" size="xs" @click.stop="startClipRename(row.clip)" />
                  <UiIconButton
                    v-if="activeList"
                    icon="i-carbon-close"
                    label="Remove from the list"
                    size="xs"
                    @click.stop="removeFromList(row)"
                  />
                  <UiIconButton v-else icon="i-carbon-trash-can" label="Delete clip" size="xs" @click.stop="deleteClip(row.clip)" />
                  <UiIconButton icon="i-carbon-overflow-menu-vertical" label="More" size="xs" @click.stop="openRowMenu($event, row)" />
                </span>
                <UiIconButton v-else icon="i-carbon-overflow-menu-vertical" label="More" size="lg" @click.stop="openRowMenu($event, row)" />
                <span v-if="canDrag" class="i-carbon-draggable text-[14px] text-fg-faint opacity-0 shrink-0 cursor-grab transition-opacity group-hover:opacity-100" />
              </div>
            </TransitionGroup>

            <!-- Empty states -->
            <UiEmpty
              v-else-if="filtering"
              icon="i-carbon-search"
              title="Nothing matches"
              :description="`No clip or video here goes by “${query.trim()}”.`"
            />
            <UiEmpty
              v-else-if="!clipStore.clips.length"
              icon="i-carbon-cut"
              title="No clips yet"
              :description="compact
                ? 'A clip is an A–B loop kept for later. In the player, set A and B (under ⋯), then tap Save as clip.'
                : `A clip is an A–B loop kept for later. In the player, set A and B with the A–B button, then Save as clip${hotkeys.say('save-clip') ? ` (or press ${hotkeys.say('save-clip')})` : ''}.`"
            >
              <UiButton v-if="player.videoUrl" icon="i-carbon-play-filled-alt" @click="ui.openView('player')">
                Go to the player
              </UiButton>
              <UiButton v-else icon="i-carbon-video-chat" @click="ui.openView('library')">
                Browse library
              </UiButton>
            </UiEmpty>
            <UiEmpty
              v-else-if="activeList"
              icon="i-carbon-list"
              title="This list is empty"
              description="Add clips to play them one after another, in the order you put them in."
            >
              <UiButton variant="primary" icon="i-carbon-add" @click="addingTo = activeList">
                Add clips
              </UiButton>
            </UiEmpty>
          </div>
        </div>
      </section>
    </Transition>

    <UiContextMenu v-model="ctx" />
    <AddClipsModal v-model="addingTo" />
  </div>
</template>

<style scoped>
.side-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  color: var(--text-muted);
  transition:
    background-color var(--dur-fast),
    color var(--dur-fast);
}
.side-item:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.side-item.is-active {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 9%, transparent);
}
.side-cover {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-800);
  color: var(--text-faint);
}
.side-cover.is-all {
  color: var(--accent-contrast);
  background: linear-gradient(135deg, var(--accent), var(--accent-strong));
}
.clips-head {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  grid-template-rows: 1fr auto;
  grid-template-areas:
    'cover info'
    'cover actions';
  column-gap: 20px;
  padding: 24px 24px 16px;
}
.clips-head.is-compact {
  grid-template-rows: auto auto;
  grid-template-areas:
    'cover info'
    'actions actions';
  column-gap: 16px;
  padding: 16px 16px 12px;
}
.head-cover {
  grid-area: cover;
}
.head-info {
  grid-area: info;
  align-self: end;
}
.is-compact .head-info {
  align-self: center;
}
.head-actions {
  grid-area: actions;
  margin-top: 14px;
}
.cover-empty {
  background:
    radial-gradient(120% 120% at 0% 0%, var(--accent-soft), transparent 60%),
    linear-gradient(135deg, var(--bg-800), var(--bg-700));
}

.run-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 8px 8px 10px;
  border-radius: var(--radius-md);
  background: var(--bg-850);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 30%, var(--border));
}
.run-bar.is-compact {
  flex-wrap: wrap;
  row-gap: 6px;
}
.run-bar.is-compact > :last-child {
  width: 100%;
  justify-content: space-between;
}

.clip-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 66px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition:
    background-color var(--dur-fast),
    opacity var(--dur-fast);
}
.clip-row.is-compact {
  gap: 10px;
  padding: 6px 4px 6px 6px;
}
.clip-row:hover {
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.clip-row.is-current {
  background: var(--accent-soft);
}
.clip-row.is-missing {
  opacity: 0.5;
}
.clip-row.is-missing:hover {
  opacity: 0.8;
}
.clip-row.is-dragging {
  opacity: 0.35;
}
.len-badge {
  position: absolute;
  right: 3px;
  bottom: 3px;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 10.5px;
  line-height: 16px;
  color: #fff;
  background: rgb(0 0 0 / 0.62);
}
</style>
