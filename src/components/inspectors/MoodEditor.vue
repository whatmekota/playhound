<script setup lang="ts">
import type { StrokeShape } from '~/lib/motionMath'
import type { MoodStyle } from '~/lib/sessionMoods'
import { computed, ref, watch } from 'vue'
import { useSessionMood } from '~/composables/useSessionMood'
import { lerp } from '~/lib/motionMath'
import { CUSTOM_MOOD_ICONS, DEFAULT_BUILD, MOOD_LIMITS, MOOD_NAME_MAX, MOOD_SHAPES, PLAIN_STYLE } from '~/lib/sessionMoods'
import { useMotionStore } from '~/stores/motionStore'

/**
 * Changes one of the user's own moods (lib/sessionMoods), in place: every
 * slider is saved as it moves and the mood, if it is running, moves that way
 * at once, so it can be tuned by feel. The presets never come here; the
 * Motion panel offers a copy of one instead.
 *
 * The controls are the parts of a MoodStyle in plain words, kept to the
 * ranges MOOD_LIMITS allows (the store cleans whatever comes in anyway).
 * A sway's period is left as the mood had it: it is fine detail, and the
 * presets' own values carry over in a copy.
 */
const props = defineProps<{ id: string }>()
const emit = defineEmits<{ done: [], remove: [] }>()

const moods = useSessionMood()
const motion = useMotionStore()
const mood = computed(() => moods.custom.value.find(m => m.id === props.id) ?? null)
const style = computed(() => mood.value?.style ?? null)

// The name is typed into a field of its own: the stored one is tidied
// (trimmed, one line), and tidying it under the cursor would eat the space
// just typed between two words.
const name = ref(mood.value?.label ?? '')
watch(() => props.id, () => { name.value = mood.value?.label ?? '' })
watch(name, (v) => {
  if (mood.value && v.trim())
    moods.updateMood(mood.value.id, { label: v.slice(0, MOOD_NAME_MAX) })
})
function nameDone() {
  name.value = mood.value?.label ?? name.value
}

function set<K extends keyof MoodStyle>(key: K, value: MoodStyle[K]) {
  if (mood.value)
    moods.updateMood(mood.value.id, { style: { ...mood.value.style, [key]: value } })
}

type Band = 'speed' | 'depth' | 'every' | 'pauseSec' | 'build'
/** One end of a band; the other end moves along rather than crossing it. */
function setEnd(key: Band, end: 0 | 1, v: number) {
  const cur = (style.value?.[key] ?? DEFAULT_BUILD) as [number, number]
  set(key, end === 0 ? [v, Math.max(v, cur[1])] : [Math.min(cur[0], v), v])
}

const pct = (v: number) => `${Math.round(v * 100)}%`
// Speeds and depths are kept as shares of the user's own range, so a mood
// follows when that changes; shown as what they come to with it now.
const spmAt = (v: number) => `${Math.round(lerp(Math.min(motion.minSpm, motion.sessionMaxSpm), Math.max(motion.minSpm, motion.sessionMaxSpm), v))} spm`
const depthAt = (v: number) => pct(lerp(motion.minDepth, motion.maxDepth, v))
const sec = (v: number) => v < 60 ? `${Math.round(v * 10) / 10}s` : `${Math.floor(v / 60)}m${Math.round(v % 60) ? ` ${Math.round(v % 60)}s` : ''}`

/** "Climbs" as a slider: the curve's power of two, so early and late sit evenly either side of steady. */
const climb = computed(() => Math.log2(style.value?.curve ?? 1))
function setClimb(v: number) {
  set('curve', 2 ** v)
}
const climbWord = (v: number) => v < -0.15 ? 'Early' : v > 0.15 ? 'Late' : 'Steady'

const SHAPE_TEXT: Record<StrokeShape, { label: string, hint: string }> = {
  sine: { label: 'Sine', hint: 'Smooth and even' },
  ease: { label: 'Ease', hint: 'Lingers at the ends' },
  pulse: { label: 'Pulse', hint: 'Quick strike, slow return' },
  saw: { label: 'Saw', hint: 'Steady push, quick drop' },
  sharp: { label: 'Sharp', hint: 'Even speed, hard turns' },
}
const shapeOn = (s: StrokeShape) => (style.value?.shapes[s] ?? 0) > 0
/** A shape in or out of the mix; the last one stays (a mood needs one). A copied preset's weights are kept. */
function toggleShape(s: StrokeShape) {
  if (!style.value)
    return
  const shapes = { ...style.value.shapes }
  if (shapeOn(s)) {
    delete shapes[s]
    if (!Object.values(shapes).some(w => (w ?? 0) > 0))
      return
  }
  else {
    shapes[s] = 2
  }
  set('shapes', shapes)
}

