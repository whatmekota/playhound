<script setup lang="ts">
import type { FloatingId, InspectorId, ViewDef } from '~/lib/views'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiChip from '~/components/ui/UiChip.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import { useAnyDevice } from '~/composables/useAnyDevice'
import { useAutoDirector } from '~/composables/useAutoDirector'
import { useRemoteStatus } from '~/composables/useRemoteStatus'
import { useRules } from '~/composables/useRules'
import { useXrServer } from '~/composables/useXrHost'
import { offeredHere } from '~/lib/android/features'
import { INSPECTOR_GROUPS, isFloatingId, pluginFloatingId } from '~/lib/views'
import { useAudioStore } from '~/stores/audio'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useHypnoStore } from '~/stores/hypnoStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useProgrammeStore } from '~/stores/programmeStore'
import { useQueueStore } from '~/stores/queueStore'
import { useRecordingStore } from '~/stores/recordingStore'
import { remoteEnabled } from '~/stores/remoteStore'
import { useUiStore } from '~/stores/uiStore'

const ui = useUiStore()
const anyDevice = useAnyDevice()
const motion = useMotionStore()
const audio = useAudioStore()
const queue = useQueueStore()
const programme = useProgrammeStore()
const pluginStore = usePluginStore()
const hotkeys = useHotkeyStore()
const hypno = useHypnoStore()
const recorder = useRecordingStore()
const rules = useRules()
const director = useAutoDirector()
const remote = useRemoteStatus()
const xr = useXrServer()
/** A plugin's own status (ui.status), as a dot on its button. */
const NOTE_DOT = { ok: 'bg-ok', warn: 'bg-warn', error: 'bg-danger', busy: 'bg-accent', neutral: 'bg-fg-faint' } as const

type RailItem = ViewDef<InspectorId | FloatingId> & { svg?: string }

/**
 * Plugins' floating windows (API 15), as buttons after Kerfus, under each
 * plugin's name and with its icon: the same place as playhound's own windows.
 */
const pluginWindows = computed<RailItem[]>(() => pluginStore.floatings.map(p => ({
  id: pluginFloatingId(p.manifest.id),
  kind: 'floating',
  label: p.manifest.name,
  icon: 'i-carbon-application',
  hint: p.floating?.title || p.manifest.name,
  svg: p.floating?.icon,
})))

/** Everything the rail can show: the built-in panels and windows, with plugins' windows after Kerfus. */
const allGroups = computed(() => INSPECTOR_GROUPS
  .map(g => ({
    ...g,
    items: g.items
      .filter(i => i.id !== 'plugins' && offeredHere(i.id))
      .flatMap((i): RailItem[] => (i.id === 'kerfus' ? [i, ...pluginWindows.value] : [i])),
  }))
  .filter(g => g.items.length))

/**
 * What it does show: without the ones hidden in "Customise", except one that
 * is open now (opened from the palette or by its key), which stays in sight
 * until it is closed. Plugins' panels get a button each, below (see the template).
 */
const groups = computed(() => allGroups.value
  .map(g => ({ ...g, items: g.items.filter(i => !ui.railHidden.includes(i.id) || isOn(i.id)) }))
  .filter(g => g.items.length))
const hiddenCount = computed(() => allGroups.value.reduce((n, g) => n + g.items.filter(i => ui.railHidden.includes(i.id)).length, 0))

const showsPlugin = (id: string) => (ui.inspector === 'plugins' || ui.pinned === 'plugins') && pluginStore.shownPanel?.manifest.id === id
function openPlugin(id: string) {
  if (ui.inspector === 'plugins' && pluginStore.shownPanel?.manifest.id === id) {
    ui.closeInspector('plugins')
    return
  }
  pluginStore.activePanel = id
  ui.openInspector('plugins')
}

function isOn(id: InspectorId | FloatingId) {
  return isFloatingId(id) ? ui.isFloatingOpen(id) : ui.inspector === id || ui.pinned === id
}

function click(id: InspectorId | FloatingId) {
  if (isFloatingId(id))
    ui.toggleFloating(id)
  else
    ui.toggleInspector(id)
}

function pin(id: InspectorId | FloatingId) {
  if (!isFloatingId(id))
    ui.togglePin(id)
}

