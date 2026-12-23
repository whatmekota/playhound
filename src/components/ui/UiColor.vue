<script setup lang="ts">
import { computed, ref } from 'vue'

/**
 * A colour, picked from a row of swatches and, with `custom`, from the
 * system's colour picker (the last, rainbow-edged swatch). The value is always
 * `#rrggbb` in lower case; an empty model (null) simply has nothing selected.
 *
 * Dragging in the system picker does not write the value on every step: the
 * model changes once, when the picker settles on a colour (its `change`).
 * Each step is offered as `preview` for a caller that wants to show it live.
 */
const props = withDefaults(defineProps<{
  swatches?: string[]
  /** Offer the system colour picker after the swatches. */
  custom?: boolean
  label?: string
}>(), { custom: true })

const emit = defineEmits<{ preview: [hex: string] }>()
const model = defineModel<string | null>()
/** The colour under the picker while it is being dragged, not yet the value. */
const dragging = ref('')

function norm(v: string | null | undefined): string {
  const s = String(v ?? '').trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(s))
    return s
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s)
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : ''
}

const value = computed(() => dragging.value || norm(model.value))
const list = computed(() => (props.swatches ?? []).map(norm).filter(Boolean))
/** The value is none of the swatches: it came from the picker. */
const isCustom = computed(() => !!value.value && !list.value.includes(value.value))

/** Black or white, whichever reads on the colour (for the tick). */
function ink(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16)
  const lin = (c: number) => {
    const x = c / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  return l > 0.36 ? '#000' : '#fff'
}

function pick(hex: string) {
  dragging.value = ''
  model.value = hex
}
function onPickerInput(e: Event) {
  const hex = norm((e.target as HTMLInputElement).value)
  if (!hex)
    return
  dragging.value = hex
  emit('preview', hex)
}
function onPickerChange(e: Event) {
  const hex = norm((e.target as HTMLInputElement).value)
  dragging.value = ''
  if (hex)
    model.value = hex
}
</script>

<template>
  <div class="flex flex-col gap-1.5 min-w-0">
    <span v-if="label" class="label">{{ label }}</span>
    <div class="flex flex-wrap gap-1.5 items-center" role="radiogroup" :aria-label="label ?? 'Colour'">
      <button
        v-for="hex in list"
        :key="hex"
        v-tip="hex"
        type="button"
        role="radio"
        :aria-checked="hex === value"
        :aria-label="hex"
        class="ui-color-swatch focusable pressable"
        :class="hex === value ? 'is-on' : ''"
        :style="{ '--c': hex }"
        @click="pick(hex)"
      >
        <span v-if="hex === value" class="i-carbon-checkmark text-[13px]" :style="{ color: ink(hex) }" />
      </button>
      <label
        v-if="custom"
        v-tip="isCustom ? `Your own colour (${value})` : 'Your own colour'"
        class="ui-color-swatch ui-color-custom pressable"
        :class="isCustom ? 'is-on' : ''"
        :style="isCustom ? { '--c': value } : undefined"
      >
        <input
          type="color"
          class="opacity-0 h-full w-full cursor-pointer inset-0 absolute"
          :value="value || '#d946ef'"
          :aria-label="label ? `${label}: your own colour` : 'Your own colour'"
          @input="onPickerInput"
          @change="onPickerChange"
        >
        <span
          class="text-[12px] pointer-events-none"
          :class="isCustom ? 'i-carbon-checkmark' : 'i-carbon-color-palette'"
          :style="{ color: isCustom ? ink(value) : undefined }"
        />
      </label>
    </div>
  </div>
</template>

<style scoped>
.ui-color-swatch {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 9999px;
  background: var(--c, var(--bg-700));
  box-shadow: inset 0 0 0 1px var(--border-strong);
  cursor: pointer;
}
.ui-color-swatch.is-on {
  /* A gap in the surface colour, then a ring in the colour itself. */
  box-shadow:
    0 0 0 2px var(--bg-850),
    0 0 0 4px var(--c, var(--accent));
}
.ui-color-custom {
  color: var(--text-muted);
  overflow: hidden;
}
.ui-color-custom:not(.is-on) {
  background: var(--bg-800);
  box-shadow: inset 0 0 0 2px transparent;
}
/* The rainbow edge that says "any colour". */
.ui-color-custom:not(.is-on)::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  padding: 2px;
  background: conic-gradient(#f43f5e, #f59e0b, #84cc16, #14b8a6, #3b82f6, #a855f7, #f43f5e);
  -webkit-mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask:
    linear-gradient(#000 0 0) content-box exclude,
    linear-gradient(#000 0 0);
  pointer-events: none;
}
.ui-color-custom:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.ui-color-custom.is-on {
  overflow: visible;
}
</style>
