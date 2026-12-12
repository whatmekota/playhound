<script setup lang="ts">
import { computed } from 'vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import { useHeadphoneDelay } from '~/composables/useVideoSync'
import { clampHeadphoneDelay, HEADPHONE_DELAY_MAX_MS } from '~/lib/latency'

/**
 * Headphone delay (lib/latency.ts): wireless headphones play the sound late,
 * so every device waits that long and moves with what you hear. The Device
 * panel's Latency section, Settings → Playback and the dock's Sound button
 * are all this. `compact` drops the longer explanation, for a popover.
 */
withDefaults(defineProps<{ compact?: boolean }>(), { compact: false })

const stored = useHeadphoneDelay()
const delay = computed({
  get: () => clampHeadphoneDelay(stored.value),
  set: (v: number) => (stored.value = clampHeadphoneDelay(v)),
})
</script>

<template>
  <UiSlider
    v-model="delay"
    label="Headphone delay"
    :min="0"
    :max="HEADPHONE_DELAY_MAX_MS"
    :step="10"
    :reset="0"
    :format="v => (v ? `${v} ms` : 'Off')"
    :hint="compact
      ? 'The device waits this long for wireless headphones.'
      : 'Wireless headphones play the sound late, often 150–300 ms. The device waits this long, so it moves with what you hear; the picture can\'t wait and stays a little ahead. Leave it off for speakers and wired headphones.'"
  />
</template>
