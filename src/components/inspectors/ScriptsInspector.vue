<script setup lang="ts">
import type { MenuItem } from '~/components/ui/menu'
import type { ScriptFile } from '~/stores/scriptStore'
import { computed, ref, toRaw } from 'vue'
import { deleteScriptsFor } from '~/components/library/scriptDelete'
import MusicScriptCard from '~/components/player/MusicScriptCard.vue'
import ThanksCard from '~/components/thanks/ThanksCard.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { useFunscript } from '~/composables/useFunscript'
import { analyseActions, scriptAnalysisKey } from '~/composables/useScriptAnalysis'
import { useSoundtrack } from '~/composables/useSoundtrack'
import { toast } from '~/composables/useToast'
import { AXIS_PRIORITY } from '~/lib/axisMap'
import { openScriptFiles, splitPickedScripts } from '~/lib/browserApi'
import { isAndroidApp, isTouchOnly } from '~/lib/platform'
import { meanSpeedToIntensity } from '~/lib/scriptIntensity'
import { describeTweaks } from '~/lib/scriptTweaks'
import { formatTime } from '~/lib/time'
import { scriptTakesOf } from '~/stores/libraryFiles'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useScriptEditStore } from '~/stores/scriptEditStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useUiStore } from '~/stores/uiStore'
import ScriptTweaksPanel from './ScriptTweaksPanel.vue'

const scripts = useScriptStore()
const player = usePlayerStore()
const playback = usePlaybackStore()
const edit = useScriptEditStore()
const ui = useUiStore()
const library = useLibraryStore()
const compact = useCompactLayout()
const { loadScriptFiles, loading, error } = useFunscript()
const { canAnalyse: canMakeFromMusic, generatedLoaded } = useSoundtrack()

const OFFSET_LIMIT = 9999
const SPARK_BINS = 120

// Each axis gets a theme token rather than a fixed colour, so all four themes
// keep their own palette. Repeats are fine: the channel code sits next to it.
const AXIS_TONE: Record<string, string> = {
  L0: 'var(--accent)',
  L1: 'var(--info)',
  L2: 'var(--ok)',
  R0: 'var(--warn)',
  R1: 'var(--danger)',
  R2: 'var(--accent-light)',
  V0: 'var(--info)',
  A0: 'var(--warn)',
  A1: 'var(--danger)',
}
const toneOf = (channel: string) => AXIS_TONE[channel] ?? 'var(--text-muted)'

const keyOf = (s: ScriptFile) => `${s.path}\u0000${s.channel}`

// ─── Grouping ─────────────────────────────────────────────────────────────────
interface AxisGroup {
  channel: string
  label: string
  files: ScriptFile[]
  active: ScriptFile | null
}

const groups = computed<AxisGroup[]>(() => {
  const byChannel = new Map<string, ScriptFile[]>()
  for (const s of scripts.scripts) {
    const list = byChannel.get(s.channel) ?? []
    list.push(s)
    byChannel.set(s.channel, list)
  }
  const rank = (c: string) => {
    const i = AXIS_PRIORITY.indexOf(c)
    return i === -1 ? 99 : i
  }
  return [...byChannel.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([channel, files]) => ({
      channel,
      // The primary take first, then alternates by name.
      files: [...files].sort((a, b) => Number(a.isAlt) - Number(b.isAlt) || a.filename.localeCompare(b.filename, undefined, { numeric: true })),
      label: files.find(f => !f.isAlt)?.label ?? files[0].label,
      active: files.find(f => f.enabled) ?? null,
    }))
})

const activeCount = computed(() => scripts.activeScripts.length)
const videoName = computed(() => player.videoPath?.split(/[\\/]/).pop() ?? null)

// ─── Analysis ─────────────────────────────────────────────────────────────────
interface Shape {
  /** Normalised speed per bin, 0-1. */
  bins: number[]
  meanSpm: number
  intensity: number
  durationMs: number
}

// Analyses are cached by the composable, so this only does real work the first
// time a script is seen. toRaw skips the reactive proxy on a hot loop over
// possibly 100k actions.
const shapes = computed(() => {
  const out = new Map<string, Shape>()
  for (const s of scripts.scripts) {
    const actions = toRaw(s.parsed.actions)
    if (actions.length < 2)
      continue
    const a = analyseActions(actions, scriptAnalysisKey(s))
    const bins = Array.from<number>({ length: SPARK_BINS }).fill(0)
    const env = a.envelope
    for (let i = 0; i < env.length; i++) {
      const b = Math.min(SPARK_BINS - 1, Math.floor((i / env.length) * SPARK_BINS))
      if (env[i].speed > bins[b])
        bins[b] = env[i].speed
    }
    const peak = a.peakSpeed || 1
    out.set(keyOf(s), {
      bins: bins.map(v => v / peak),
      meanSpm: a.meanSpm,
      intensity: meanSpeedToIntensity(a.meanSpeed),
      durationMs: a.durationMs,
    })
  }
  return out
})

