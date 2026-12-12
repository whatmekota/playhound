<script setup lang="ts">
import type { Directive } from 'vue'
import type { Clip } from '~/lib/clips'
import type { Bookmark, BookmarksTab } from '~/stores/bookmarkStore'
import { computed, ref } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiKbd from '~/components/ui/UiKbd.vue'
import UiPanel from '~/components/ui/UiPanel.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import { deleteClip, isLoopingClip, loadedVideoName, openClips, saveLoopAsClip, useSavedLoop } from '~/composables/useClips'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { toast } from '~/composables/useToast'
import { clipLength, rangeLabel } from '~/lib/clips'
import { isTouchOnly } from '~/lib/platform'
import { formatTime } from '~/lib/time'
import { useBookmarkStore } from '~/stores/bookmarkStore'
import { useClipRunStore } from '~/stores/clipRunStore'
import { useClipStore } from '~/stores/clipStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useUiStore } from '~/stores/uiStore'
import MarksList from './MarksList.vue'

const bookmarks = useBookmarkStore()
const player = usePlayerStore()
const playback = usePlaybackStore()
const hotkeys = useHotkeyStore()
const ui = useUiStore()

// ─── Lists ────────────────────────────────────────────────────────────────────
// This video's bookmarks and clips, or every finish or edge from the stats.
const TABS: { value: BookmarksTab, label: string }[] = [
  { value: 'bookmarks', label: 'Bookmarks' },
  { value: 'finish', label: 'Finishes' },
  { value: 'edge', label: 'Edges' },
]
const tab = computed<BookmarksTab>({
  get: () => (TABS.some(t => t.value === bookmarks.panel.tab) ? bookmarks.panel.tab : 'bookmarks'),
  set: v => (bookmarks.panel.tab = v),
})

/** Bookmarks are keyed by file name, the same key the B shortcut uses. */
const videoName = computed(() => player.videoPath?.split(/[\\/]/).pop() ?? null)
const title = computed(() => playback.currentEntry?.basename ?? videoName.value?.replace(/\.[^.]+$/, '') ?? '')
const list = computed(() => (videoName.value ? bookmarks.forVideo(videoName.value) : []))
const duration = computed(() => player.videoDuration)

/** The bookmark the playhead has most recently passed, so the list shows where you are. */
const hereId = computed(() => {
  let id: string | null = null
  for (const b of list.value) {
    if (b.time <= player.currentTime + 0.25)
      id = b.id
  }
  return id
})

// ─── Edit ─────────────────────────────────────────────────────────────────────
const editingId = ref<string | null>(null)
const editLabel = ref('')
const vFocus: Directive<HTMLInputElement> = {
  mounted: (el) => {
    el.focus()
    el.select()
  },
}

function startEdit(b: Bookmark) {
  editingId.value = b.id
  editLabel.value = b.label
}

function commitEdit() {
  const id = editingId.value
  if (!id)
    return
  if (editLabel.value.trim())
    bookmarks.rename(id, editLabel.value.trim())
  editingId.value = null
}

function addHere() {
  if (!videoName.value)
    return
  const b = bookmarks.add(videoName.value, player.currentTime)
  // From the button there is time to name it; the B key stays instant.
  startEdit(b)
}

function remove(b: Bookmark) {
  bookmarks.remove(b.id)
  toast('Bookmark removed', {
    detail: `${formatTime(b.time)} · ${b.label}`,
    icon: 'i-carbon-bookmark',
    key: 'bookmark-remove',
    action: { label: 'Undo', run: () => bookmarks.add(b.videoName, b.time, b.label) },
  })
}

function seek(b: Bookmark) {
  playback.seek(b.time)
}

const pct = (t: number) => `${duration.value > 0 ? Math.min(100, (t / duration.value) * 100) : 0}%`

// ─── Clips ────────────────────────────────────────────────────────────────────
// This video's saved A–B loops, under its bookmarks: tap one to loop it.
const clipStore = useClipStore()
const clipRun = useClipRunStore()
const compact = useCompactLayout()
const clips = computed(() => (videoName.value ? clipStore.forVideo(videoName.value) : []))
const savedLoop = useSavedLoop()
const canSaveLoop = computed(() => player.hasLoop && !!loadedVideoName() && !savedLoop.value)

const editingClipId = ref<string | null>(null)
const editClipLabel = ref('')

function startClipEdit(c: Clip) {
  editingClipId.value = c.id
  editClipLabel.value = c.label
}

function commitClipEdit() {
  const id = editingClipId.value
  if (!id)
    return
  if (editClipLabel.value.trim())
    clipStore.rename(id, editClipLabel.value.trim())
  editingClipId.value = null
}

/** Loop it; tapped again while it loops, the loop goes off. */
function loopClip(c: Clip) {
  if (isLoopingClip(c))
    player.loopEnabled = false
  else
    clipRun.loopHere(c)
}
</script>

