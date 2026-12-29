<script setup lang="ts">
/**
 * Settings → Edges and finishes: edges on or off, a ready-made kind, and each
 * part of one (how fast it backs off, how far, how long it holds, how long it
 * takes to build back up), with a picture of the shape; what vibration does
 * meanwhile, for a stroker and a vibrator used together; and how far back a
 * finish is marked, for the seconds it takes to reach the key.
 */
import type { EdgeVibe } from '~/lib/edging'
import { computed } from 'vue'
import UiField from '~/components/ui/UiField.vue'
import UiKbd from '~/components/ui/UiKbd.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { coolAfterFinish } from '~/composables/useRules'
import { EDGE_PRESETS, EDGE_VIBES, edgeShape, fallOf, MIN_FALL_SEC, presetOf, withPreset } from '~/lib/edging'
import { MAX_FINISH_BACK } from '~/lib/sessionLog'
import { DEFAULT_EDGE, useSessionControlStore } from '~/stores/sessionControlStore'

const control = useSessionControlStore()
const s = computed(() => control.settings)

const CUSTOM = 'custom'
const preset = computed(() => presetOf(s.value))
const options = computed(() => [
  ...EDGE_PRESETS.map(p => ({ value: p.id, label: p.label })),
  ...(preset.value ? [] : [{ value: CUSTOM, label: 'Your own' }]),
])
const presetModel = computed({
  get: () => preset.value?.id ?? CUSTOM,
  set: (id: string) => {
    const p = EDGE_PRESETS.find(x => x.id === id)
    if (p)
      control.settings = withPreset(control.settings, p)
  },
})

function field<K extends 'fallSec' | 'depth' | 'cooldownSec' | 'rebuildSec'>(key: K) {
  return computed({
    get: () => (key === 'fallSec' ? fallOf(s.value) : s.value[key]),
    set: (v: number) => { control.settings = { ...control.settings, [key]: v } },
  })
}
const fall = field('fallSec')
const depth = field('depth')
const hold = field('cooldownSec')
const rebuild = field('rebuildSec')

/** What vibration does meanwhile; an older saved setting has none and backs off. */
const vibe = computed(() => EDGE_VIBES.find(v => v.value === s.value.vibe) ?? EDGE_VIBES[0])
const vibeModel = computed({
  get: () => vibe.value.value,
  set: (v: EdgeVibe) => { control.settings = { ...control.settings, vibe: v } },
})
const vibeOptions = EDGE_VIBES.map(v => ({ value: v.value, label: v.label }))

const finishBack = computed({
  get: () => control.finishBackSec,
  set: (v: number) => { control.finishBackSec = v },
})
const backLabel = (v: number) => (v ? `${v} s` : 'Off')

const enabled = computed({
  get: () => s.value.enabled,
  set: (on: boolean) => { control.settings = { ...control.settings, enabled: on } },
})

const secs = (v: number) => (v < 10 ? `${Math.round(v * 10) / 10} s` : `${Math.round(v)} s`)
const fallLabel = (v: number) => (v < 0.05 ? 'At once' : secs(v))
const howFar = (v: number) => (v >= 0.995 ? 'Stops' : `Leaves ${Math.round((1 - v) * 100)}%`)

/** The shape over the whole edge: intensity against time, the hold shaded. */
const W = 300
const H = 56
const shape = computed(() => edgeShape(s.value, W, H))
</script>

<template>
  <div class="px-4 py-3 card flex flex-col gap-3">
    <UiSwitch
      v-model="enabled"
      label="Edges"
      :hint="enabled
        ? 'Backs everything off for a while, then builds again: the motion, vibration, e-stim and the session sound. Called with E, the edge buttons, the phone, a rule, a programme or the heart-rate guard.'
        : 'Off: nothing calls an edge, and the edge buttons are gone. Programmes still follow their own arc.'"
    />
    <p v-if="enabled" class="hint">
      <UiKbd>E</UiKbd> calls one; pressing it again while one runs holds it longer.
    </p>
  </div>

  <div v-if="enabled" class="px-4 py-3 card flex flex-col gap-3">
    <UiField label="What an edge does" :hint="preset?.hint ?? 'Your own settings, below.'">
      <UiSegmented v-model="presetModel" :options="options" size="xs" />
    </UiField>

    <div class="rounded-[var(--radius-sm)] bg-surface-950/70 h-14 ring-1 ring-edge relative overflow-hidden" aria-hidden="true">
      <svg class="h-full w-full inset-0 absolute" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none">
        <rect :x="shape.holdFrom" y="0" :width="Math.max(0, shape.holdTo - shape.holdFrom)" :height="H" class="fill-accent/10" />
        <path :d="shape.line" fill="none" class="stroke-accent" stroke-width="2" vector-effect="non-scaling-stroke" />
      </svg>
    </div>
    <!-- Under the graph, not on it: the curve ran through the words. -->
    <p class="text-[10.5px] text-fg-faint num m-0 text-right -mt-1.5">
      {{ secs(shape.total) }} in all
    </p>

    <UiSlider
      v-model="fall"
      label="Backs off in"
      :min="MIN_FALL_SEC" :max="3" :step="0.1" :reset="DEFAULT_EDGE.fallSec"
      :format="fallLabel"
      hint="How fast it comes down once called. Quicker is a sharper stop for the device; at 0 it drops the moment you call it."
    />
    <UiSlider
      v-model="depth"
      label="How far down"
      :min="0.5" :max="1" :step="0.05" :reset="DEFAULT_EDGE.depth"
      :format="howFar"
      hint="At 100% everything stops; lower leaves some movement going."
    />
    <UiSlider
      v-model="hold"
      label="Holds for"
      :min="0" :max="90" :step="1" :reset="DEFAULT_EDGE.cooldownSec"
      :format="secs"
      hint="How long it stays down. I'm OK (on the phone, or the edge badge) ends it early."
    />
    <UiSlider
      v-model="rebuild"
      label="Builds back up over"
      :min="0" :max="90" :step="1" :reset="DEFAULT_EDGE.rebuildSec"
      :format="secs"
    />
  </div>

  <div v-if="enabled" class="px-4 py-3 card flex flex-col gap-3">
    <UiField label="Vibration during an edge" :hint="vibe.hint">
      <UiSelect v-model="vibeModel" :options="vibeOptions" />
    </UiField>
  </div>

  <div id="settings-finish-back" class="px-4 py-3 card flex flex-col gap-3">
    <UiSlider
      v-model="finishBack"
      label="Mark finishes this much earlier"
      :min="0" :max="MAX_FINISH_BACK" :step="1" :reset="0"
      :format="backLabel"
      hint="Nobody gets to the key or the menu right on time. A finish you mark goes this far back: on the video's timeline, in Bookmarks and in Stats → History, with the heart rate and pace from then."
    />
    <p class="hint">
      For <UiKbd>C</UiKbd>, the I came button, the phone and the gamepad alike.
    </p>
    <div class="divider-y" />
    <UiSwitch
      v-model="coolAfterFinish"
      label="Cool down after I came"
      hint="Marking a finish also eases the intensity down over 20 seconds, then pauses. Undo takes it back while it eases. How long is in the Rules panel (On finish → cool down and pause)."
    />
  </div>
</template>
