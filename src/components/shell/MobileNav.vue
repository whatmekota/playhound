<script setup lang="ts">
import type { FloatingId, InspectorId, ViewId } from '~/lib/views'
import { computed, ref, watch } from 'vue'
import DownloadsIndicator from '~/components/shell/DownloadsIndicator.vue'
import MobileSheet from '~/components/shell/MobileSheet.vue'
import { usePhonePanel } from '~/composables/usePhonePanel'
import { downloads } from '~/composables/usePostDownload'
import { offeredHere } from '~/lib/android/features'
import { downloadsSummary, summaryShort, summaryText } from '~/lib/downloadJobs'
import { INSPECTOR_GROUPS, isFloatingId, pluginFloatingId, VIEW_GROUPS } from '~/lib/views'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * The phone layout's nav (useCompactLayout): a bar along the bottom with the
 * views used most, the device panel, and two sheets for everything else, in
 * place of the nav on the left and the tool rail on the right.
 *
 * Held sideways (`rail`), the same five down a narrow rail on the left, so the
 * player keeps the whole height.
 */

defineProps<{ rail?: boolean }>()
const emit = defineEmits<{ open: [] }>()
const ui = useUiStore()
const player = usePlayerStore()
const playback = usePlaybackStore()
const pluginStore = usePluginStore()

const sheet = ref<'tools' | 'more' | null>(null)
watch(() => ui.settingsOpen || ui.paletteOpen, open => open && (sheet.value = null))

/** A tool panel covers the stage on a phone: a view's tab closes it. */
function closePanels() {
  if (ui.pinned)
    ui.closeInspector(ui.pinned)
  ui.closeInspector()
}

function go(id: ViewId) {
  closePanels()
  sheet.value = null
  ui.openView(id)
}

function tool(id: InspectorId | FloatingId) {
  sheet.value = null
  if (isFloatingId(id)) {
    ui.toggleFloating(id)
    return
  }
  if (ui.pinned && ui.pinned !== id)
    ui.closeInspector(ui.pinned)
  ui.toggleInspector(id)
}

function openPluginPanel(id: string) {
  sheet.value = null
  pluginStore.activePanel = id
  ui.openInspector('plugins')
}

function openPluginPage(id: string) {
  closePanels()
  sheet.value = null
  ui.openPluginView(id)
}

const panelOpen = computed(() => ui.drawerOpen)
/** A panel over the page hides the view; one beside the video leaves the player showing. */
const beside = usePhonePanel().beside
const viewOn = (id: ViewId) => (!panelOpen.value || beside.value) && ui.view === id

const TABS: { id: ViewId, label: string, icon: string }[] = [
  { id: 'player', label: 'Player', icon: 'i-carbon-play-filled-alt' },
  { id: 'library', label: 'Library', icon: 'i-carbon-video-chat' },
]

const tools = computed(() => INSPECTOR_GROUPS
  .flatMap(g => g.items)
  .filter(i => i.id !== 'plugins' && i.id !== 'library-panel' && i.id !== 'playlists-panel' && offeredHere(i.id)))

/**
 * Plugins' panels, less those whose plugin has a page: on a phone the page
 * (under More) is the same thing, bigger, and one place for it is enough.
 */
const toolPanels = computed(() => {
  const withPage = new Set(pluginStore.pages.map(p => p.manifest.id))
  return pluginStore.panels.filter(p => !withPage.has(p.manifest.id))
})
const moreViews = computed(() => VIEW_GROUPS
  .flatMap(g => g.items)
  .filter(i => !TABS.some(t => t.id === i.id) && offeredHere(i.id)))

const actions = [
  { icon: 'i-carbon-search', label: 'Search', run: () => (ui.paletteOpen = true) },
  { icon: 'i-carbon-document-add', label: 'Open a file', run: () => emit('open') },
  { icon: 'i-carbon-shuffle', label: 'Random', run: () => playback.random() },
  { icon: 'i-carbon-settings', label: 'Settings', run: () => (ui.settingsOpen = true) },
]

/** Downloads from posts: a tile in More from the first one until the list is cleared, and a dot on More while one runs or has failed. */
const dlSummary = computed(() => downloadsSummary(downloads.values()))

function toggleSheet(which: 'tools' | 'more') {
  sheet.value = sheet.value === which ? null : which
}

const sheetOpen = computed({
  get: () => sheet.value !== null,
  set: (v: boolean) => {
    if (!v)
      sheet.value = null
  },
})
</script>

