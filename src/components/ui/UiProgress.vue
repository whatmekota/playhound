<script setup lang="ts">
import { computed } from 'vue'

/** Thin progress bar. Omit `value` for an indeterminate shimmer. */
const props = withDefaults(defineProps<{
  /** 0..1 */
  value?: number
  tone?: 'accent' | 'ok' | 'warn' | 'danger' | 'info'
}>(), { tone: 'accent' })

const TONE = { accent: 'var(--accent)', ok: 'var(--ok)', warn: 'var(--warn)', danger: 'var(--danger)', info: 'var(--info)' }

const level = computed(() => props.value === undefined || !Number.isFinite(props.value) ? 0 : Math.max(0, Math.min(1, props.value)))
</script>

<template>
  <div
    class="rounded-full bg-surface-700 h-1 w-full overflow-hidden"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="value === undefined ? undefined : Math.round(level * 100)"
  >
    <!-- Full width, slid in from the left: a transform, so no layout per step. -->
    <div
      v-if="value !== undefined"
      class="ui-progress-fill rounded-full h-full w-full"
      :style="{ transform: `translateX(${(level - 1) * 100}%)`, background: TONE[tone] }"
    />
    <div v-else class="keep-motion skeleton h-full w-full" :style="{ background: `linear-gradient(90deg, transparent, ${TONE[tone]}, transparent)`, backgroundSize: '200% 100%' }" />
  </div>
</template>

<style scoped>
.ui-progress-fill {
  transition: transform var(--dur-slow) var(--ease-out);
}
</style>
