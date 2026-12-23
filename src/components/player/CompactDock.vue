<script setup lang="ts">
import { useLocalStorage } from '@vueuse/core'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import MobileSheet from '~/components/shell/MobileSheet.vue'
import { playerChrome } from '~/composables/playerChrome'
import { useAutoDirector } from '~/composables/useAutoDirector'
import { useRailLayout } from '~/composables/useCompactLayout'
import { usePhonePanel } from '~/composables/usePhonePanel'
import { usePlayerControls } from '~/composables/usePlayerControls'
import { useQuickControls } from '~/composables/useQuickControls'
import { useScriptAnalysis } from '~/composables/useScriptAnalysis'
import { useSmoothPlayhead } from '~/composables/useSmoothPlayhead'
import { chapterAt, chaptersForScript } from '~/lib/chapters'
import { KEYS } from '~/lib/persist'
import { ensureThumb } from '~/lib/thumbs'
import { looksVrFrame, oneEyeRect } from '~/lib/vrFormat'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useQueueStore } from '~/stores/queueStore'
import { useUiStore } from '~/stores/uiStore'
import FunscriptTimeline from './FunscriptTimeline.vue'
import PhoneControls from './PhoneControls.vue'
import PhoneQuick from './PhoneQuick.vue'
import PlayPauseIcon from './PlayPauseIcon.vue'

/**
 * The player bar in the phone layout (useCompactLayout), in place of the
 * desktop dock (NowPlayingBar), which keeps everything on one wide row.
 *
 * - Upright, on the player: the timeline across the full width with the time
 *   gone and left under it, then one row: up to two quick buttons the viewer
 *   picked (Edge unless told otherwise; Settings → Player controls),
 *   previous / play / next, fullscreen and "…". Everything else (chapters, peaks, subtitles, volume,
 *   queue, speed, loop…) is in the "…" controls (PhoneControls); phones have
 *   volume buttons. They open beside the video, as tool panels do there
 *   (usePhonePanel), and in a sheet over it in phone fullscreen.
 * - Sideways (the rail layout): one row over the bottom of the video that
 *   fades with the player's own controls while it plays. With a panel or the
 *   controls beside the video, the row sits under both instead, solid.
 * - Over another view: what is playing, with play and next.
 *
 * Every target is at least 44 px.
 */
const ui = useUiStore()
const player = usePlayerStore()
const playback = usePlaybackStore()
const queue = useQueueStore()
const director = useAutoDirector()
const rail = useRailLayout()
const panel = usePhonePanel()

const heatmap = useLocalStorage(KEYS.timelineHeatmap.key, true)
const hasTrack = computed(() => !!player.videoUrl)
const canNext = computed(() => !!playback.takeover || queue.hasNext || director.enabled.value)
const title = computed(() => {
  if (playback.currentEntry)
    return playback.currentEntry.basename
  const name = player.videoPath?.split(/[\\/]/).pop() ?? ''
  return name.replace(/\.[^.]+$/, '')
})

/**
 * Sideways on the player, the bar lies over the video and fades with its
 * controls; not while a panel is beside the video, where it would run under
 * the panel.
 */
const overlay = computed(() => (rail.value || player.isFullscreen) && ui.onPlayer && hasTrack.value && !panel.open.value)
const faded = computed(() => overlay.value && !playerChrome.shown && !playerChrome.controls)

// ─── Thumbnail (over other views) ────────────────────────────────────────────
const thumb = ref<string | null>(null)
watch(() => [playback.trackSeq, playback.currentEntry?.thumbnailUrl] as const, () => {
  const e = playback.currentEntry
  thumb.value = e?.thumbnailUrl ?? null
  if (e && !e.thumbnailUrl)
    void ensureThumb(e).catch(() => {})
}, { immediate: true })