/** The timeline everything is drawn against: the video, or the script if it runs longer. */
function spanMs(s: ScriptFile) {
  return Math.max(player.videoDuration * 1000, s.parsed.duration, 1)
}

function sparkPath(s: ScriptFile): string {
  const shape = shapes.value.get(keyOf(s))
  if (!shape)
    return ''
  const w = (s.parsed.duration / spanMs(s)) * 100
  const n = shape.bins.length
  let d = `M0,24`
  shape.bins.forEach((v, i) => {
    d += ` L${((i / (n - 1)) * w).toFixed(2)},${(24 - Math.max(0.04, v) * 22).toFixed(2)}`
  })
  return `${d} L${w.toFixed(2)},24 Z`
}

// The sparkline is drawn in script time. A positive offset plays the script
// early (useVideoSync reads it at video time + offset), so map through that.
function playheadPct(s: ScriptFile) {
  return Math.min(100, ((player.currentTime * 1000 + s.offsetMs) / spanMs(s)) * 100)
}

function seekFromSpark(e: MouseEvent, s: ScriptFile) {
  if (!player.videoUrl)
    return
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
  playback.seek(Math.max(0, f * spanMs(s) - s.offsetMs) / 1000)
}

function intensityLabel(v: number) {
  return v < 0.25 ? 'Gentle' : v < 0.5 ? 'Steady' : v < 0.75 ? 'Brisk' : 'Intense'
}

function coverage(s: ScriptFile): number | null {
  if (!player.videoDuration || !s.parsed.actions.length)
    return null
  return Math.min(100, Math.round((s.parsed.duration / (player.videoDuration * 1000)) * 100))
}
const coverageTone = (pct: number) => (pct >= 90 ? 'ok' : pct >= 60 ? 'warn' : 'danger') as 'ok' | 'warn' | 'danger'

// ─── Actions ──────────────────────────────────────────────────────────────────
function pick(s: ScriptFile) {
  scripts.toggleScript(s.path, s.channel)
}

async function loadManually() {
  const { scripts: files, refused } = splitPickedScripts(await openScriptFiles())
  if (refused.length) {
    const names = refused.slice(0, 3).map(f => f.name).join(', ') + (refused.length > 3 ? ` and ${refused.length - 3} more` : '')
    toast.error(refused.length === 1 ? 'Not a funscript' : `${refused.length} files are not funscripts`, {
      detail: `${names} not loaded. Pick .funscript files.`,
      key: 'pick-scripts',
    })
  }
  if (!files.length)
    return
  const base = player.videoPath?.replace(/\.[^.]+$/, '') ?? ''
  // Refused when unsaved edits are kept; nothing to report then.
  await loadScriptFiles(files, base).catch(() => {})
}

async function unloadAll() {
  if (await edit.confirmLeave('Unloading the scripts'))
    scripts.clearScripts()
}

function editAxis(channel: string) {
  ui.openView('player')
  edit.openEditor(channel)
}

// ─── Deleting a take ──────────────────────────────────────────────────────────
// A take is a script with its own axes ("Clip (alt 2).funscript" and "Clip
// (alt 2).roll.funscript"); deleting one from any of its axes deletes them
// all, after DeleteScriptsModal shows the files (stores/libraryFiles).
const touch = computed(() => compact.value || isTouchOnly)
const ctx = ref<{ x: number, y: number, items: MenuItem[] } | null>(null)

/** The playing library video's takes, with the files deleting each would delete. */
const takes = computed(() => scriptTakesOf(playback.currentEntry))
const takeFor = (s: ScriptFile) => (s.file ? takes.value.find(t => t.files.includes(s.file!)) ?? null : null)

const takeName = (s: ScriptFile) => (s.isAlt ? (s.altName || 'Alternate') : 'Main')

