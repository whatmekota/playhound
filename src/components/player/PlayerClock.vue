<script setup lang="ts">
import { computed } from 'vue'
import { formatTime } from '~/lib/time'
import { usePlayerStore } from '~/stores/playerStore'

/**
 * One of the player's time readouts: where it is, how long it is, or what is
 * left. A component of its own so the second ticking over re-renders this
 * one number and not the bar around it (the dock, the fullscreen bar, the
 * phone's bar).
 */
const props = defineProps<{ part: 'elapsed' | 'duration' | 'remaining' }>()

const player = usePlayerStore()
// A string only notifies when the text changes: once a second, not on every timeupdate.
const text = computed(() => {
  if (props.part === 'duration')
    return formatTime(player.videoDuration, '0:00')
  if (props.part === 'remaining')
    return `-${formatTime(Math.max(0, player.videoDuration - player.currentTime), '0:00')}`
  return formatTime(player.currentTime, '0:00')
})
</script>

<template>
  <span>{{ text }}</span>
</template>
