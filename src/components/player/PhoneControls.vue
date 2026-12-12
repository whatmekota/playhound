<script setup lang="ts">
import { useLocalStorage } from '@vueuse/core'
import { computed, nextTick, ref, watch } from 'vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import { playerChrome } from '~/composables/playerChrome'
import { useScriptAnalysis } from '~/composables/useScriptAnalysis'
import { useSessionActions } from '~/composables/useSessionActions'
import { useAndroidBack } from '~/lib/android/back'
import { isAndroidApp } from '~/lib/android/detect'
import { chapterAt, chaptersForScript, nextChapter, prevChapter } from '~/lib/chapters'
import { KEYS } from '~/lib/persist'
import { centredScroll } from '~/lib/phonePanel'
import { MAX_INTENSITY, MIN_INTENSITY } from '~/lib/scriptScale'
import { formatTime } from '~/lib/time'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useQueueStore } from '~/stores/queueStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useSubtitleStore } from '~/stores/subtitleStore'
import { useUiStore } from '~/stores/uiStore'
import LoopControls from './LoopControls.vue'
import ScriptOffsetControl from './ScriptOffsetControl.vue'
import SoundControl from './SoundControl.vue'
import SpeedControl from './SpeedControl.vue'
import VrControls from './VrControls.vue'

/**
 * The phone layout's "…" player controls: everything that is not on the
 * player bar (CompactDock). One column. `docked`: beside the video on the
 * player (index.vue), with a header that stays put while the rest scrolls;
 * otherwise inside the sheet over the video, in phone fullscreen.
 */
const props = defineProps<{ docked?: boolean }>()

const ui = useUiStore()
const player = usePlayerStore()
const playback = usePlaybackStore()
const queue = useQueueStore()
const scripts = useScriptStore()
const library = useLibraryStore()
const control = useSessionControlStore()
const subs = useSubtitleStore()
const session = useSessionActions()

const heatmap = useLocalStorage(KEYS.timelineHeatmap.key, true)

function close() {
  playerChrome.controls = false
}
// Beside the video the phone's Back closes them, as it does the sheet.
useAndroidBack(() => !!props.docked, close)

const title = computed(() => {
  if (playback.currentEntry)
    return playback.currentEntry.basename
  const name = player.videoPath?.split(/[\\/]/).pop() ?? ''
  return name.replace(/\.[^.]+$/, '')
})
const elapsed = computed(() => formatTime(player.currentTime, '0:00'))
const channels = computed(() => [...new Set(scripts.activeScripts.map(s => s.channel))].join(' · '))
const starred = computed(() => !!playback.currentEntry?.starred)
const holding = computed(() => control.phase === 'falling' || control.phase === 'holding')

function toggleStar() {
  if (playback.currentEntry)
    library.toggleStar(playback.currentEntry)
}

// ─── Chapters: a strip of chips scrolling sideways ───────────────────────────
const { analysis, source } = useScriptAnalysis()
const chapters = computed(() => chaptersForScript(source.value, player.videoDuration, analysis.value?.peaks, playback.scriptMetadata))
const currentChapter = computed(() =>
  chapters.value.length > 1 ? chapterAt(chapters.value, player.currentTime * 1000) : null)

function skipChapter(dir: -1 | 1) {
  const ms = player.currentTime * 1000
  const c = dir > 0 ? nextChapter(chapters.value, ms) : prevChapter(chapters.value, ms)
  if (c)
    playback.seek(c.start / 1000)
}

const stripEl = ref<HTMLElement | null>(null)
/** Scroll the chapter playing to the middle of the strip. */
function showCurrent(smooth: boolean) {
  const strip = stripEl.value
  const c = currentChapter.value
  const chip = c && strip?.querySelector<HTMLElement>(`[data-chapter="${c.index}"]`)
  if (!strip || !chip)
    return
  strip.scrollTo({ left: centredScroll(chip.offsetLeft, chip.offsetWidth, strip.clientWidth, strip.scrollWidth), behavior: smooth ? 'smooth' : 'auto' })
}
// When the controls open, and each time a new chapter starts.
watch(stripEl, el => el && void nextTick(() => showCurrent(false)))
watch(() => currentChapter.value?.index, () => void nextTick(() => showCurrent(true)))

// ─── Panels ──────────────────────────────────────────────────────────────────
function openPanel(id: 'queue' | 'scripts' | 'device' | 'motion' | 'bookmarks') {
  close()
  if (ui.pinned && ui.pinned !== id)
    ui.closeInspector(ui.pinned)
  ui.openInspector(id)
}

const knob = computed({
  get: () => control.intensityScale,
  set: (v: number) => control.setIntensityScale(v),
})
const volume = computed({
  get: () => (player.isMuted ? 0 : player.volume),
  set: (v: number) => playback.setVolume(v),
})

/** A pop-out window needs Document Picture-in-Picture or Electron; the Android WebView has neither. */
const canPopOut = !isAndroidApp