// ─── Live picture (over other views) ─────────────────────────────────────────
// On a phone the video doesn't float over the other views (it covered the
// library); it plays on out of sight, and its thumbnail here is the picture
// itself, a dozen frames a second. One eye of a VR video.
const liveEl = ref<HTMLCanvasElement | null>(null)
const live = computed(() => !ui.onPlayer && hasTrack.value && !player.audioOnly && player.videoKind !== 'external')
let liveFrame: number | null = null
let liveAt = -1
let liveDrawn = 0
const LIVE_EVERY_MS = 80

/**
 * While it plays, every frame is looked at. Paused, the loop rests once the
 * frame the video stands on is drawn, and starts again when it plays or is
 * moved: it used to run sixty times a second over a still picture.
 */
function drawLive(now: number) {
  liveFrame = null
  if (!paintLive(now) || player.isPlaying)
    liveFrame = requestAnimationFrame(drawLive)
}

/** Whether the canvas now shows the frame the video is on. */
function paintLive(now: number): boolean {
  const c = liveEl.value
  const v = document.querySelector<HTMLVideoElement>('video[data-ph-main]')
  if (!c || !v || v.readyState < 2 || !v.videoWidth)
    return false
  if (v.currentTime === liveAt)
    return true
  if (now - liveDrawn < LIVE_EVERY_MS)
    return false
  // Mid-seek the frame is not there yet: draw again once it is.
  liveAt = v.seeking ? -1 : v.currentTime
  liveDrawn = now
  const dpr = window.devicePixelRatio || 1
  const w = Math.round(c.clientWidth * dpr)
  const h = Math.round(c.clientHeight * dpr)
  if (!w || !h)
    return false
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
  }
  const vr = player.sbs180 || looksVrFrame(player.videoPath ?? '', v.videoWidth, v.videoHeight)
  const eye = vr ? oneEyeRect(player.videoPath ?? '', v.videoWidth, v.videoHeight, true) : { sx: 0, sy: 0, sw: v.videoWidth, sh: v.videoHeight }
  // Cover the slot: crop the long side.
  const target = w / h
  let { sx, sy, sw, sh } = eye
  if (sw / sh > target) {
    const cw = sh * target
    sx += (sw - cw) / 2
    sw = cw
  }
  else {
    const ch = sw / target
    sy += (sh - ch) / 2
    sh = ch
  }
  try {
    c.getContext('2d')?.drawImage(v, sx, sy, sw, sh, 0, 0, w, h)
  }
  catch {}
  return !v.seeking
}

watch([live, liveEl], ([on, el]) => {
  if (liveFrame !== null)
    cancelAnimationFrame(liveFrame)
  liveFrame = null
  liveAt = -1
  if (on && el)
    liveFrame = requestAnimationFrame(drawLive)
}, { immediate: true })
// Rested (paused): playing again, or a seek, starts it.
watch(() => [player.isPlaying, player.currentTime], () => {
  if (liveFrame === null && live.value && liveEl.value)
    liveFrame = requestAnimationFrame(drawLive)
})
onBeforeUnmount(() => liveFrame !== null && cancelAnimationFrame(liveFrame))

// ─── Slim progress (over other views) ────────────────────────────────────────
const progressEl = ref<HTMLElement | null>(null)
const { redraw } = useSmoothPlayhead((t) => {
  const d = player.videoDuration
  progressEl.value?.style.setProperty('--p', String(d > 0 ? Math.min(1, t / d) : 0))
})
watch(progressEl, el => el && redraw())

// ─── Quick buttons beside the transport ──────────────────────────────────────
const controls = usePlayerControls()
const quick = useQuickControls()
/** A running edge's countdown needs the room: the other one steps aside. */
const barItems = computed(() => {
  const items = controls.phone.value.bar.filter(quick.usable)
  return quick.edgeLive.value && items.includes('edge') ? ['edge' as const] : items
})

// ─── Chapters ────────────────────────────────────────────────────────────────
const { analysis, source } = useScriptAnalysis()
const chapters = computed(() => chaptersForScript(source.value, player.videoDuration, analysis.value?.peaks, playback.scriptMetadata))
const currentChapter = computed(() =>
  chapters.value.length > 1 ? chapterAt(chapters.value, player.currentTime * 1000) : null)

