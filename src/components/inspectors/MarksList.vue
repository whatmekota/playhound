<script setup lang="ts">
import type { MenuItem } from '~/components/ui/menu'
import type { MarkKind, MarkRow } from '~/lib/marks'
import type { VideoEntry } from '~/stores/libraryStore'
import { useNow } from '@vueuse/core'
import { computed, ref } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiContextMenu from '~/components/ui/UiContextMenu.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiPanel from '~/components/ui/UiPanel.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { toast } from '~/composables/useToast'
import { videoTitle } from '~/lib/clips'
import { collectMarks, MARK_LEADS, markRows, markWhen } from '~/lib/marks'
import { isTouchOnly } from '~/lib/platform'
import { vLazyThumb } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { useBookmarkStore } from '~/stores/bookmarkStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useStatsStore } from '~/stores/statsStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * Every finish (C) or every edge, across the library, newest first, from
 * the stats that already keep them (lib/marks.ts). Tap one to watch the
 * run-up to it: its video from a little before the moment.
 */
const props = defineProps<{ kind: MarkKind }>()

const stats = useStatsStore()
const library = useLibraryStore()
const bookmarks = useBookmarkStore()
const playback = usePlaybackStore()
const player = usePlayerStore()
const ui = useUiStore()
const hotkeys = useHotkeyStore()
const compact = useCompactLayout()
const now = useNow({ interval: 60_000 })

const KINDS = {
  finish: { one: 'finish', many: 'finishes', label: 'Finish', icon: 'i-carbon-rain-drop' },
  edge: { one: 'edge', many: 'edges', label: 'Edge', icon: 'i-carbon-temperature-hot' },
} as const
const k = computed(() => KINDS[props.kind])

// ─── Rows ─────────────────────────────────────────────────────────────────────
const all = computed(() => collectMarks(
  Object.entries(stats.stats).map(([videoName, s]) => ({ videoName, finishEvents: s.finishEvents, edgeEvents: s.edgeEvents })),
  props.kind,
))
const hidden = computed(() => new Set(bookmarks.hiddenMarks))
const marks = computed(() => all.value.filter(m => !hidden.value.has(m.id)))
const hiddenCount = computed(() => all.value.length - marks.value.length)

/** A heavy edger has thousands: a page at a time. */
const PAGE = 60
const shown = ref(PAGE)

const byName = computed(() => new Map(library.videos.map(v => [v.name, v])))
/** The video loaded now, by the name marks are kept under (as C and E name it). */
const loadedName = computed(() => (player.videoUrl ? player.videoPath?.split(/[\\/]/).pop() ?? null : null))
const rows = computed(() => markRows<VideoEntry>(marks.value.slice(0, shown.value), {
  entryOf: n => byName.value.get(n) ?? null,
  loaded: loadedName.value,
  lead: bookmarks.panel.lead,
}))
const missingCount = computed(() => rows.value.filter(r => r.state === 'missing').length)

const titleOf = (r: MarkRow<VideoEntry>) => r.entry?.basename ?? videoTitle(r.mark.videoName)

// ─── Lead ─────────────────────────────────────────────────────────────────────
const lead = computed({
  get: () => bookmarks.panel.lead,
  set: (v: number) => (bookmarks.panel.lead = v),
})
const LEAD_OPTIONS = MARK_LEADS.map(s => ({ value: s as number, label: s < 60 ? `${s} s` : `${s / 60} min` }))

// ─── Actions ──────────────────────────────────────────────────────────────────
async function play(r: MarkRow<VideoEntry>) {
  if (r.state === 'no-time') {
    toast(`No time was kept for this ${k.value.one}`, { detail: 'There is nowhere in the video to start from.', icon: k.value.icon, key: 'mark-play' })
    return
  }
  if (r.state === 'missing') {
    toast.warn('That video is not in the library', { detail: r.mark.videoName, icon: 'i-carbon-unlink', key: 'mark-play' })
    return
  }
  const at = r.startAt ?? 0
  if (r.entry) {
    await playback.playAt(r.entry, at)
    // Kept unsaved script edits and stayed.
    if (playback.currentEntry?.name !== r.entry.name)
      return
  }
  else {
    // Loaded but not in the library (a dropped file).
    playback.seek(at)
    playback.resume()
  }
  // On the player, a phone shows this panel under the video (beside it held
  // sideways), so the list stays to hop to the next one.
  ui.openView('player')
}