/** Settings → Player controls: what goes on the bar and over the video. */
function customize() {
  close()
  ui.settingsSection = 'controls'
  ui.settingsOpen = true
}
</script>

<template>
  <div class="pc" :class="docked ? 'is-docked' : ''" :role="docked ? 'region' : undefined" :aria-label="docked ? 'Player controls' : undefined">
    <!-- What is playing -->
    <div class="pc-head">
      <div class="flex-1 min-w-0">
        <p class="text-[14px] text-fg font-medium truncate">
          {{ title }}
        </p>
        <p class="text-[12px] text-fg-faint num truncate">
          {{ elapsed }} / {{ formatTime(player.videoDuration, '0:00') }}
          <template v-if="channels">
            · {{ channels }}
          </template>
        </p>
      </div>
      <UiIconButton
        v-if="playback.currentEntry"
        :icon="starred ? 'i-carbon-star-filled' : 'i-carbon-star'"
        :label="starred ? 'Unstar' : 'Star'"
        :class="starred ? '!text-warn' : ''"
        size="lg"
        tip="bottom"
        @click="toggleStar"
      />
      <UiIconButton icon="i-carbon-close" label="Close" size="lg" tip="bottom" @click="close" />
    </div>

    <div class="pc-body">
      <!-- Chapters -->
      <section v-if="chapters.length > 1" class="flex flex-col gap-1.5">
        <span class="eyebrow">
          Chapters
          <span v-if="currentChapter" class="num">· {{ currentChapter.index + 1 }}/{{ chapters.length }}</span>
        </span>
        <div class="flex gap-1 items-center">
          <UiIconButton icon="i-carbon-skip-back-outline" label="Previous chapter" size="lg" @click="skipChapter(-1)" />
          <div ref="stripEl" class="pc-chapters">
            <button
              v-for="c in chapters"
              :key="c.index"
              type="button"
              class="pc-chapter"
              :class="c === currentChapter ? 'is-on' : ''"
              :data-chapter="c.index"
              :aria-current="c === currentChapter ? 'true' : undefined"
              @click="playback.seek(c.start / 1000)"
            >
              <span class="pc-chapter-name">{{ c.name }}</span>
              <span class="pc-chapter-time num">{{ formatTime(c.start / 1000) }}</span>
            </button>
          </div>
          <UiIconButton icon="i-carbon-skip-forward-outline" label="Next chapter" size="lg" @click="skipChapter(1)" />
        </div>
      </section>

      <!-- Session -->
      <section class="flex flex-col gap-2">
        <span class="eyebrow">Session</span>
        <div class="mobile-grid">
          <button type="button" class="mobile-tile" @click="session.nextPeak()">
            <span class="i-carbon-fire text-[22px]" />
            <span class="text-[11.5px] leading-tight">Next peak</span>
          </button>
          <button type="button" class="mobile-tile" @click="session.finish()">
            <span class="i-carbon-flag-filled text-[22px]" />
            <span class="text-[11.5px] leading-tight">Finish</span>
          </button>
          <button type="button" class="mobile-tile" @click="session.came()">
            <span class="i-carbon-rain-drop text-[22px]" />
            <span class="text-[11.5px] leading-tight">I came</span>
          </button>
          <button v-if="holding" type="button" class="mobile-tile text-ok" @click="session.release()">
            <span class="i-carbon-checkmark text-[22px]" />
            <span class="text-[11.5px] leading-tight">I'm OK</span>
          </button>
        </div>
        <UiSlider v-model="knob" label="Intensity" :min="MIN_INTENSITY" :max="MAX_INTENSITY" :step="0.05" :reset="1" :format="v => `${Math.round(v * 100)}%`" />
      </section>

      <!-- Playback and panels -->
      <section class="flex flex-col gap-2">
        <span class="eyebrow">Playback</span>
        <div class="mobile-grid">
          <button type="button" class="mobile-tile" :class="queue.shuffle ? 'text-accent-300 bg-accent-soft' : ''" @click="playback.toggleShuffle()">
            <span class="i-carbon-shuffle text-[22px]" />
            <span class="text-[11.5px] leading-tight">Shuffle</span>
          </button>
          <button type="button" class="mobile-tile" :class="queue.repeatMode !== 'off' ? 'text-accent-300 bg-accent-soft' : ''" @click="playback.cycleRepeat()">
            <span :class="queue.repeatMode === 'one' ? 'i-carbon-repeat-one' : 'i-carbon-repeat'" class="text-[22px]" />
            <span class="text-[11.5px] leading-tight">Repeat {{ queue.repeatMode === 'off' ? 'off' : queue.repeatMode }}</span>
          </button>
          <button type="button" class="mobile-tile" :class="heatmap ? 'text-accent-300 bg-accent-soft' : ''" @click="heatmap = !heatmap">
            <span class="i-carbon-chart-histogram text-[22px]" />
            <span class="text-[11.5px] leading-tight">Heatmap</span>
          </button>
          <button type="button" class="mobile-tile" @click="openPanel('queue')">
            <span class="i-carbon-list-boxes text-[22px]" />
            <span class="text-[11.5px] leading-tight">Queue{{ queue.upcoming.length ? ` · ${queue.upcoming.length}` : '' }}</span>
          </button>
          <button type="button" class="mobile-tile" @click="openPanel('scripts')">
            <span class="i-carbon-chart-line-data text-[22px]" />
            <span class="text-[11.5px] leading-tight">Scripts</span>
          </button>
          <button type="button" class="mobile-tile" @click="openPanel('bookmarks')">
            <span class="i-carbon-bookmark text-[22px]" />
            <span class="text-[11.5px] leading-tight">Marks</span>
          </button>
          <button v-if="canPopOut" type="button" class="mobile-tile" @click="close(); playback.togglePopout()">
            <span class="i-carbon-popup text-[22px]" />
            <span class="text-[11.5px] leading-tight">Pop out</span>
          </button>
        </div>
      </section>

      <!-- Subtitles -->
      <section class="flex flex-col gap-1.5">
        <span class="eyebrow">Subtitles</span>
        <p v-if="!subs.tracks.length" class="hint">
          None for this video. A .srt or .vtt beside it, with the same name, is picked up.
        </p>
        <div v-else class="flex flex-wrap gap-1.5">
          <button type="button" class="pc-chip" :class="!subs.activeId ? 'is-on' : ''" @click="subs.select(null)">
            Off
          </button>
          <button v-for="t in subs.tracks" :key="t.id" type="button" class="pc-chip" :class="subs.activeId === t.id ? 'is-on' : ''" @click="subs.select(t.id)">
            {{ t.label }}
          </button>
        </div>
      </section>

      <!-- Volume: phones have buttons for it, so it lives here -->
      <section class="flex gap-2 items-center">
        <UiIconButton
          :icon="player.isMuted || player.volume === 0 ? 'i-carbon-volume-mute' : 'i-carbon-volume-up'"
          :label="player.isMuted ? 'Unmute' : 'Mute'"
          size="lg"
          @click="playback.toggleMute()"
        />
        <UiSlider v-model="volume" class="flex-1" label="Volume" :class="player.isMuted ? 'opacity-50' : ''" :format="v => `${Math.round(v * 100)}%`" />
      </section>
      <SoundControl inline />

      <div class="divider-y" />
      <SpeedControl inline />
      <div class="divider-y" />
      <LoopControls inline />
      <div class="divider-y" />
      <ScriptOffsetControl inline />
      <div class="divider-y" />
      <VrControls />
      <div class="divider-y" />
      <button type="button" class="pc-customize" @click="customize">
        <span class="i-carbon-settings-adjust text-[18px]" />
        <span class="flex-1">Buttons on the bar and over the video…</span>
        <span class="i-carbon-chevron-right text-fg-faint" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.pc,
