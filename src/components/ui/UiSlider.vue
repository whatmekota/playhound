<script setup lang="ts">
import { computed } from 'vue'

/**
 * Labelled range control.
 *
 * The header row shows the label and the formatted value; the track fills up to
 * the thumb in the accent colour (or `tone`). With `reset` given, a small
 * reset button shows beside the value while it differs, and a double-click
 * on the track does the same, which is how audio software behaves.
 */
const props = withDefaults(defineProps<{
  min?: number
  max?: number
  step?: number
  label?: string
  /** Appended to the displayed value. */
  unit?: string
  /** Custom display formatting; wins over unit. */
  format?: (v: number) => string
  /** The value the reset button and a double-click go back to. */
  reset?: number
  disabled?: boolean
  tone?: 'accent' | 'info' | 'ok' | 'warn' | 'danger'
  /** `glass` is for sliders drawn over video: white on a see-through track, the same in every theme. */
  variant?: 'default' | 'glass'
  /** Hide the value readout. */
  hideValue?: boolean
  hint?: string
}>(), {
  min: 0,
  max: 1,
  step: 0.01,
  tone: 'accent',
  variant: 'default',
})

const model = defineModel<number>({ required: true })

const pct = computed(() => {
  const span = props.max - props.min
  return span > 0 ? Math.max(0, Math.min(100, ((model.value - props.min) / span) * 100)) : 0
})

const display = computed(() => {
  if (props.format)
    return props.format(model.value)
  const decimals = props.step >= 1 ? 0 : Math.min(3, String(props.step).split('.')[1]?.length ?? 0)
  return `${Number(model.value).toFixed(decimals)}${props.unit ?? ''}`
})

const TONE = { accent: 'var(--accent)', info: 'var(--info)', ok: 'var(--ok)', warn: 'var(--warn)', danger: 'var(--danger)' }

function onInput(e: Event) {
  model.value = Number((e.target as HTMLInputElement).value)
}

/** Away from its reset value by more than rounding: the reset button shows. */
const canReset = computed(() =>
  props.reset !== undefined && !props.disabled && Math.abs(model.value - props.reset) > Math.max(1e-9, props.step / 1000),
)

function onReset() {
  if (props.reset !== undefined && !props.disabled)
    model.value = props.reset
}
</script>

<template>
  <label class="flex flex-col gap-1 min-w-0" :class="disabled ? 'opacity-45' : ''">
    <div v-if="label || !hideValue" class="flex gap-2 items-baseline justify-between">
      <span v-if="label" class="label truncate" :class="variant === 'glass' ? 'ui-slider-on-video opacity-80' : ''">{{ label }}</span>
      <span v-if="!hideValue || canReset" class="flex shrink-0 gap-1 items-center self-center" :class="label ? '' : 'ml-auto'">
        <!-- Double-click on the track does the same; this one can be found, and works with a finger. -->
        <button
          v-if="canReset"
          v-tip="'Reset'"
          type="button"
          class="ui-slider-reset focusable rounded-[var(--radius-xs)] center h-4 w-4 transition-colors"
          :class="variant === 'glass' ? 'ui-slider-on-video opacity-70 hover:opacity-100' : 'text-fg-faint hover:text-fg hover:bg-fg/8'"
          aria-label="Reset"
          @click.prevent="onReset"
        >
          <span class="i-carbon-reset text-[11px]" />
        </button>
        <span v-if="!hideValue" class="text-[11.5px] num" :class="variant === 'glass' ? 'ui-slider-on-video' : 'text-fg'">{{ display }}</span>
      </span>
    </div>
    <input
      type="range"
      class="ui-slider w-full"
      :class="variant === 'glass' ? 'is-glass' : ''"
      :min="min" :max="max" :step="step"
      :value="model"
      :disabled="disabled"
      :style="{ '--pct': `${pct}%`, '--tone': TONE[tone] }"
      @input="onInput"
      @dblclick="onReset"
    >
    <span v-if="hint" class="hint">{{ hint }}</span>
  </label>
</template>

<style scoped>
.ui-slider::-webkit-slider-runnable-track {
  background: linear-gradient(
    to right,
    var(--tone) 0%,
    var(--tone) var(--pct),
    var(--bg-700) var(--pct),
    var(--bg-700) 100%
  );
}
.ui-slider.is-glass::-webkit-slider-runnable-track {
  background: linear-gradient(
    to right,
    var(--on-video, #fff) 0%,
    var(--on-video, #fff) var(--pct),
    rgba(255, 255, 255, 0.25) var(--pct),
    rgba(255, 255, 255, 0.25) 100%
  );
}
.ui-slider.is-glass::-webkit-slider-thumb {
  background: var(--on-video, #fff);
}
.ui-slider-on-video {
  color: var(--on-video, #fff);
}
</style>