// ─── The "…" controls ────────────────────────────────────────────────────────
function closeControls() {
  playerChrome.controls = false
}
// Another panel opening, another view or Settings closes them.
watch(() => ui.inspector ?? ui.pinned, (id, was) => id && id !== was && closeControls())
watch(() => [ui.view, ui.settingsOpen] as const, closeControls)

function toggleControls() {
  const open = !playerChrome.controls
  // Beside the video there is room for one thing: the controls take the
  // place of a panel open there.
  if (open && panel.beside.value) {
    if (ui.pinned)
      ui.closeInspector(ui.pinned)
    ui.closeInspector()
  }
  playerChrome.controls = open
}
</script>

<template>
  <footer
    v-if="hasTrack"
    class="cd-dock border-t border-edge bg-surface-900 shrink-0 z-30"
    :class="[overlay ? 'is-overlay' : 'relative', faded ? 'is-faded' : '']"
    @pointerdown="playerChrome.poke()"
  >
    <!-- ═══ Over another view: what is playing ═══ -->
    <template v-if="!ui.onPlayer">
      <div ref="progressEl" class="bg-fg/10 h-[2px] inset-x-0 top-0 absolute" aria-hidden="true">
        <div class="cd-fill bg-accent h-full w-full origin-left" />
      </div>
      <div class="pl-2 pr-1 flex gap-2 h-[60px] items-center">
        <button type="button" class="text-left flex flex-1 gap-2.5 h-full min-w-0 items-center" :aria-label="`Open the player: ${title}`" @click="ui.openView('player')">
          <span class="rounded-[var(--radius-sm)] bg-surface-800 shrink-0 h-[36px] w-[64px] ring-1 ring-edge relative overflow-hidden">
            <img v-if="thumb" :src="thumb" alt="" class="h-full w-full inset-0 absolute object-cover">
            <canvas v-if="live" ref="liveEl" class="h-full w-full inset-0 absolute" aria-hidden="true" />
            <span v-else :class="player.audioOnly ? 'i-carbon-music' : 'i-carbon-video'" class="text-[16px] text-fg-faint left-1/2 top-1/2 absolute -translate-x-1/2 -translate-y-1/2" />
          </span>
          <span class="min-w-0">
            <span class="text-[13px] text-fg leading-tight font-medium block truncate">{{ title }}</span>
            <span class="text-[11.5px] text-fg-faint num mt-0.5 block"><PlayerClock part="elapsed" /> / <PlayerClock part="duration" /></span>
          </span>
        </button>
        <button type="button" class="cd-btn cd-play" :aria-label="player.isPlaying ? 'Pause' : 'Play'" @click="playback.togglePlay()">
          <PlayPauseIcon :playing="player.isPlaying" />
        </button>
        <button type="button" class="cd-btn" aria-label="Next" :disabled="!canNext" @click="playback.next()">
          <span class="i-carbon-skip-forward-filled" />
        </button>
      </div>
    </template>

    <!-- ═══ On the player ═══ -->
    <template v-else>
      <!-- Upright: the timeline on a row of its own, the times under it -->
      <div v-if="!rail" class="px-3 pt-2.5">
        <FunscriptTimeline class="h-10" :heatmap="heatmap" />
        <div class="text-[12px] mt-1 flex gap-2 items-center justify-between">
          <PlayerClock part="elapsed" class="text-fg num shrink-0" />
          <span v-if="currentChapter" class="text-[11.5px] text-fg-muted text-center min-w-0 truncate">{{ currentChapter.name }}</span>
          <PlayerClock part="remaining" class="text-fg-muted num shrink-0" />
        </div>
      </div>

      <div class="cd-row" :class="rail ? 'is-one-row' : ''">
        <!-- Quick buttons: Edge (while one runs, its countdown) or what the viewer picked -->
        <div class="cd-side justify-start">
          <PhoneQuick v-for="id in barItems" :id="id" :key="id" look="bar" :wide="barItems.length === 1" />
        </div>

        <div class="flex shrink-0 gap-1 items-center">
          <button type="button" class="cd-btn" aria-label="Previous" @click="playback.prev()">
            <span class="i-carbon-skip-back-filled" />
          </button>
          <button type="button" class="cd-btn cd-play is-big" :aria-label="player.isPlaying ? 'Pause' : 'Play'" @click="playback.togglePlay()">
            <PlayPauseIcon :playing="player.isPlaying" />
          </button>
          <button type="button" class="cd-btn" aria-label="Next" :disabled="!canNext" @click="playback.next()">
            <span class="i-carbon-skip-forward-filled" />
          </button>
        </div>

        <!-- Sideways: the timeline between the transport and the rest -->
        <div v-if="rail" class="flex flex-1 gap-2 min-w-0 items-center">
          <PlayerClock part="elapsed" class="text-[12px] text-fg num shrink-0" />
          <FunscriptTimeline class="flex-1 h-9 min-w-0" :heatmap="heatmap" />
          <PlayerClock part="remaining" class="text-[12px] text-fg-muted num shrink-0" />
        </div>

        <div class="cd-side justify-end">
          <button type="button" class="cd-btn" :aria-label="player.isFullscreen ? 'Exit fullscreen' : 'Fullscreen'" @click="playback.toggleFullscreen()">
            <span :class="player.isFullscreen ? 'i-carbon-minimize' : 'i-carbon-maximize'" />
          </button>
          <button type="button" class="cd-btn" :class="playerChrome.controls ? 'is-on' : ''" aria-label="More controls" :aria-expanded="playerChrome.controls" @click="toggleControls">
            <span class="i-carbon-overflow-menu-horizontal" />
          </button>
        </div>
      </div>
    </template>
  </footer>

  <!-- Phone fullscreen: the controls in a sheet over the video. Elsewhere on
       the player they sit beside it (index.vue). -->
  <MobileSheet v-if="hasTrack && ui.onPlayer && !panel.beside.value" v-model:open="playerChrome.controls" label="Player controls" over-video>
    <PhoneControls />
  </MobileSheet>
