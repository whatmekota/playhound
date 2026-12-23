<script setup lang="ts">
import type { PluginButton } from '~/composables/usePlayerControls'
import type { PhoneItem } from '~/lib/playerControls'
import { computed, ref } from 'vue'
import { playerChrome } from '~/composables/playerChrome'
import { speedText, useQuickControls } from '~/composables/useQuickControls'
import { TEMPO_ICON, TEMPO_TEXT, TEMPO_WORDS } from '~/lib/playerControls'
import { MAX_INTENSITY, MIN_INTENSITY } from '~/lib/scriptScale'
import { usePluginStore } from '~/stores/pluginStore'

/**
 * One of the phone's quick controls (lib/playerControls), drawn for the
 * player bar (`bar`: flat, like the bar's own buttons) or the strip over the
 * video (`strip`: glass, stacked). Pairs (chapters, ±10 s, the reel's two)
 * sit side by side on the bar and one over the other on the strip, the
 * forward one on top.
 *
 * `wide`: Edge has the bar's side to itself and says its name.
 * `height`: the intensity slider's height on the strip.
 * `plugin`: a plugin's command instead (Settings → Player controls), lit
 * while an on/off one says it is on.
 */
const props = defineProps<{
  id: PhoneItem | string
  look: 'bar' | 'strip'
  wide?: boolean
  height?: number
  plugin?: PluginButton
}>()

const q = useQuickControls()
const player = q.player
const control = q.control
const plugins = usePluginStore()

/** Every press keeps the player's controls up. */
function run(fn: () => void) {
  playerChrome.poke()
  fn()
}

const pct = computed(() => Math.round(control.intensityScale * 100))
const starred = computed(() => q.playback.starred)
const muted = computed(() => player.isMuted || player.volume === 0)

// ─── Intensity slider: drag up and down from where the finger lands ─────────
// Relative, so a stray touch doesn't jump the level; a tap does nothing.
const RANGE = MAX_INTENSITY - MIN_INTENSITY
const fill = computed(() => (control.intensityScale - MIN_INTENSITY) / RANGE)
const fullMark = (1 - MIN_INTENSITY) / RANGE
const sliderH = computed(() => props.height ?? 168)
let drag: { id: number, y: number, v: number } | null = null
const dragging = ref(false)

// The slider shows the level itself, so dragging it says nothing over the
// video: the notice there flashed with every step of the drag.
function setLevel(v: number) {
  const next = Math.round(Math.max(MIN_INTENSITY, Math.min(MAX_INTENSITY, v)) / 0.05) * 0.05
  if (Math.abs(next - control.intensityScale) < 0.001)
    return
  control.setIntensityScale(next)
}

function onSliderDown(e: PointerEvent) {
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, y: e.clientY, v: control.intensityScale }
  dragging.value = true
  playerChrome.poke()
}
function onSliderMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id)
    return
  playerChrome.poke()
  setLevel(drag.v + ((drag.y - e.clientY) / sliderH.value) * RANGE)
}
function onSliderUp(e: PointerEvent) {
  if (drag?.id === e.pointerId)
    drag = null
  dragging.value = false
}
function onSliderKey(e: KeyboardEvent) {
  const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0
  if (step) {
    e.preventDefault()
    q.nudge(step)
  }
}
</script>

