<script setup lang="ts">
import { computed } from 'vue'

/**
 * A level: how full, how far, how much of a limit is used. Unlike UiProgress
 * it is not a task running, and unlike UiSlider it cannot be moved.
 */
const props = withDefaults(defineProps<{
  /** 0..1 */
  value: number
  label?: string
  /** The reading, on the right ("12 of 40", "63%"). */
  text?: string
  tone?: 'accent' | 'ok' | 'warn' | 'danger' | 'info'
}>(), { tone: 'accent' })

const TONE = { accent: 'var(--accent)', ok: 'var(--ok)', warn: 'var(--warn)', danger: 'var(--danger)', info: 'var(--info)' }

const level = computed(() => Number.isFinite(props.value) ? Math.max(0, Math.min(1, props.value)) : 0)
</script>

<template>
  <div class="flex flex-col gap-1 min-w-0">
    <div v-if="label || text" class="flex gap-2 items-baseline justify-between">
      <span v-if="label" class="label truncate">{{ label }}</span>
      <span v-if="text" class="text-[11.5px] text-fg num ml-auto shrink-0">{{ text }}</span>
    </div>
    <div
      class="rounded-full bg-surface-700 h-1.5 w-full overflow-hidden"
      role="meter"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="Math.round(level * 100)"
      :aria-valuetext="text"
      :aria-label="label"
    >
      <div
        class="ui-meter-fill h-full w-full origin-left"
        :style="{ transform: `scaleX(${level})`, background: TONE[tone] }"
      />
    </div>
  </div>
</template>

<style scoped>
.ui-meter-fill {
  transition: transform var(--dur-slow) var(--ease-out);
}
</style>