.pc-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.pc {
  gap: 16px;
}
.pc-body {
  gap: 16px;
}
.pc-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
/* Beside the video: the header stays put, the rest scrolls under it. */
.pc.is-docked {
  gap: 0;
  min-height: 0;
}
.pc.is-docked .pc-head {
  height: 56px;
  padding: 0 6px 0 14px;
  border-bottom: 1px solid var(--border);
}
.pc.is-docked .pc-body {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px 12px 20px;
}

/* One row of chips, scrolled sideways; the chapter playing is kept in view. */
.pc-chapters {
  position: relative;
  display: flex;
  flex: 1 1 0;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  /* Chips running off either end fade out, so the row reads as scrollable. */
  -webkit-mask-image: linear-gradient(to right, transparent, #000 10px, #000 calc(100% - 10px), transparent);
  mask-image: linear-gradient(to right, transparent, #000 10px, #000 calc(100% - 10px), transparent);
}
.pc-chapter {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  max-width: 148px;
  height: 44px;
  padding: 0 12px;
  border-radius: var(--radius-md);
  text-align: left;
  color: var(--text);
  background: color-mix(in srgb, var(--text) 6%, transparent);
}
.pc-chapter:active {
  background: color-mix(in srgb, var(--text) 10%, transparent);
}
.pc-chapter.is-on {
  color: var(--accent-light);
  background: var(--accent-soft);
}
.pc-chapter-name {
  max-width: 100%;
  overflow: hidden;
  font-size: 12.5px;
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.pc-chapter-time {
  font-size: 10.5px;
  line-height: 1.3;
  color: var(--text-faint);
}

.pc-chip {
  height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  font-size: 13px;
  color: var(--text-muted);
  background: color-mix(in srgb, var(--text) 6%, transparent);
}
.pc-chip.is-on {
  color: var(--accent-light);
  background: var(--accent-soft);
}

.pc-customize {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 44px;
  padding: 0 12px;
  border-radius: var(--radius-md);
  font-size: 13px;
  text-align: left;
  color: var(--text);
  background: color-mix(in srgb, var(--text) 6%, transparent);
}
.pc-customize:active {
  background: color-mix(in srgb, var(--text) 10%, transparent);
}
</style>
