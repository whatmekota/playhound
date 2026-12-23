<script setup lang="ts">
import { computed } from 'vue'
import { useGamepadStatus } from '~/composables/useGamepadStatus'
import { useMotionStore } from '~/stores/motionStore'

/**
 * The live stick values in the Motion panel's Gamepad section.
 *
 * Its own component because the pad's axes are replaced on every animation frame: read here,
 * only these bars are rendered again, not the panel around them. It shows what the pad
 * reports; what the pad does is useGamepad's business.
 */
const pad = useGamepadStatus()
const motion = useMotionStore()

function stickBar(v: number) {
  const half = Math.min(1, Math.abs(v)) * 50
  return v >= 0 ? { left: '50%', width: `${half}%` } : { right: '50%', width: `${half}%` }
}
const sticks = computed(() => [
  { label: 'Left Y', value: -(pad.axes.value[1] ?? 0), role: motion.manualMode === 'direct' ? 'Position' : 'Rate' },
  { label: 'Right Y', value: -(pad.axes.value[3] ?? 0), role: 'Depth' },
])
</script>

<template>
  <div v-for="s in sticks" :key="s.label" class="text-[11px] flex gap-2 items-center">
    <span class="text-fg-muted shrink-0 w-12">{{ s.label }}</span>
    <div class="rounded-full bg-surface-700 flex-1 h-1.5 relative overflow-hidden">
      <div class="bg-edge-strong w-px inset-y-0 left-1/2 absolute" />
      <div class="rounded-full bg-accent inset-y-0 absolute" :style="stickBar(s.value)" />
    </div>
    <span class="text-fg-faint num text-right w-9">{{ s.value.toFixed(2) }}</span>
    <span class="text-fg-faint text-right w-12">{{ s.role }}</span>
  </div>
  <p v-if="pad.mapping.value && pad.mapping.value !== 'standard'" class="hint text-warn">
    This pad reports a non-standard layout, so the sticks may sit on other axes:
    <span class="num">{{ pad.axes.value.map(a => a.toFixed(1)).join(', ') }}</span>
  </p>
</template>