const isBookmarked = (r: MarkRow<VideoEntry>) => r.mark.at !== null && bookmarks.has(r.mark.videoName, r.mark.at)

function bookmark(r: MarkRow<VideoEntry>) {
  const m = r.mark
  if (m.at === null || isBookmarked(r))
    return
  const label = `${k.value.label} · ${new Date(m.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
  const b = bookmarks.add(m.videoName, m.at, label)
  toast('Bookmark added', {
    detail: `${titleOf(r)} · ${formatTime(m.at)}`,
    icon: 'i-carbon-bookmark',
    key: 'bookmark',
    action: { label: 'Undo', run: () => bookmarks.remove(b.id) },
  })
}

function hide(r: MarkRow<VideoEntry>) {
  const id = r.mark.id
  bookmarks.hideMark(id)
  toast(`${k.value.label} hidden`, {
    detail: 'Off this list only. Stats still count it.',
    icon: 'i-carbon-view-off',
    key: 'mark-hide',
    action: { label: 'Undo', run: () => bookmarks.unhideMark(id) },
  })
}

function showHidden() {
  bookmarks.unhideMarks(props.kind)
}

const ctx = ref<{ x: number, y: number, items: MenuItem[] } | null>(null)
function openMenu(e: MouseEvent, r: MarkRow<VideoEntry>) {
  const marked = isBookmarked(r)
  ctx.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      { label: `Play from ${LEAD_OPTIONS.find(o => o.value === lead.value)?.label ?? `${lead.value} s`} before`, icon: 'i-carbon-play-filled-alt', disabled: r.state !== 'ready', run: () => void play(r) },
      { label: marked ? 'Bookmarked' : 'Bookmark it', icon: marked ? 'i-carbon-bookmark-filled' : 'i-carbon-bookmark-add', disabled: marked || r.mark.at === null, run: () => bookmark(r) },
      { separator: true },
      { label: 'Hide from this list', icon: 'i-carbon-view-off', run: () => hide(r) },
    ],
  }
}
</script>

<template>
  <UiPanel pad="none">
    <template #toolbar>
      <div class="flex gap-2 min-h-7 items-center">
        <p class="text-[11.5px] text-fg-faint num flex-1 min-w-0 truncate">
          {{ marks.length }} {{ marks.length === 1 ? k.one : k.many }}{{ hiddenCount ? ` · ${hiddenCount} hidden` : '' }}
        </p>
        <span class="text-[11.5px] text-fg-muted shrink-0">Play from</span>
        <UiSegmented v-model="lead" v-tip="`How far before the ${k.one} playing starts`" :options="LEAD_OPTIONS" :size="compact ? 'sm' : 'xs'" />
        <span class="text-[11.5px] text-fg-muted shrink-0">before</span>
      </div>
    </template>

    <UiEmpty
      v-if="!all.length"
      :icon="k.icon"
      :title="`No ${k.many} yet`"
      :description="kind === 'finish'
        ? (isTouchOnly
          ? 'Tap I came in the player\'s controls when you finish. Each one shows up here, to watch the run-up again.'
          : `${hotkeys.say('came') ? `Press ${hotkeys.say('came')}` : 'Click I came in the player\'s controls'} when you finish. Each one shows up here, to watch the run-up again.`)
        : 'Every edge called while a video plays shows up here, to watch the run-up again.'"
    />

    <UiEmpty
      v-else-if="!marks.length"
      icon="i-carbon-view-off"
      :title="`Every ${k.one} is hidden`"
      description="Hidden ones are off this list only. Stats still count them."
    >
      <UiButton icon="i-carbon-view" @click="showHidden">
        Show them again
      </UiButton>
    </UiEmpty>

    <template v-else>
      <!-- The folder needs a click before anything can play -->
      <div v-if="library.needsReconnect && !library.hasVideos && missingCount" class="px-2 pt-2">
        <div class="text-[12.5px] px-3 py-2 border border-warn/25 rounded-[var(--radius-md)] bg-warn/10 flex gap-3 items-center">
          <span class="i-carbon-folder-off text-warn shrink-0" />
          <span class="text-fg-muted flex-1">Reconnect <b class="text-fg font-medium">{{ library.savedFolderName }}</b> to play these.</span>
          <UiButton size="xs" variant="secondary" @click="library.reconnect()">
            Reconnect
          </UiButton>
        </div>
      </div>

      <TransitionGroup name="t-list" tag="div" class="p-2 flex flex-col relative">
        <div
          v-for="r in rows"
          :key="r.mark.id"
          class="mk-row group focusable"
          :class="[`is-${kind}`, r.state !== 'ready' ? 'is-off' : '', compact ? 'is-tall' : '']"
          tabindex="0"
          role="button"
          :aria-label="r.state === 'ready' ? `Play ${titleOf(r)} from ${formatTime(r.startAt)}` : titleOf(r)"
          @click="play(r)"
          @keydown.enter="play(r)"
          @contextmenu.prevent="openMenu($event, r)"
        >
          <span v-lazy-thumb="r.entry" class="thumb rounded-[var(--radius-xs)] bg-surface-800 shrink-0 relative overflow-hidden">
            <img v-if="r.entry?.thumbnailUrl" :src="r.entry.thumbnailUrl" alt="" class="h-full w-full animate-fade-in object-cover" draggable="false">
            <span v-else-if="!r.entry" class="text-fg-faint center inset-0 absolute"><span class="i-carbon-unlink text-[14px]" /></span>
            <span v-if="r.state === 'ready'" class="text-white bg-black/40 opacity-0 center transition-opacity inset-0 absolute group-hover:opacity-100">
              <span class="i-carbon-play-filled-alt text-[14px]" />
            </span>
          </span>
          <span class="flex-1 min-w-0">
            <span class="text-[12.5px] text-fg leading-tight block truncate" :title="r.mark.videoName">{{ titleOf(r) }}</span>
            <span class="text-[11.5px] text-fg-faint mt-0.5 block truncate">{{ markWhen(r.mark.ts, now.getTime()) }}</span>
            <span v-if="r.state === 'missing'" class="text-[11.5px] text-warn block truncate">Not in the library</span>
            <span v-else-if="r.state === 'no-time'" class="text-[11.5px] text-warn block truncate">No time kept, so it can't play</span>
          </span>
          <span v-tip="r.state === 'ready' ? `Plays from ${formatTime(r.startAt)}` : undefined" class="time num">{{ formatTime(r.mark.at) }}</span>
          <!-- A phone has no hover: there one menu button stays, the rest is in the menu. -->
          <UiIconButton v-if="compact || isTouchOnly" icon="i-carbon-overflow-menu-vertical" label="More" :size="compact ? 'lg' : 'sm'" @click.stop="openMenu($event, r)" />
          <span v-else class="opacity-0 flex shrink-0 gap-0.5 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <UiIconButton
              :icon="isBookmarked(r) ? 'i-carbon-bookmark-filled' : 'i-carbon-bookmark-add'"
              :label="isBookmarked(r) ? 'Bookmarked' : 'Bookmark it'"
              size="xs"
              :disabled="isBookmarked(r) || r.mark.at === null"
              @click.stop="bookmark(r)"
            />
            <UiIconButton icon="i-carbon-view-off" label="Hide from this list" size="xs" @click.stop="hide(r)" />
          </span>
        </div>
      </TransitionGroup>

      <div v-if="marks.length > shown || hiddenCount" class="px-4 pb-4 flex flex-col gap-2 items-center">
        <UiButton v-if="marks.length > shown" variant="ghost" :size="compact ? 'lg' : 'sm'" icon="i-carbon-chevron-down" @click="shown += PAGE">
          Show more ({{ marks.length - shown }})
        </UiButton>
        <UiButton v-if="hiddenCount" variant="ghost" :size="compact ? 'md' : 'xs'" icon="i-carbon-view" @click="showHidden">
          Show {{ hiddenCount }} hidden
        </UiButton>
      </div>
    </template>

    <UiContextMenu v-model="ctx" />
  </UiPanel>
</template>

<style scoped>
.mk-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 48px;
  padding: 5px 6px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background-color var(--dur-fast);
}
.mk-row:hover {
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.mk-row .thumb {
  width: 64px;
  height: 36px;
}
/* A phone's finger needs more than a mouse. */
.mk-row.is-tall {
  min-height: 62px;
  padding: 6px 4px;
}
.mk-row.is-tall .thumb {
  width: 80px;
  height: 45px;
}
.mk-row .time {
  flex-shrink: 0;
  min-width: 48px;
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  font-size: 11.5px;
  text-align: center;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 13%, transparent);
}
.mk-row.is-edge .time {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 13%, transparent);
}
.mk-row.is-off {
  cursor: default;
}
.mk-row.is-off .thumb,
.mk-row.is-off .time {
  opacity: 0.5;
}
</style>