/** Why this take can't be deleted from here; null when it can. */
function deleteBlock(s: ScriptFile): string | null {
  const entry = playback.currentEntry
  if (!entry)
    return 'Only the scripts of a video in your library can be deleted here'
  if (!library.canChangeFiles(entry))
    return 'playhound can\'t change the files in this video\'s folder'
  const take = takeFor(s)
  if (!take)
    return 'Loaded by hand: it isn\'t one of this video\'s own scripts'
  if (!take.own.length)
    return 'It is named after another video too, so it stays'
  return null
}
const deletable = (s: ScriptFile) => !!s.file && !deleteBlock(s)

function askDelete(s: ScriptFile) {
  const entry = playback.currentEntry
  const take = takeFor(s)
  if (entry && take)
    deleteScriptsFor.value = { entry, keys: [take.key] }
}

function openTakeMenu(e: MouseEvent, s: ScriptFile) {
  const block = s.file ? deleteBlock(s) : 'Not a file: made here or by a plugin'
  ctx.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      { label: 'Play this take', icon: 'i-carbon-play-filled-alt', disabled: s.enabled, run: () => pick(s) },
      { separator: true },
      { label: `Delete ${takeName(s)}…`, icon: 'i-carbon-trash-can', danger: true, disabled: !!block, hint: block ?? 'With its own axis files; the files are listed first', run: () => askDelete(s) },
    ],
  }
}

// ─── Offsets ──────────────────────────────────────────────────────────────────
const clampOffset = (v: number) => Math.max(-OFFSET_LIMIT, Math.min(OFFSET_LIMIT, Math.round(v)))

const anyOffset = computed(() => scripts.scripts.some(s => s.offsetMs !== 0))
const offsetsDiffer = computed(() => new Set(scripts.scripts.map(s => s.offsetMs)).size > 1)

/** One offset for every axis, which is what you want when the whole video is out of sync. */
const sharedOffset = computed({
  get: () => scripts.primaryScript?.offsetMs ?? scripts.scripts[0]?.offsetMs ?? 0,
  set: (v: number) => scripts.scripts.forEach(s => (s.offsetMs = clampOffset(v))),
})

function resetOffsets() {
  scripts.scripts.forEach(s => (s.offsetMs = 0))
}

const fmtOffset = (v: number) => `${v > 0 ? '+' : ''}${v} ms`

/** Which axis card has its tweaks open. */
const tuning = ref<string | null>(null)
</script>

