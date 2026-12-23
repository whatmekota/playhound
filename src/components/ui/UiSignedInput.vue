<script setup lang="ts">
import { ref, watch } from 'vue'

/**
 * A number that may be below zero, with its sign as a button of its own.
 *
 * Phone number pads often have no minus key (Samsung's has none), so the
 * field holds the size and the button in front says + or −. Tapping it flips
 * the sign; typing a minus where the keyboard has one works too.
 */
const props = withDefaults(defineProps<{
  size?: 'sm' | 'md'
  disabled?: boolean
  /** What the number is, for screen readers: "Change in percent". */
  label?: string
  /** Typing counts once the field is left (or Enter), as a plain number field's change does; the sign button always at once. */
  lazy?: boolean
}>(), { size: 'sm' })

const model = defineModel<number>({ default: 0 })

// Kept apart from the value, so − can be tapped before there is a number to flip.
const negative = ref(model.value < 0)
watch(model, (v) => {
  if (v !== 0)
    negative.value = v < 0
})

function onInput(e: Event) {
  const el = e.target as HTMLInputElement
  const v = Number.parseFloat(el.value)
  if (!Number.isFinite(v))
    return
  if (v < 0) {
    // Typed with a minus: the sign moves to the button.
    negative.value = true
    el.value = String(-v)
  }
  const size = Math.abs(v)
  model.value = negative.value && size ? -size : size
}

/**
 * The field is left (or Enter): text that is no number ("", "-", "e") goes
 * back to the value it stands for, so the field never shows something the
 * value is not.
 */
function onChange(e: Event) {
  const el = e.target as HTMLInputElement
  if (props.lazy)
    onInput(e)
  if (!Number.isFinite(Number.parseFloat(el.value)))
    el.value = String(Math.abs(model.value))
}

function flip() {
  negative.value = !negative.value
  if (model.value)
    model.value = -model.value
}

const SIZE = { sm: 'h-7 text-[12.5px]', md: 'h-8 text-[13px]' }
</script>

<template>
  <span
    class="border border-edge-strong rounded-[var(--radius-sm)] bg-surface-900 flex min-w-0 transition-[border-color,box-shadow] items-center duration-150 focus-within:border-accent/70 focus-within:ring-3 focus-within:ring-accent-soft"
    :class="[SIZE[props.size], props.disabled ? 'opacity-45' : '']"
  >
    <button
      v-tip="negative ? 'Below zero · tap for above' : 'Above zero · tap for below'"
      type="button"
      class="text-[14px] font-medium border-r border-edge rounded-l-[var(--radius-sm)] center shrink-0 h-full w-6.5 transition-colors"
      :class="negative ? 'text-warn bg-warn/8' : 'text-fg-muted hover:text-fg hover:bg-fg/8'"
      :aria-label="negative ? 'Make it positive' : 'Make it negative'"
      :aria-pressed="negative"
      :disabled="props.disabled"
      @click="flip"
    >
      {{ negative ? '−' : '+' }}
    </button>
    <input
      type="number"
      min="0"
      inputmode="decimal"
      :value="Math.abs(model)"
      :disabled="props.disabled"
      :aria-label="props.label"
      class="text-fg num px-2 outline-none bg-transparent h-full min-w-0 w-full"
      @input="!props.lazy && onInput($event)"
      @change="onChange"
    >
  </span>
</template>