function setBuild(on: boolean) {
  if (!mood.value)
    return
  const next: MoodStyle = { ...mood.value.style }
  if (on)
    next.build = [DEFAULT_BUILD[0], DEFAULT_BUILD[1]]
  else
    delete next.build
  moods.updateMood(mood.value.id, { style: next })
}
</script>

<template>
  <div v-if="mood && style" class="p-2.5 well flex flex-col gap-3">
    <div class="flex flex-col gap-1.5">
      <UiInput v-model="name" label="Name" placeholder="My mood" @enter="nameDone" @escape="nameDone" @focusout="nameDone" />
      <div class="flex flex-wrap gap-1" role="radiogroup" aria-label="Icon">
        <button
          v-for="icon in CUSTOM_MOOD_ICONS"
          :key="icon"
          type="button"
          role="radio"
          :aria-checked="mood.icon === icon"
          :aria-label="icon.replace('i-carbon-', '').replace('-', ' ')"
          class="focusable rounded-[var(--radius-sm)] center h-7 w-7 ring-1 transition-colors"
          :class="mood.icon === icon ? 'bg-accent-soft ring-accent/40 text-accent-300' : 'ring-transparent text-fg-muted hover:text-fg hover:bg-fg/5'"
          @click="moods.updateMood(mood.id, { icon })"
        >
          <span :class="icon" class="text-[14px]" />
        </button>
      </div>
    </div>

    <div class="divider-y" />

    <div class="flex flex-col gap-2">
      <p class="eyebrow">
        Speed and depth
      </p>
      <p class="hint -mt-1">
        Within your own range (Session mapping): change that and every mood follows. As the session builds, it climbs from the first to the second.
      </p>
      <div class="gap-x-3 gap-y-2 grid grid-cols-2">
        <UiSlider :model-value="style.speed[0]" label="Slowest" :format="spmAt" :reset="PLAIN_STYLE.speed[0]" @update:model-value="setEnd('speed', 0, $event)" />
        <UiSlider :model-value="style.speed[1]" label="Fastest" :format="spmAt" :reset="PLAIN_STYLE.speed[1]" @update:model-value="setEnd('speed', 1, $event)" />
        <UiSlider :model-value="style.depth[0]" label="Shallowest" :format="depthAt" :reset="PLAIN_STYLE.depth[0]" @update:model-value="setEnd('depth', 0, $event)" />
        <UiSlider :model-value="style.depth[1]" label="Deepest" :format="depthAt" :reset="PLAIN_STYLE.depth[1]" @update:model-value="setEnd('depth', 1, $event)" />
      </div>
      <UiSlider
        :model-value="climb"
        label="Climbs"
        :min="-1"
        :max="1"
        :step="0.05"
        :reset="0"
        :format="climbWord"
        hint="Early gets near the top soon; late stays low for longer"
        @update:model-value="setClimb"
      />
    </div>

    <div class="divider-y" />

    <div class="flex flex-col gap-2">
      <p class="eyebrow">
        Moves
      </p>
      <p class="hint -mt-1">
        It keeps one way of stroking for a while, then changes to another.
      </p>
      <div class="gap-x-3 gap-y-2 grid grid-cols-2">
        <UiSlider :model-value="style.every[0]" label="Shortest move" :min="MOOD_LIMITS.every[0]" :max="MOOD_LIMITS.every[1]" :step="1" :format="sec" :reset="PLAIN_STYLE.every[0]" @update:model-value="setEnd('every', 0, $event)" />
        <UiSlider :model-value="style.every[1]" label="Longest move" :min="MOOD_LIMITS.every[0]" :max="MOOD_LIMITS.every[1]" :step="1" :format="sec" :reset="PLAIN_STYLE.every[1]" @update:model-value="setEnd('every', 1, $event)" />
        <UiSlider hint="How different the next move is: faster or slower, deeper or shallower" :model-value="style.swing" label="Each change" :min="MOOD_LIMITS.swing[0]" :max="MOOD_LIMITS.swing[1]" :format="pct" :reset="PLAIN_STYLE.swing" @update:model-value="set('swing', $event)" />
        <UiSlider hint="Seconds to slide from one move into the next" :model-value="style.glide" label="Glide" :min="MOOD_LIMITS.glide[0]" :max="MOOD_LIMITS.glide[1]" :step="0.5" :format="sec" :reset="PLAIN_STYLE.glide" @update:model-value="set('glide', $event)" />
        <UiSlider hint="A slow swell in speed within a move, so a steady stretch breathes" :model-value="style.sway" label="Sway" :min="MOOD_LIMITS.sway[0]" :max="MOOD_LIMITS.sway[1]" :format="pct" :reset="PLAIN_STYLE.sway" @update:model-value="set('sway', $event)" />
        <UiSlider hint="How far the stroke moves up or down the axis from one move to the next" :model-value="style.wander" label="Wander" :min="MOOD_LIMITS.wander[0]" :max="MOOD_LIMITS.wander[1]" :format="pct" :reset="PLAIN_STYLE.wander" @update:model-value="set('wander', $event)" />
      </div>
      <div class="flex flex-col gap-1.5">
        <span class="label">Stroke shapes</span>
        <div class="flex flex-wrap gap-1">
          <button
            v-for="s in MOOD_SHAPES"
            :key="s"
            v-tip="SHAPE_TEXT[s].hint"
            type="button"
            class="text-[11.5px] font-medium px-2.5 focusable rounded-full h-6 pressable"
            :class="shapeOn(s) ? 'bg-accent-soft text-accent-300 ring-1 ring-accent/30' : 'bg-fg/5 text-fg-muted hover:bg-fg/8 hover:text-fg'"
            :aria-pressed="shapeOn(s)"
            @click="toggleShape(s)"
          >
            {{ SHAPE_TEXT[s].label }}
          </button>
        </div>
      </div>
    </div>

    <div class="divider-y" />

    <div class="flex flex-col gap-2">
      <p class="eyebrow">
        Now and then
      </p>
      <p class="hint -mt-1">
        How often, after a move: a pause, quick short strokes at the tip, or a fast, deep burst.
      </p>
      <div class="gap-x-3 gap-y-2 grid grid-cols-2">
        <UiSlider :model-value="style.pause" label="Pauses" :min="MOOD_LIMITS.chance[0]" :max="MOOD_LIMITS.chance[1]" :format="pct" :reset="PLAIN_STYLE.pause" @update:model-value="set('pause', $event)" />
        <UiSlider :model-value="style.tease" label="Teases" :min="MOOD_LIMITS.chance[0]" :max="MOOD_LIMITS.chance[1]" :format="pct" :reset="PLAIN_STYLE.tease" @update:model-value="set('tease', $event)" />
        <UiSlider :model-value="style.burst" label="Bursts" :min="MOOD_LIMITS.chance[0]" :max="MOOD_LIMITS.chance[1]" :format="pct" :reset="PLAIN_STYLE.burst" @update:model-value="set('burst', $event)" />
      </div>
      <UiCollapse :open="style.pause > 0">
        <div class="gap-x-3 gap-y-2 grid grid-cols-2">
          <UiSlider :model-value="style.pauseSec[0]" label="Shortest pause" :min="MOOD_LIMITS.pauseSec[0]" :max="MOOD_LIMITS.pauseSec[1]" :step="0.5" :format="sec" :reset="PLAIN_STYLE.pauseSec[0]" @update:model-value="setEnd('pauseSec', 0, $event)" />
          <UiSlider :model-value="style.pauseSec[1]" label="Longest pause" :min="MOOD_LIMITS.pauseSec[0]" :max="MOOD_LIMITS.pauseSec[1]" :step="0.5" :format="sec" :reset="PLAIN_STYLE.pauseSec[1]" @update:model-value="setEnd('pauseSec', 1, $event)" />
        </div>
      </UiCollapse>
      <UiSwitch
        :model-value="!!style.build"
        size="sm"
        label="Build up, then back right off"
        hint="Climbs to the top of its speeds, stops, and starts again from low, over and over: edging, on its own."
        @update:model-value="setBuild"
      />
      <div v-if="style.build" class="gap-x-3 gap-y-2 grid grid-cols-2">
        <UiSlider :model-value="style.build[0]" label="Shortest climb" :min="MOOD_LIMITS.build[0]" :max="MOOD_LIMITS.build[1]" :step="5" :format="sec" :reset="DEFAULT_BUILD[0]" @update:model-value="setEnd('build', 0, $event)" />
        <UiSlider :model-value="style.build[1]" label="Longest climb" :min="MOOD_LIMITS.build[0]" :max="MOOD_LIMITS.build[1]" :step="5" :format="sec" :reset="DEFAULT_BUILD[1]" @update:model-value="setEnd('build', 1, $event)" />
      </div>
    </div>

    <footer class="flex gap-2 items-center">
      <UiButton size="xs" variant="ghost" icon="i-carbon-trash-can" @click="emit('remove')">
        Delete
      </UiButton>
      <span class="hint flex-1 truncate">Saved as you go</span>
      <UiButton size="sm" variant="primary" @click="emit('done')">
        Done
      </UiButton>
    </footer>
  </div>
</template>