<template>
  <!-- The sheet over the stage, above the bar (beside the rail, sideways) -->
  <MobileSheet v-model:open="sheetOpen" :label="sheet === 'tools' ? 'Tools' : 'More'">
    <template v-if="sheet === 'tools'">
      <div class="mobile-grid">
        <button
          v-for="t in tools"
          :key="t.id"
          type="button"
          class="mobile-tile"
          :class="(isFloatingId(t.id) ? ui.isFloatingOpen(t.id) : ui.inspector === t.id) ? 'text-accent-300 bg-accent-soft' : ''"
          @click="tool(t.id)"
        >
          <span :class="t.icon" class="text-[22px]" />
          <span class="text-[11.5px] leading-tight">{{ t.label }}</span>
        </button>
        <button
          v-for="p in toolPanels"
          :key="p.manifest.id"
          type="button"
          class="mobile-tile"
          @click="openPluginPanel(p.manifest.id)"
        >
          <span v-if="p.panel?.icon" class="plugin-icon text-[22px]" v-html="p.panel.icon" />
          <span v-else class="i-carbon-application text-[22px]" />
          <span class="text-[11.5px] leading-tight">{{ p.panel?.title || p.manifest.name }}</span>
        </button>
        <!-- Plugins' floating windows (API 15), under each plugin's name -->
        <button
          v-for="p in pluginStore.floatings"
          :key="`w:${p.manifest.id}`"
          type="button"
          class="mobile-tile"
          :class="ui.isFloatingOpen(pluginFloatingId(p.manifest.id)) ? 'text-accent-300 bg-accent-soft' : ''"
          @click="tool(pluginFloatingId(p.manifest.id))"
        >
          <span v-if="p.floating?.icon" class="plugin-icon text-[22px]" v-html="p.floating.icon" />
          <span v-else class="i-carbon-application text-[22px]" />
          <span class="text-[11.5px] leading-tight">{{ p.manifest.name }}</span>
        </button>
      </div>
    </template>
    <template v-else>
      <div class="mobile-grid">
        <button v-for="v in moreViews" :key="v.id" type="button" class="mobile-tile" :class="viewOn(v.id) ? 'text-accent-300 bg-accent-soft' : ''" @click="go(v.id)">
          <span :class="v.icon" class="text-[22px]" />
          <span class="text-[11.5px] leading-tight">{{ v.label }}</span>
        </button>
        <button v-for="p in pluginStore.pages" :key="p.manifest.id" type="button" class="mobile-tile" @click="openPluginPage(p.manifest.id)">
          <span v-if="p.page?.icon" class="plugin-icon text-[22px]" v-html="p.page.icon" />
          <span v-else class="i-carbon-application text-[22px]" />
          <span class="text-[11.5px] leading-tight">{{ p.page?.title || p.manifest.name }}</span>
        </button>
      </div>
      <div class="my-3 divider-y" />
      <div class="mobile-grid">
        <button
          v-if="downloads.size"
          type="button"
          class="mobile-tile"
          :aria-label="`Downloads: ${summaryText(dlSummary)}`"
          data-testid="downloads-tile"
          @click="sheet = null; ui.downloadsOpen = true"
        >
          <DownloadsIndicator :size="24" />
          <span class="text-[11.5px] leading-tight">Downloads</span>
          <span v-if="summaryShort(dlSummary)" class="text-[10.5px] leading-none num -mt-0.5" :class="dlSummary.running ? 'text-fg-faint' : 'text-danger'">{{ summaryShort(dlSummary) }}</span>
        </button>
        <button v-for="a in actions" :key="a.label" type="button" class="mobile-tile" @click="sheet = null; a.run()">
          <span :class="a.icon" class="text-[22px]" />
          <span class="text-[11.5px] leading-tight">{{ a.label }}</span>
        </button>
      </div>
    </template>
  </MobileSheet>

  <nav
    class="border-edge bg-surface-900 flex shrink-0 z-[650]"
    :class="rail ? 'mobile-rail border-r flex-col' : 'mobile-nav border-t relative'"
    aria-label="Views"
  >
    <button
      v-for="t in TABS"
      :key="t.id"
      type="button"
      class="mobile-tab"
      :class="viewOn(t.id) ? 'text-accent-300' : 'text-fg-muted'"
      :aria-current="viewOn(t.id) ? 'page' : undefined"
      @click="go(t.id)"
    >
      <span :class="t.icon" class="text-[21px]" />
      <span>{{ t.label }}</span>
      <span v-if="t.id === 'player' && player.isPlaying && !viewOn('player')" class="rounded-full bg-accent h-1.5 w-1.5 right-[calc(50%-16px)] top-2 absolute" />
    </button>
    <button
      type="button"
      class="mobile-tab"
      :class="ui.inspector === 'device' ? 'text-accent-300' : 'text-fg-muted'"
      @click="tool('device')"
    >
      <span class="i-carbon-plug text-[21px]" />
      <span>Device</span>
    </button>
    <button
      type="button"
      class="mobile-tab"
      :class="sheet === 'tools' || (panelOpen && ui.inspector !== 'device') ? 'text-accent-300' : 'text-fg-muted'"
      :aria-expanded="sheet === 'tools'"
      @click="toggleSheet('tools')"
    >
      <span class="i-carbon-tool-box text-[21px]" />
      <span>Tools</span>
    </button>
    <button
      type="button"
      class="mobile-tab"
      :class="sheet === 'more' ? 'text-accent-300' : 'text-fg-muted'"
      :aria-expanded="sheet === 'more'"
      @click="toggleSheet('more')"
    >
      <span class="i-carbon-overflow-menu-horizontal text-[21px]" />
      <span>More</span>
      <span
        v-if="dlSummary.running || dlSummary.failed"
        class="rounded-full h-1.5 w-1.5 right-[calc(50%-16px)] top-2 absolute"
        :class="dlSummary.failed ? 'bg-danger' : 'bg-accent'"
      />
    </button>
  </nav>
</template>