<template>
  <div class="flex flex-col h-full min-h-0">
    <div class="px-3 pt-2 shrink-0">
      <UiSegmented v-model="tab" :options="TABS" tone="accent" block :size="compact ? 'md' : 'sm'" />
    </div>
    <MarksList v-if="tab !== 'bookmarks'" :key="tab" :kind="tab" class="flex-1 min-h-0" />
    <UiPanel v-else pad="none" class="flex-1 min-h-0">
      <template #toolbar>
        <div class="flex gap-2 items-center">
          <div class="flex-1 min-w-0">
            <p class="text-[12.5px] text-fg font-medium truncate" :title="title">
              {{ title || 'Nothing playing' }}
            </p>
            <p class="text-[11.5px] text-fg-faint num">
              {{ videoName ? `${list.length} bookmark${list.length === 1 ? '' : 's'}${clips.length ? ` · ${clips.length} clip${clips.length === 1 ? '' : 's'}` : ''}` : 'Open a video to bookmark it' }}
            </p>
          </div>
          <UiButton
            v-tip="{ text: 'Bookmark the current moment', kbd: hotkeys.tip('bookmark') }"
            variant="primary"
            icon="i-carbon-bookmark-add"
            :disabled="!videoName"
            @click="addHere"
          >
            Add <span class="num opacity-80">{{ formatTime(player.currentTime) }}</span>
          </UiButton>
        </div>

        <!-- Where they sit in the video -->
        <div v-if="videoName && duration > 0 && (list.length || clips.length)" class="py-1.5 h-5 relative">
          <div class="rounded-full bg-surface-700 h-1 inset-x-0 top-1/2 absolute -translate-y-1/2" />
          <div
            v-for="c in clips"
            :key="c.id"
            class="clip-span rounded-full h-1 pointer-events-none top-1/2 absolute -translate-y-1/2"
            :style="{ left: pct(c.start), width: `calc(${pct(c.end)} - ${pct(c.start)})` }"
          />
          <div class="rounded-full bg-fg/20 h-1 left-0 top-1/2 absolute -translate-y-1/2" :style="{ width: pct(player.currentTime) }" />
          <button
            v-for="b in list"
            :key="b.id"
            v-tip="`${formatTime(b.time)} · ${b.label}`"
            type="button"
            class="tick focusable rounded-full h-3 w-3 top-1/2 absolute"
            :class="b.id === hereId ? 'is-here' : ''"
            :style="{ left: pct(b.time) }"
            :aria-label="`Seek to ${b.label}`"
            @click="seek(b)"
          />
          <div class="rounded-full bg-fg h-3.5 w-0.5 pointer-events-none top-1/2 absolute -translate-y-1/2" :style="{ left: pct(player.currentTime) }" />
        </div>
      </template>

      <UiEmpty
        v-if="!videoName"
        icon="i-carbon-bookmark"
        title="No video loaded"
        description="Bookmarks belong to a video. Play one and mark the moments worth coming back to."
      >
        <UiButton icon="i-carbon-video-chat" @click="ui.openView('library')">
          Browse library
        </UiButton>
      </UiEmpty>

      <UiEmpty
        v-else-if="!list.length && !clips.length && !canSaveLoop"
        icon="i-carbon-bookmark-add"
        title="No bookmarks yet"
      >
        <template #description>
          <p v-if="isTouchOnly" class="text-[12.5px] text-fg-muted leading-relaxed">
            Tap Add while watching to mark the moment, then tap a bookmark to jump straight back to it.
          </p>
          <p v-else class="text-[12.5px] text-fg-muted leading-relaxed">
            <template v-if="hotkeys.say('bookmark')">
              Press <UiKbd>{{ hotkeys.say('bookmark') }}</UiKbd>
            </template>
            <template v-else>
              Click Add
            </template>
            while watching to mark the moment, then click a bookmark to jump straight back to it.
          </p>
        </template>
      </UiEmpty>

      <p v-else-if="!list.length" class="hint px-4 pt-3">
        No bookmarks yet. {{ isTouchOnly ? 'Tap Add to mark a moment.' : hotkeys.say('bookmark') ? `Press ${hotkeys.say('bookmark')} to mark a moment.` : 'Click Add to mark a moment.' }}
      </p>

      <TransitionGroup v-if="videoName && list.length" name="t-list" tag="div" class="p-2 flex flex-col relative">
        <div
          v-for="b in list"
          :key="b.id"
          class="bm-row group focusable"
          :class="b.id === hereId ? 'is-here' : ''"
          tabindex="0"
          role="button"
          @click="editingId !== b.id && seek(b)"
          @keydown.enter="editingId !== b.id && seek(b)"
        >
          <span class="time num">{{ formatTime(b.time) }}</span>
          <input
            v-if="editingId === b.id"
            v-model="editLabel"
            v-focus
            class="text-[12.5px] text-fg px-2 outline-none border border-accent/60 rounded-[var(--radius-xs)] bg-surface-900 flex-1 h-6 min-w-0 ring-2 ring-accent-soft"
            aria-label="Bookmark name"
            @click.stop
            @keydown.enter.stop="commitEdit"
            @keydown.esc.stop="editingId = null"
            @blur="commitEdit"
          >
          <span v-else class="text-[12.5px] text-fg flex-1 min-w-0 truncate" @dblclick.stop="startEdit(b)">{{ b.label }}</span>
          <span v-if="editingId !== b.id" class="opacity-0 flex shrink-0 gap-0.5 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <UiIconButton icon="i-carbon-edit" label="Rename" size="xs" @click.stop="startEdit(b)" />
            <UiIconButton icon="i-carbon-trash-can" label="Delete" size="xs" @click.stop="remove(b)" />
          </span>
        </div>
      </TransitionGroup>

      <!-- This video's clips: tap one to loop it -->
      <section v-if="videoName && (clips.length || canSaveLoop)" class="px-2 pb-3">
        <div class="pl-1.5 pr-0.5 pt-2 flex h-9 items-center justify-between">
          <span class="eyebrow">Clips</span>
          <UiButton v-if="canSaveLoop" variant="ghost" size="xs" icon="i-carbon-cut" @click="saveLoopAsClip()">
            Save the A–B loop
          </UiButton>
          <UiButton v-else variant="ghost" size="xs" icon-right="i-carbon-arrow-right" @click="openClips()">
            All clips
          </UiButton>
        </div>
        <p v-if="!clips.length" class="hint px-1.5 pb-1">
          A clip is an A–B loop kept for later. Saved, it is here and in Clips.
        </p>
        <TransitionGroup name="t-list" tag="div" class="flex flex-col relative">
          <div
            v-for="c in clips"
            :key="c.id"
            class="bm-row group focusable"
            :class="[isLoopingClip(c) ? 'is-here' : '', compact ? 'is-tall' : '']"
            tabindex="0"
            role="button"
            :aria-label="`Loop ${c.label}`"
            @click="editingClipId !== c.id && loopClip(c)"
            @keydown.enter="editingClipId !== c.id && loopClip(c)"
          >
            <span v-tip="rangeLabel(c.start, c.end)" class="time is-clip num">{{ formatTime(c.start) }}</span>
            <input
              v-if="editingClipId === c.id"
              v-model="editClipLabel"
              v-focus
              class="text-[12.5px] text-fg px-2 outline-none border border-accent/60 rounded-[var(--radius-xs)] bg-surface-900 flex-1 h-6 min-w-0 ring-2 ring-accent-soft"
              aria-label="Clip name"
              @click.stop
              @keydown.enter.stop="commitClipEdit"
              @keydown.esc.stop="editingClipId = null"
              @blur="commitClipEdit"
            >
            <span v-else class="text-[12.5px] text-fg flex-1 min-w-0 truncate" @dblclick.stop="startClipEdit(c)">{{ c.label }}</span>
            <span v-if="editingClipId !== c.id" class="text-[11.5px] text-fg-faint num shrink-0">{{ formatTime(clipLength(c)) }}</span>
            <span v-if="isLoopingClip(c) && editingClipId !== c.id" class="i-carbon-repeat text-[13px] text-accent-300 shrink-0" />
            <span v-if="editingClipId !== c.id" class="flex shrink-0 gap-0.5 transition-opacity" :class="isTouchOnly ? '' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'">
              <UiIconButton icon="i-carbon-edit" label="Rename" :size="compact ? 'lg' : 'xs'" @click.stop="startClipEdit(c)" />
              <UiIconButton icon="i-carbon-trash-can" label="Delete" :size="compact ? 'lg' : 'xs'" @click.stop="deleteClip(c)" />
            </span>
          </div>
        </TransitionGroup>
      </section>
    </UiPanel>
  </div>
</template>

<style scoped>
.bm-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 38px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background-color var(--dur-fast);
}
.bm-row:hover {
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.bm-row .time {
  flex-shrink: 0;
  min-width: 52px;
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  font-size: 11.5px;
  text-align: center;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 13%, transparent);
}
.bm-row.is-here {
  background: var(--accent-soft);
}
.bm-row.is-here .time {
  color: var(--accent-contrast);
  background: var(--accent);
}
.tick {
  transform: translate(-50%, -50%);
  background: var(--warn);
  box-shadow: 0 0 0 2px var(--bg-900);
  transition: transform var(--dur-fast) var(--ease-out);
}
.tick:hover {
  transform: translate(-50%, -50%) scale(1.35);
}
.tick.is-here {
  background: var(--accent);
}
/* A phone's finger needs more than a mouse. */
.bm-row.is-tall {
  height: 50px;
}
.bm-row .time.is-clip {
  color: var(--info);
  background: color-mix(in srgb, var(--info) 13%, transparent);
}
.bm-row.is-here .time.is-clip {
  color: var(--accent-contrast);
  background: var(--accent);
}
.clip-span {
  background: color-mix(in srgb, var(--info) 70%, transparent);
}
</style>