<template>
  <UiPanel gap="sm">
    <template #toolbar>
      <div class="flex gap-2 items-center">
        <div class="flex flex-1 flex-col min-w-0">
          <span class="text-[12.5px] text-fg truncate">
            {{ scripts.hasScripts ? `${activeCount} of ${scripts.scripts.length} axes on` : 'No scripts' }}
          </span>
          <span v-if="videoName" v-tip="videoName" class="hint truncate">{{ videoName }}</span>
        </div>
        <UiBadge v-if="generatedLoaded" v-tip="'Made from the soundtrack, not scripted by hand'" tone="info" size="xs" icon="i-carbon-music">
          Generated
        </UiBadge>
        <UiBadge v-else-if="scripts.hasScripts" :tone="scripts.autoDetected ? 'accent' : 'neutral'" size="xs" :icon="scripts.autoDetected ? 'i-carbon-flash' : 'i-carbon-document'">
          {{ scripts.autoDetected ? 'Auto' : 'Manual' }}
        </UiBadge>
        <UiBadge v-if="scripts.anyEdited" v-tip="'Edited in the script editor and not saved yet'" tone="warn" size="xs" dot>
          Edited
        </UiBadge>
        <button
          v-if="scripts.anyTweaked"
          v-tip="'Tweaked for this video. Click to play the scripts as written.'"
          type="button"
          class="focusable rounded-[var(--radius-xs)] pressable"
          aria-label="Reset all tweaks"
          @click="scripts.resetTweaks()"
        >
          <UiBadge tone="info" size="xs" icon="i-carbon-reset">
            Tweaked
          </UiBadge>
        </button>
        <UiIconButton
          v-if="scripts.hasScripts"
          icon="i-carbon-image"
          label="Share card"
          size="sm"
          tip="bottom"
          @click="ui.shareCard = { kind: 'loaded' }"
        />
        <UiIconButton
          v-if="scripts.hasScripts"
          icon="i-carbon-close"
          label="Unload all scripts"
          size="sm"
          tip="bottom"
          @click="unloadAll"
        />
        <UiButton size="sm" icon="i-carbon-document-add" :loading="loading" @click="loadManually">
          Load
        </UiButton>
      </div>
      <p v-if="error" class="text-[11.5px] text-danger flex gap-1.5 items-center">
        <span class="i-carbon-warning-filled shrink-0" />
        <span class="truncate">{{ error }}</span>
      </p>
    </template>

    <template v-if="!scripts.hasScripts">
      <UiEmpty
        icon="i-carbon-chart-line"
        title="No scripts loaded"
        :description="player.videoUrl
          ? 'Nothing matched this video. Load .funscript files by hand — one per axis, or a merged multi-axis file.'
          : 'Play a video from the library and its scripts are picked up automatically.'"
      >
        <UiButton variant="primary" icon="i-carbon-document-add" :loading="loading" @click="loadManually">
          Load scripts
        </UiButton>
      </UiEmpty>
      <section v-if="player.videoUrl && canMakeFromMusic" class="p-3 card flex flex-col gap-2.5 animate-fade-in">
        <div class="flex gap-2 items-center">
          <span class="i-carbon-music text-[14px] text-accent-300" />
          <span class="text-[13px] text-fg font-medium">No script? Use the music</span>
        </div>
        <p class="hint -mt-1">
          Analyses the soundtrack and writes a stroke on the beat, deeper when it gets louder, within your motion speed limits. It is labelled as generated and you can save it.
        </p>
        <MusicScriptCard :status="false" :options="false" />
      </section>
    </template>

    <TransitionGroup v-else name="t-list" tag="div" class="flex flex-col gap-2 relative">
      <section
        v-for="g in groups"
        :key="g.channel"
        class="card overflow-hidden"
        :style="{ '--axis': toneOf(g.channel) }"
        :class="g.active ? '' : 'opacity-70'"
      >
        <!-- Axis header -->
        <header class="pl-3 pr-1.5 flex gap-2 h-9 items-center">
          <span
            class="rounded-full shrink-0 h-2 w-2 transition-[background-color,box-shadow]"
            :class="g.active ? 'bg-[var(--axis)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--axis)_22%,transparent)]' : 'bg-fg/20'"
          />
          <span class="text-[11.5px] text-fg-muted font-medium num">{{ g.channel }}</span>
          <span class="text-[13px] text-fg font-medium truncate">{{ g.label }}</span>
          <UiBadge v-if="g.files.length > 1" size="xs" class="ml-1">
            {{ g.files.length }} takes
          </UiBadge>
          <UiBadge v-if="scripts.isTweaked(g.channel)" v-tip="describeTweaks(scripts.tweaksFor(g.channel)).join(' · ')" tone="info" size="xs">
            Tweaked
          </UiBadge>
          <div class="ml-auto flex gap-0.5 items-center">
            <UiIconButton
              v-if="g.active && !isAndroidApp"
              icon="i-carbon-edit"
              label="Edit points"
              size="xs"
              :active="edit.open && edit.channel === g.channel"
              @click="editAxis(g.channel)"
            />
            <UiIconButton
              v-if="g.active"
              icon="i-carbon-settings-adjust"
              :label="scripts.isTweaked(g.channel) ? 'Tweaks' : 'Tweak this axis'"
              size="xs"
              :active="tuning === g.channel || scripts.isTweaked(g.channel)"
              @click="tuning = tuning === g.channel ? null : g.channel"
            />
            <UiSwitch
              :model-value="!!g.active"
              size="sm"
              :aria-label="`${g.label} on`"
              class="mx-1"
              @update:model-value="pick(g.active ?? g.files[0])"
            />
          </div>
        </header>

        <!-- Shape of the active take -->
        <div v-if="g.active && shapes.get(keyOf(g.active))" class="px-3 pb-2.5 flex flex-col gap-1.5">
          <div
            v-tip="player.videoUrl ? 'Click to seek' : undefined"
            class="well h-9 relative overflow-hidden"
            :class="player.videoUrl ? 'cursor-pointer' : ''"
            @click="seekFromSpark($event, g.active)"
          >
            <svg viewBox="0 0 100 24" preserveAspectRatio="none" class="h-full w-full inset-0 absolute">
              <path :d="sparkPath(g.active)" fill="color-mix(in srgb, var(--axis) 26%, transparent)" stroke="var(--axis)" stroke-width="0.6" vector-effect="non-scaling-stroke" />
            </svg>
            <span
              v-if="player.videoUrl"
              class="bg-fg/80 w-px pointer-events-none bottom-0 top-0 absolute"
              :style="{ left: `${Math.max(0, playheadPct(g.active))}%` }"
            />
          </div>
          <div class="text-[11px] text-fg-faint flex flex-wrap gap-x-3 gap-y-0.5 items-center">
            <span v-tip="'Average speed across the script'" class="text-fg-muted">
              {{ intensityLabel(shapes.get(keyOf(g.active))!.intensity) }}
            </span>
            <span class="num">{{ Math.round(shapes.get(keyOf(g.active))!.meanSpm) }} spm</span>
            <span class="num">{{ g.active.parsed.actions.length.toLocaleString() }} pts</span>
            <span class="num">{{ formatTime(g.active.parsed.duration / 1000) }}</span>
            <UiBadge
              v-if="coverage(g.active) !== null"
              v-tip="'How much of the video the script covers'"
              :tone="coverageTone(coverage(g.active)!)"
              size="xs"
              class="ml-auto"
            >
              {{ coverage(g.active) }}%
            </UiBadge>
          </div>
        </div>

        <!-- Per-axis tweaks, the offset among them -->
        <Transition name="t-collapse">
          <div v-if="g.active && tuning === g.channel">
            <div class="min-h-0 overflow-hidden">
              <ScriptTweaksPanel :channel="g.channel" />
            </div>
          </div>
        </Transition>

        <!-- Takes: the primary and its alternates, one playing at a time -->
        <div v-if="g.files.length > 1" class="p-1 border-t border-edge flex flex-col gap-0.5">
          <div
            v-for="f in g.files"
            :key="keyOf(f)"
            class="group flex gap-0.5 items-center"
            @contextmenu.prevent="openTakeMenu($event, f)"
          >
            <button
              type="button"
              class="text-[12px] px-2 text-left focusable rounded-[var(--radius-sm)] flex flex-1 gap-2 h-7 min-w-0 transition-colors items-center"
              :class="f.enabled ? 'bg-fg/6 text-fg' : 'text-fg-muted hover:bg-fg/4 hover:text-fg'"
              :aria-pressed="f.enabled"
              @click="!f.enabled && pick(f)"
            >
              <span
                class="border rounded-full center shrink-0 h-3.5 w-3.5 transition-colors"
                :class="f.enabled ? 'border-[var(--axis)]' : 'border-edge-strong'"
              >
                <span v-if="f.enabled" class="rounded-full bg-[var(--axis)] h-1.5 w-1.5 animate-scale-in" />
              </span>
              <span class="flex-1 truncate">{{ takeName(f) }}</span>
              <span v-tip="f.filename" class="text-[10.5px] text-fg-faint num">{{ formatTime(f.parsed.duration / 1000) }}</span>
            </button>
            <!-- A phone has no hover: there the button stays. -->
            <UiIconButton
              v-if="deletable(f)"
              icon="i-carbon-trash-can"
              :label="`Delete ${takeName(f)}…`"
              size="xs"
              :class="touch ? '' : 'opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100'"
              @click="askDelete(f)"
            />
            <!-- Keeps the lengths in one column beside takes that have the button. -->
            <span v-else-if="g.files.some(deletable)" class="shrink-0 w-6" />
          </div>
        </div>
        <div v-else-if="!g.active" class="hint px-3 pb-2.5 truncate">
          {{ g.files[0].filename }}
        </div>
      </section>
    </TransitionGroup>

    <!-- A script made from the music: save it to keep it -->
    <MusicScriptCard v-if="generatedLoaded" :status="false" :options="false" class="animate-fade-in" />

    <!-- The video's thread on EroScripts: like it, or say thanks there -->
    <ThanksCard v-if="playback.currentEntry && !generatedLoaded" :key="playback.currentEntry.name" :entry="playback.currentEntry" class="animate-fade-in" />

    <!-- Whole-video sync -->
    <UiSection
      v-if="scripts.hasScripts"
      title="Sync"
      icon="i-carbon-time"
      collapsible
      :summary="anyOffset ? (offsetsDiffer ? 'per axis' : fmtOffset(sharedOffset)) : 'in sync'"
      :open="anyOffset"
    >
      <template #actions>
        <UiButton v-if="anyOffset" size="xs" variant="ghost" icon="i-carbon-reset" @click="resetOffsets">
          Reset
        </UiButton>
      </template>
      <UiSlider
        v-model="sharedOffset"
        label="All axes"
        :min="-1000"
        :max="1000"
        :step="10"
        :reset="0"
        :format="fmtOffset"
        :hint="offsetsDiffer ? 'Axes have their own offsets — moving this sets them all.' : 'Positive plays the script earlier than the video. Double-click to reset.'"
      />
    </UiSection>

    <UiContextMenu v-model="ctx" />
  </UiPanel>
</template>