<template>
  <!-- A plugin's command -->
  <button
    v-if="plugin"
    type="button"
    class="pq-btn"
    :class="[`is-${look}`, plugin.command.pressed ? 'is-on' : '']"
    :aria-label="`${plugin.command.title} (${plugin.plugin.manifest.name})`"
    :aria-pressed="plugin.command.pressed"
    @click="run(() => plugins.runCommand(plugin!.plugin, plugin!.command))"
  >
    <span v-if="plugin.command.icon" class="plugin-icon pq-plugin-icon" v-html="plugin.command.icon" />
    <span v-else class="i-carbon-application" />
  </button>

  <!-- Edge -->
  <button
    v-else-if="id === 'edge'"
    type="button"
    class="pq-btn pq-edge"
    :class="[`is-${look}`, q.edgeLive.value ? 'is-live' : '', wide ? 'is-wide' : '']"
    :aria-label="q.edgeLive.value ? `Edge running, ${q.edgeCountdown.value} left. Tap if still close` : 'Edge: back everything off'"
    @click="run(() => q.session.edge('ui'))"
  >
    <span v-if="!q.edgeLive.value || wide" class="i-carbon-temperature-hot text-[17px] shrink-0" />
    <span v-if="q.edgeLive.value" class="pq-count num">{{ q.edgeCountdown.value }}</span>
    <span v-else-if="wide">Edge</span>
  </button>

  <button v-else-if="id === 'came'" type="button" class="pq-btn pq-came" :class="`is-${look}`" aria-label="I came: mark it" @click="run(q.session.came)">
    <span class="i-carbon-rain-drop" />
  </button>

  <button v-else-if="id === 'peak'" type="button" class="pq-btn" :class="`is-${look}`" aria-label="Next peak" @click="run(q.session.nextPeak)">
    <span class="i-carbon-fire" />
  </button>

  <button v-else-if="id === 'finish'" type="button" class="pq-btn" :class="`is-${look}`" aria-label="Finish: the most intense part" @click="run(q.session.finish)">
    <span class="i-carbon-flag-filled" />
  </button>

  <!-- Pairs: back and forward -->
  <div v-else-if="id === 'chapters'" class="pq-pair" :class="`is-${look}`">
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="Next chapter" @click="run(() => q.skipChapter(1))">
      <span class="i-carbon-skip-forward-outline" />
    </button>
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="Previous chapter" @click="run(() => q.skipChapter(-1))">
      <span class="i-carbon-skip-back-outline" />
    </button>
  </div>

  <div v-else-if="id === 'seek'" class="pq-pair" :class="`is-${look}`">
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="Ahead 10 seconds" @click="run(() => q.seekBy(10))">
      <span class="i-carbon-forward-10" />
    </button>
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="Back 10 seconds" @click="run(() => q.seekBy(-10))">
      <span class="i-carbon-rewind-10" />
    </button>
  </div>

  <div v-else-if="id === 'reel'" class="pq-pair" :class="`is-${look}`">
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="Next clip" @click="run(q.nextClip)">
      <span class="i-carbon-skip-forward" />
    </button>
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="Keep this one longer" @click="run(q.keepLonger)">
      <span class="i-carbon-time" />
    </button>
  </div>

  <button v-else-if="id === 'reelBan'" type="button" class="pq-btn" :class="`is-${look}`" aria-label="Never use this clip in programmes" @click="run(q.banClip)">
    <span class="i-carbon-view-off" />
  </button>

  <!-- Intensity: − and +, the level between -->
  <div v-else-if="id === 'intensity'" class="pq-stack" :class="`is-${look}`">
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="More intense" :disabled="control.intensityScale >= MAX_INTENSITY" @click="run(() => q.nudge(1))">
      <span class="i-carbon-add" />
    </button>
    <span class="pq-level num" :class="pct !== 100 ? 'is-changed' : ''">{{ pct }}%</span>
    <button type="button" class="pq-btn" :class="`is-${look}`" aria-label="Less intense" :disabled="control.intensityScale <= MIN_INTENSITY" @click="run(() => q.nudge(-1))">
      <span class="i-carbon-subtract" />
    </button>
  </div>

  <div
    v-else-if="id === 'intensitySlider'"
    class="pq-vslider"
    :class="dragging ? 'is-dragging' : ''"
    :style="{ height: `${sliderH}px` }"
    role="slider"
    tabindex="0"
    aria-label="Intensity"
    aria-orientation="vertical"
    :aria-valuemin="Math.round(MIN_INTENSITY * 100)"
    :aria-valuemax="Math.round(MAX_INTENSITY * 100)"
    :aria-valuenow="pct"
    :aria-valuetext="`${pct}%`"
    @pointerdown="onSliderDown"
    @pointermove="onSliderMove"
    @pointerup="onSliderUp"
    @pointercancel="onSliderUp"
    @keydown="onSliderKey"
  >
    <span class="pq-vfill" :style="{ height: `${fill * 100}%` }" />
    <span class="pq-vmark" :style="{ bottom: `${fullMark * 100}%` }" />
    <span class="pq-vlabel num">{{ pct }}%</span>
    <span class="i-carbon-meter-alt pq-vicon" />
  </div>

  <button v-else-if="id === 'speed'" type="button" class="pq-btn pq-text" :class="[`is-${look}`, player.playbackSpeed !== 1 ? 'is-on' : '']" :aria-label="`Playback speed ${speedText(player.playbackSpeed)}: tap for the next`" @click="run(q.stepSpeed)">
    {{ speedText(player.playbackSpeed) }}
  </button>

  <!-- The strokes icon and a number: not to be read as the speed's "1×" -->
  <button
    v-else-if="id === 'tempo'"
    type="button"
    class="pq-btn pq-text pq-tempo"
    :class="[`is-${look}`, q.tempo.value !== 'as-is' ? 'is-on' : '']"
    :aria-label="`Double / half strokes: ${TEMPO_WORDS[q.tempo.value]}. Tap for the next`"
    @click="run(q.stepTempo)"
  >
    <span :class="TEMPO_ICON" class="text-[15px] shrink-0" />
    <span class="num">{{ TEMPO_TEXT[q.tempo.value] }}</span>
  </button>

  <button
    v-else-if="id === 'mood'"
    type="button"
    class="pq-btn"
    :class="[`is-${look}`, q.mood.running.value ? 'is-on' : '']"
    :aria-label="q.mood.running.value ? `Stop: playhound is moving it (${q.mood.mood.value.label})` : `Let playhound move it (${q.mood.mood.value.label})`"
    :aria-pressed="q.mood.running.value"
    @click="run(q.toggleMood)"
  >
    <span class="i-carbon-magic-wand" />
  </button>

  <button
    v-else-if="id === 'loop'"
    type="button"
    class="pq-btn pq-text"
    :class="[`is-${look}`, player.loopActive || player.loopStart !== null ? 'is-on' : '']"
    :aria-label="player.hasLoop ? 'Loop: tap to clear' : player.loopStart !== null ? 'Loop: tap to set B' : 'Loop: tap to set A'"
    @click="run(q.stepLoop)"
  >
    <span v-if="player.loopStart !== null && !player.hasLoop">A</span>
    <span v-else class="i-carbon-repeat" />
  </button>

  <button v-else-if="id === 'mute'" type="button" class="pq-btn" :class="`is-${look}`" :aria-label="player.isMuted ? 'Unmute' : 'Mute'" @click="run(q.playback.toggleMute)">
    <span :class="muted ? 'i-carbon-volume-mute' : 'i-carbon-volume-up'" />
  </button>

  <button v-else-if="id === 'star'" type="button" class="pq-btn" :class="[`is-${look}`, starred ? 'is-starred' : '']" :aria-label="starred ? 'Unstar' : 'Star'" @click="run(q.toggleStar)">
    <span :class="starred ? 'i-carbon-star-filled' : 'i-carbon-star'" />
  </button>
