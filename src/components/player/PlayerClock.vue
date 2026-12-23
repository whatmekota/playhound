<script setup lang="ts">
import { computed } from 'vue'
import { playerBehaviour, setBehaviour } from '~/lib/playerBehaviour'
import { formatTime } from '~/lib/time'
import { usePlayerStore } from '~/stores/playerStore'

/**
 * One of the player's time readouts: where it is, how long it is, or what is
 * left. A component of its own so the second ticking over re-renders this
 * one number and not the bar around it (the dock, the fullscreen bar, the
 * phone's bar).
 */
const props = defineProps<{
  /** `end` is the right-hand time: the length, or what is left, as set (Player controls → Behaviour); a click switches it. */
  part: 'elapsed' | 'duration' | 'remaining' | 'end'
}>()

const player = usePlayerStore()
// A string only notifies when the text changes: once a second, not on every timeupdate.
const part = computed(() => (props.part === 'end' ? playerBehaviour.value.clock : props.part))
const text = computed(() => {
  if (part.value === 'duration')
    return formatTime(player.videoDuration, '0:00')
  if (part.value === 'remaining')
    return `-${formatTime(Math.max(0, player.videoDuration - player.currentTime), '0:00')}`
  return formatTime(player.currentTime, '0:00')
})
</script>

<template>
  <button
    v-if="props.part === 'end'"
    v-tip="part === 'duration' ? 'Click for the time left' : 'Click for the length'"
    type="button"
    class="cursor-pointer"
    :aria-label="part === 'duration' ? `Length ${text}. Show the time left` : `Time left ${text}. Show the length`"
    @click="setBehaviour({ clock: part === 'duration' ? 'remaining' : 'duration' })"
  >
    {{ text }}
  </button>
  <span v-else>{{ text }}</span>
</template>