/** Small live indicators on rail icons, so state is visible with the drawer shut. */
type Tone = 'ok' | 'info' | 'accent' | 'danger'
const TONE: Record<Tone, string> = { ok: 'bg-ok', info: 'bg-info', accent: 'bg-accent', danger: 'bg-danger' }
const status = computed<Partial<Record<string, Tone | null>>>(() => ({
  device: anyDevice.value ? 'ok' : null,
  // Recording what the device does shows first: it is the one to remember to stop.
  motion: recorder.recording ? 'danger' : motion.running ? 'ok' : null,
  binaural: audio.isPlaying.value ? 'info' : null,
  programme: programme.status === 'running' || programme.status === 'stopping' ? 'accent' : programme.status === 'paused' ? 'info' : null,
  rules: rules.config.value.enabled && rules.config.value.rules.some(r => r.enabled) ? 'ok' : null,
  hypno: hypno.enabled ? 'accent' : null,
  director: director.enabled.value ? 'ok' : null,
  remote: remoteEnabled.value && remote.peers.value.remotes > 0 ? 'ok' : null,
  headset: (xr.state.value?.headsets ?? 0) > 0 ? 'ok' : null,
}))

/** A rule fired just now: its dot rings once. */
const ruleRing = ref(0)
let ruleRingTimer: ReturnType<typeof setTimeout> | undefined
watch(rules.firedCount, (n) => {
  ruleRing.value = n
  clearTimeout(ruleRingTimer)
  ruleRingTimer = setTimeout(() => (ruleRing.value = 0), 1000)
})
onBeforeUnmount(() => clearTimeout(ruleRingTimer))

const upcomingCount = computed(() => queue.upcoming.length)

// A short window does not fit every button: the rail scrolls, and fades at
// the edge that has more beyond it.
const scroller = ref<HTMLElement | null>(null)
const more = ref({ up: false, down: false })
function measure() {
  const el = scroller.value
  if (!el)
    return
  const up = el.scrollTop > 2
  const down = el.scrollTop + el.clientHeight < el.scrollHeight - 2
  if (up !== more.value.up || down !== more.value.down)
    more.value = { up, down }
}
let ro: ResizeObserver | null = null
onMounted(() => {
  const el = scroller.value
  if (!el)
    return
  // The rail's own height (the window), and its content's (plugins' buttons come and go).
  ro = new ResizeObserver(measure)
  ro.observe(el)
  if (el.firstElementChild)
    ro.observe(el.firstElementChild)
  measure()
})
onBeforeUnmount(() => ro?.disconnect())
</script>

