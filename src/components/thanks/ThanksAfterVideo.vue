<script setup lang="ts">
import type { Nudge } from '~/lib/thanksNudges'
import { ref } from 'vue'
import { useThanksNudges } from '~/composables/useThanksNudges'
import { usePlaybackStore } from '~/stores/playbackStore'
import ThanksButtons from './ThanksButtons.vue'

/**
 * Once a video has ended with nothing after it, a quiet line under Replay:
 * liked the script? Like its thread, or say thanks there. Never while
 * something plays; at most once a day, once per video, and only for one that
 * worked for you (lib/thanksNudges afterVideoNudge). Put away with ×.
 */
const playback = usePlaybackStore()
const nudges = useThanksNudges()

// Worked out once, as the card comes up: offering it is what is remembered.
const name = playback.currentEntry?.name
const nudge = ref<Nudge | null>(name ? nudges.afterVideo(name) : null)

/** Liked or opened: done with, like one put away; it stays up until Replay or the next video. */
function acted() {
  if (nudge.value)
    nudges.done(nudge.value.id)
}

function close() {
  if (nudge.value)
    nudges.done(nudge.value.id)
  nudge.value = null
}
</script>

<template>
  <Transition name="t-pop" appear>
    <div
      v-if="nudge?.video?.thread"
      class="text-white px-3 py-2.5 rounded-[var(--radius-lg)] bg-black/60 flex flex-col gap-2 max-w-[min(92%,440px)] pointer-events-auto backdrop-blur-md"
      data-testid="thanks-after-video"
    >
      <div class="flex gap-2 items-start">
        <span class="i-carbon-favorite text-[15px] mt-0.5 opacity-80 shrink-0" />
        <div class="text-[12.5px] leading-snug flex-1 min-w-0">
          <span class="font-semibold">{{ nudge.title }}</span>
          {{ nudge.text }} {{ nudge.more }}
        </div>
        <button type="button" class="rounded opacity-70 center shrink-0 h-5 w-5 hover:opacity-100" aria-label="Put away" @click="close">
          <span class="i-carbon-close text-[14px]" />
        </button>
      </div>
      <ThanksButtons :thread="nudge.video.thread" :creator="nudge.creator" :more="false" @acted="acted" />
    </div>
  </Transition>
</template>