</template>

<style scoped>
.cd-dock {
  transition:
    opacity var(--dur) var(--ease-out),
    transform var(--dur) var(--ease-out);
}
/* Sideways on the player: over the bottom of the video, beside the rail. */
.cd-dock.is-overlay {
  position: fixed;
  left: var(--phone-rail-w, 0px);
  right: 0;
  bottom: 0;
  border-top-color: transparent;
  background: color-mix(in srgb, var(--bg-900) 82%, transparent);
  backdrop-filter: blur(14px);
}
/* The app has no blur (styles/android.css, "No frosted glass"): nearly solid. */
:is(.ph-android, [data-glass='off']) .cd-dock.is-overlay {
  background: color-mix(in srgb, var(--bg-900) 95%, transparent);
}
.cd-dock.is-faded {
  opacity: 0;
  transform: translateY(12px);
  pointer-events: none;
}

.cd-row {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 64px;
  padding: 0 8px;
}
.cd-row.is-one-row {
  height: 60px;
  gap: 8px;
}
/* Upright: the transport stays centred whatever is either side of it. */
.cd-row:not(.is-one-row) > .cd-side {
  flex: 1 1 0;
}
.cd-side {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.cd-btn {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 999px;
  font-size: 21px;
  color: var(--text-muted);
}
.cd-btn:active {
  background: color-mix(in srgb, var(--text) 9%, transparent);
}
.cd-btn:disabled {
  opacity: 0.35;
}
.cd-btn.is-on {
  color: var(--accent-light);
  background: var(--accent-soft);
}
.cd-play {
  color: var(--accent-contrast);
  background: var(--accent);
  font-size: 18px;
}
.cd-play :deep(svg) {
  width: 22px;
  height: 22px;
}
.cd-play.is-big {
  width: 52px;
  height: 52px;
  margin: 0 4px;
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.18) inset,
    0 6px 16px -6px var(--accent);
}
.cd-play.is-big :deep(svg) {
  width: 26px;
  height: 26px;
}

.cd-fill {
  transform: scaleX(var(--p, 0));
}
</style>
