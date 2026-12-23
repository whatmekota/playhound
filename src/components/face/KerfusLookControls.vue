<script setup lang="ts">
import type { KerfusColor } from '~/lib/kerfus'
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiField from '~/components/ui/UiField.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { faceScreenSettings } from '~/composables/useFaceScreen'
import { KERFUS_COLORS } from '~/lib/kerfus'
import { DEFAULT_LOOK } from '~/lib/kerfusLook'

/**
 * How Kerfus is painted on a screen: colour, eyes, blinking, the dot matrix.
 * Used in the Face panel and in the floating window's own popover (the
 * Android app has no Face panel). None of it reaches the CYD, which has its
 * own menu; what he feels is KerfusMoodControls.
 */
const cfg = faceScreenSettings()

const COLORS: { value: KerfusColor | 'accent', label: string, css: string }[] = [
  ...(Object.entries(KERFUS_COLORS) as [KerfusColor, string][]).map(([value, css]) => ({ value, label: value[0].toUpperCase() + value.slice(1), css })),
  // Two-tone, so it is not taken for one more fixed colour.
  { value: 'accent', label: 'The theme\'s accent', css: 'linear-gradient(135deg, var(--accent) 50%, color-mix(in srgb, var(--accent) 55%, white) 50%)' },
]

const opts = <T extends string>(...labels: [T, string][]) => labels.map(([value, label]) => ({ value, label }))
const EYES = opts(['small', 'Small'], ['normal', 'Normal'], ['big', 'Big'])
const PUPILS = opts(['round', 'Round'], ['slit', 'Slit'], ['none', 'None'])
const HEARTS = opts(['never', 'Never'], ['flustered', 'Flustered'], ['always', 'Always'])
const BLINKS = opts(['never', 'Never'], ['slow', 'Slow'], ['normal', 'Normal'], ['often', 'Often'])
const DOTS = opts(['fine', 'Fine'], ['normal', 'Normal'], ['coarse', 'Coarse'])

const changed = computed(() => (Object.keys(DEFAULT_LOOK) as (keyof typeof DEFAULT_LOOK)[]).some(k => cfg.value[k] !== DEFAULT_LOOK[k]))
function reset() {
  // The mood is not the look's to reset.
  cfg.value = { ...DEFAULT_LOOK, mood: cfg.value.mood }
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <p class="hint">
      How he is drawn in the face window and floating. The CYD has its own menu.
    </p>

    <div class="flex gap-2 items-center" role="radiogroup" aria-label="Colour">
      <span class="text-[13px] text-fg mr-auto">Colour</span>
      <button
        v-for="c in COLORS"
        :key="c.value"
        v-tip="c.label"
        type="button"
        role="radio"
        :aria-checked="cfg.color === c.value"
        :aria-label="c.label"
        class="focusable rounded-full h-5 w-5 transition-shadow"
        :class="cfg.color === c.value ? 'ring-2 ring-fg ring-offset-2 ring-offset-surface-850' : 'opacity-70 hover:opacity-100'"
        :style="{ background: c.css }"
        @click="cfg.color = c.value"
      />
    </div>

    <UiField label="Eyes">
      <UiSegmented v-model="cfg.eyes" :options="EYES" size="xs" />
    </UiField>
    <UiField label="Pupils">
      <UiSegmented v-model="cfg.pupil" :options="PUPILS" size="xs" />
    </UiField>
    <UiField label="Heart eyes" :hint="cfg.hearts === 'flustered' ? 'In place of the flustered face' : undefined">
      <UiSegmented v-model="cfg.hearts" :options="HEARTS" size="xs" />
    </UiField>
    <UiField label="Blinking" stacked>
      <UiSegmented v-model="cfg.blink" :options="BLINKS" size="xs" block />
    </UiField>

    <UiSwitch v-model="cfg.followStroke" size="sm" label="Eyes follow the stroke" />
    <UiSwitch v-model="cfg.bob" size="sm" label="Bob with the rhythm" />
    <UiSwitch v-model="cfg.glow" size="sm" label="Glow" />
    <UiSwitch v-model="cfg.led" size="sm" label="Dot-matrix look" hint="Like the robot's screen, once he is big enough for the dots" />
    <UiField v-if="cfg.led" label="Dots">
      <UiSegmented v-model="cfg.dot" :options="DOTS" size="xs" />
    </UiField>
    <UiSwitch v-model="cfg.lines" size="sm" label="Lines from rules" hint="What a rule tells him to say, under the face" />
    <UiSwitch v-model="cfg.status" size="sm" label="Hints in the face window" hint="How to go full screen and close, along the bottom" />

    <UiButton size="xs" variant="ghost" icon="i-carbon-reset" class="self-start" :disabled="!changed" @click="reset">
      Reset look
    </UiButton>
  </div>
</template>