<template>
  <nav
    class="border-l border-edge bg-surface-900 flex shrink-0 flex-col w-[var(--rail-w)] select-none relative z-20"
    aria-label="Tools"
  >
    <div
      ref="scroller"
      class="rail-scroll scroll-y flex-1 overflow-x-hidden"
      :class="{ 'more-up': more.up, 'more-down': more.down }"
      @scroll.passive="measure"
    >
      <div class="py-2 flex flex-col gap-0.5 items-center">
        <template v-for="(group, gi) in groups" :key="group.id">
          <div v-if="gi > 0" class="my-1.5 bg-edge-strong shrink-0 h-px w-5" role="separator" />
          <button
            v-for="item in group.items"
            :key="item.id"
            v-tip="{ text: item.label + (item.kind === 'inspector' ? ' · middle-click to pin' : ''), kbd: item.hotkey && hotkeys.tip(item.hotkey), placement: 'left' }"
            type="button"
            class="group focusable rounded-[var(--radius-md)] flex shrink-0 h-9 w-9 transition-colors items-center justify-center relative"
            :class="isOn(item.id)
              ? 'text-accent-300 bg-accent-soft'
              : 'text-fg-muted hover:text-fg hover:bg-fg/6'"
            :aria-label="item.label"
            :aria-pressed="isOn(item.id)"
            @click="click(item.id)"
            @click.middle.prevent="pin(item.id)"
            @auxclick.prevent
          >
            <span v-if="item.svg" class="plugin-icon text-[17px] transition-transform duration-200 group-active:scale-90" v-html="item.svg" />
            <span v-else :class="item.icon" class="text-[17px] transition-transform duration-200 group-active:scale-90" />
            <!-- active edge marker -->
            <span
              class="rounded-full bg-accent w-[3px] transition-all ease-[var(--ease-out)] right-[-5px] absolute duration-300"
              :class="ui.inspector === item.id ? 'h-4 opacity-100' : 'h-0 opacity-0'"
            />
            <!-- pinned -->
            <span
              v-if="ui.pinned === item.id"
              class="i-carbon-pin-filled text-[9px] text-accent-300 left-0.5 top-0.5 absolute"
            />
            <!-- live status -->
            <span
              v-if="status[item.id]"
              class="border-2 border-surface-900 rounded-full h-2.5 w-2.5 right-1 top-1 absolute"
              :class="TONE[status[item.id]!]"
            />
            <span
              v-if="item.id === 'rules' && ruleRing"
              :key="ruleRing"
              class="rounded-full bg-ok h-2.5 w-2.5 pointer-events-none right-1 top-1 absolute animate-ping"
            />
            <span
              v-if="item.id === 'queue' && upcomingCount > 0"
              class="text-[9px] text-fg font-semibold num px-1 rounded-full bg-surface-600 center h-3.5 min-w-3.5 right-0 top-0 absolute"
            >{{ upcomingCount > 99 ? '99+' : upcomingCount }}</span>
          </button>
        </template>

        <!-- A button per plugin with a panel, with the plugin's own icon -->
        <template v-if="pluginStore.panels.length">
          <div class="my-1.5 bg-edge-strong shrink-0 h-px w-5" role="separator" />
          <button
            v-for="p in pluginStore.panels"
            :key="p.manifest.id"
            v-tip="{ text: p.note ? `${p.panel?.title || p.manifest.name}: ${p.note.text}` : p.panel?.title || p.manifest.name, placement: 'left' }"
            type="button"
            class="group focusable rounded-[var(--radius-md)] flex shrink-0 h-9 w-9 transition-colors items-center justify-center relative"
            :class="showsPlugin(p.manifest.id) ? 'text-accent-300 bg-accent-soft' : 'text-fg-muted hover:text-fg hover:bg-fg/6'"
            :aria-label="p.panel?.title || p.manifest.name"
            :aria-pressed="showsPlugin(p.manifest.id)"
            @click="openPlugin(p.manifest.id)"
          >
            <span v-if="p.panel?.icon" class="plugin-icon text-[17px] transition-transform duration-200 group-active:scale-90" v-html="p.panel.icon" />
            <span v-else class="i-carbon-application text-[17px] transition-transform duration-200 group-active:scale-90" />
            <!-- What the plugin says about itself (ui.status) -->
            <span
              v-if="p.note && (p.note.tone ?? 'neutral') !== 'neutral'"
              class="rounded-full h-2 w-2 ring-2 ring-surface-900 bottom-1 right-1 absolute"
              :class="[NOTE_DOT[p.note.tone ?? 'neutral'], p.note.tone === 'busy' && 'animate-pulse']"
            />
            <span
              class="rounded-full bg-accent w-[3px] transition-all ease-[var(--ease-out)] right-[-5px] absolute duration-300"
              :class="ui.inspector === 'plugins' && showsPlugin(p.manifest.id) ? 'h-4 opacity-100' : 'h-0 opacity-0'"
            />
          </button>
        </template>
      </div>
    </div>

    <!-- Which panels the rail shows -->
    <div class="py-1.5 border-t border-edge flex shrink-0 justify-center">
      <UiPopover placement="left" align="end" width="260px">
        <template #trigger="{ toggle, open }">
          <button
            v-tip="{ text: hiddenCount ? `Customise · ${hiddenCount} hidden` : 'Customise', placement: 'left' }"
            type="button"
            class="focusable rounded-[var(--radius-md)] flex shrink-0 h-8 w-9 transition-colors items-center justify-center"
            :class="open ? 'text-accent-300 bg-accent-soft' : 'text-fg-faint hover:text-fg hover:bg-fg/6'"
            aria-label="Customise the tools rail"
            :aria-expanded="open"
            @click="toggle"
          >
            <span class="i-carbon-settings-adjust text-[15px]" />
          </button>
        </template>
        <div class="flex flex-col gap-2.5">
          <div>
            <p class="text-[13px] text-fg font-medium m-0">
              Tools on the rail
            </p>
            <p class="hint m-0 mt-0.5">
              Hidden ones stay in the command palette, and show here while open.
            </p>
          </div>
          <div class="scroll-y flex flex-col gap-2.5 max-h-[55vh]">
            <div v-for="g in allGroups" :key="g.id" class="flex flex-wrap gap-1.5">
              <UiChip
                v-for="item in g.items"
                :key="item.id"
                size="sm"
                :icon="item.svg ? undefined : item.icon"
                :active="!ui.railHidden.includes(item.id)"
                @click="ui.setRailHidden(item.id, !ui.railHidden.includes(item.id))"
              >
                {{ item.label }}
              </UiChip>
            </div>
          </div>
          <button
            v-if="hiddenCount"
            type="button"
            class="text-[12px] text-accent-300 focusable self-start hover:underline"
            @click="ui.railHidden = []"
          >
            Show all
          </button>
        </div>
      </UiPopover>
    </div>
  </nav>
</template>

<style scoped>
.rail-scroll {
  --fade-up: 0px;
  --fade-down: 0px;
  scrollbar-width: none;
  mask-image: linear-gradient(
    to bottom,
    transparent,
    #000 var(--fade-up),
    #000 calc(100% - var(--fade-down)),
    transparent
  );
}
.rail-scroll::-webkit-scrollbar {
  display: none;
}
.rail-scroll.more-up {
  --fade-up: 28px;
}
.rail-scroll.more-down {
  --fade-down: 28px;
}
</style>
