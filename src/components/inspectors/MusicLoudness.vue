<script setup lang="ts">
import UiProgress from '~/components/ui/UiProgress.vue'
import { useMotionStore } from '~/stores/motionStore'

/**
 * How loud the music source hears things, as a bar and a percentage.
 *
 * Its own component because the level is written many times a second: read here, only the
 * bar is rendered again, not the Motion panel around it.
 */
const motion = useMotionStore()
</script>

<template>
  <div class="flex flex-col gap-1">
    <div class="flex justify-between">
      <span class="label">Loudness</span>
      <span class="text-[11.5px] text-fg-muted num">{{ Math.round(motion.musicEnergy * 100) }}%</span>
    </div>
    <UiProgress :value="motion.musicEnergy" tone="accent" />
  </div>
</template>
