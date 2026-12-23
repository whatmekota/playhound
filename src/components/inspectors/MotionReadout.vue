<script setup lang="ts">
import type { Ref } from 'vue'
import { computed } from 'vue'
import { useVideoBeat } from '~/composables/useVideoBeat'
import { useAudioStore } from '~/stores/audio'
import { useMotionStore } from '~/stores/motionStore'

/**
 * The numbers under the Motion panel's trace: rate, depth, and one more that depends on the
 * source.
 *
 * Its own component because what it shows is written on every engine tick: read here, only
 * these few numbers are rendered again, not the panel around them. It reads; it changes
 * nothing about what moves.
 *
 * `script` is the rate and travel the panel works out from its trace while a script plays,
 * handed over as refs so the panel itself never reads them.
 */
const props = defineProps<{ script: { spm: Ref<number>, travel: Ref<number> } }>()

const motion = useMotionStore()
const audio = useAudioStore()
const videoBeat = useVideoBeat()

const spm = computed(() => motion.isGenerated ? Math.round(motion.currentSpm) : props.script.spm.value)
// Whole percent, which is all that is shown: a tick that moves it less renders nothing.
const depth = computed(() => Math.round((motion.isGenerated ? motion.currentDepth : props.script.travel.value) * 100))
const nearCeiling = computed(() => motion.isGenerated && motion.currentSpm >= motion.maxSpm - 1 && motion.maxSpm > 0)

/** How the music source is stroking relative to the beat, in words. */
const subdivisionLabel = computed(() => ({
  2: 'Twice a beat',
  1: 'Every beat',
  0.5: 'Every 2 beats',
  0.25: 'Every bar',
} as Record<number, string>)[motion.musicStrokesPerBeat] ?? '')
</script>

<template>
  <div class="px-2.5 pb-2 pt-1 flex gap-4 items-end">
    <div class="flex flex-col">
      <span class="flex gap-1 items-baseline">
        <span
          class="text-[22px] tracking-[-0.02em] font-semibold num transition-colors"
          :class="nearCeiling ? 'text-warn' : 'text-fg'"
        >{{ spm }}</span>
        <span class="text-[11px] text-fg-faint">spm</span>
      </span>
      <span class="eyebrow">{{ motion.isGenerated ? 'Rate' : 'Est. rate' }}</span>
    </div>
    <div class="flex flex-col">
      <span class="text-[15px] text-fg font-semibold num">{{ depth }}%</span>
      <span class="eyebrow">{{ motion.isGenerated ? 'Depth' : 'Travel' }}</span>
    </div>
    <div v-if="motion.source === 'beat'" class="flex flex-col">
      <span class="text-[15px] text-fg font-semibold num">÷{{ motion.beatDivisor }}</span>
      <span class="eyebrow">Divisor</span>
    </div>
    <div v-else-if="motion.source === 'session'" class="flex flex-col">
      <span class="text-[15px] text-fg font-semibold capitalize">{{ audio.phase.value }}</span>
      <span class="eyebrow">Phase</span>
    </div>
    <div v-else-if="motion.source === 'music' && videoBeat.bpm.value" class="flex flex-col">
      <span class="text-[15px] text-fg font-semibold num">{{ videoBeat.bpm.value }}</span>
      <span class="eyebrow">{{ subdivisionLabel || 'BPM' }}</span>
    </div>
    <span v-if="nearCeiling" v-tip="'Held back by the speed ceiling below'" class="text-[11px] text-warn ml-auto flex gap-1 items-center">
      <span class="i-carbon-warning-alt text-[13px]" />
      At ceiling
    </span>
  </div>
</template>