</template>

<style scoped>
.pq-btn {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 999px;
  font-size: 20px;
  transition:
    background-color var(--dur-fast),
    color var(--dur-fast),
    transform var(--dur-fast);
}
.pq-btn:active {
  transform: scale(0.94);
}
.pq-btn:disabled {
  opacity: 0.35;
}

/* On the bar: flat, like the bar's own buttons. */
.pq-btn.is-bar {
  color: var(--text-muted);
}
.pq-btn.is-bar:active {
  background: color-mix(in srgb, var(--text) 9%, transparent);
}
.pq-btn.is-bar.is-on {
  color: var(--accent-light);
  background: var(--accent-soft);
}

/* Over the video: glass, readable on any picture. */
.pq-btn.is-strip,
.pq-stack.is-strip,
.pq-vslider {
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
  backdrop-filter: blur(12px);
}
/* The app has no blur (styles/android.css, "No frosted glass"): nearly solid. */
:is(.ph-android, [data-glass='off']) .pq-btn.is-strip,
:is(.ph-android, [data-glass='off']) .pq-stack.is-strip,
:is(.ph-android, [data-glass='off']) .pq-vslider {
  background: rgba(0, 0, 0, 0.8);
}
.pq-btn.is-strip:active {
  background: rgba(0, 0, 0, 0.62);
}
.pq-btn.is-strip.is-on {
  color: var(--accent-contrast);
  background: var(--accent);
}

.pq-text {
  font-size: 13px;
  font-weight: 600;
}
.pq-tempo {
  gap: 2px;
  font-weight: 700;
}
.pq-plugin-icon {
  font-size: 20px;
}
.pq-came:active {
  color: #f472b6;
}
.pq-btn.is-starred {
  color: var(--warn);
}

.pq-edge {
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  color: var(--warn);
}
.pq-edge.is-bar {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 12%, transparent);
}
.pq-edge.is-wide,
.pq-edge.is-bar.is-live {
  width: auto;
  padding: 0 14px 0 12px;
}
.pq-edge.is-strip {
  color: var(--warn);
}
.pq-edge.is-live {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warn) 45%, transparent);
}
.pq-edge.is-bar.is-live {
  background: color-mix(in srgb, var(--warn) 20%, transparent);
}
.pq-count {
  font-size: 12px;
}

.pq-pair {
  display: flex;
  gap: 2px;
}
/* On the bar: back on the left. */
.pq-pair.is-bar {
  flex-direction: row-reverse;
}
.pq-pair.is-strip {
  flex-direction: column;
  gap: 6px;
}

.pq-stack {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 44px;
  border-radius: 999px;
}
.pq-stack .pq-btn.is-strip {
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
}
.pq-level {
  height: 32px;
  font-size: 12px;
  font-weight: 600;
  line-height: 32px;
}
.pq-level.is-changed {
  color: var(--accent-light);
}

.pq-vslider {
  position: relative;
  width: 44px;
  overflow: hidden;
  border-radius: 999px;
  touch-action: none;
  cursor: ns-resize;
}
.pq-vslider:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.pq-vfill {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--accent) 75%, transparent);
  transition: height 80ms linear;
}
.pq-vslider.is-dragging .pq-vfill {
  transition: none;
}
/* 100%: where the script plays as written. */
.pq-vmark {
  position: absolute;
  left: 10px;
  right: 10px;
  height: 2px;
  border-radius: 1px;
  background: rgba(255, 255, 255, 0.55);
}
.pq-vlabel {
  position: absolute;
  top: 10px;
  left: 0;
  right: 0;
  font-size: 11.5px;
  font-weight: 600;
  text-align: center;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
}
.pq-vicon {
  position: absolute;
  bottom: 12px;
  left: 50%;
  font-size: 16px;
  transform: translateX(-50%);
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6));
}
</style>
