<script setup lang="ts">
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import { copyText } from '~/composables/useNoPicture'
import { useConvertStore } from '~/stores/convertStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'

/**
 * In place of the picture, for a video file that has none here
 * (player.noPicture): what it is, why, and the ffmpeg line that converts
 * it, or in the desktop app a button that converts it. The sound, when
 * there is any, plays on underneath; clicks go through to the player but
 * for the buttons.
 */
defineProps<{
  /** The mini player: only an icon and a word or two. */
  compact?: boolean
}>()

const player = usePlayerStore()
const playback = usePlaybackStore()
const convert = useConvertStore()
const info = computed(() => player.noPicture)
/** Converting helps (not a damaged file) and can be done from here. */
const canConvert = computed(() => !!info.value?.command && convert.canConvert(playback.currentEntry))
const short = computed(() => [info.value?.failed ? 'Won\'t play' : 'No picture', info.value?.short].filter(Boolean).join(' · '))
</script>

<template>
  <div v-if="info" class="no-picture text-center bg-black center inset-0 absolute">
    <div v-if="compact" class="text-white/70 flex flex-col gap-1.5 items-center">
      <span class="i-carbon-video-off text-[22px]" />
      <span class="text-[11.5px]">{{ short }}</span>
    </div>
    <div v-else class="px-6 flex flex-col gap-3 max-w-[460px] items-center">
      <div class="text-[22px] text-white/75 rounded-[var(--radius-lg)] bg-white/8 center h-12 w-12 ring-1 ring-white/10">
        <span class="i-carbon-video-off" />
      </div>
      <p class="text-[15px] text-white font-medium">
        {{ info.title }}
      </p>
      <p class="text-[12.5px] text-white/65 leading-relaxed">
        {{ info.detail }}
      </p>
      <UiButton
        v-if="canConvert && playback.currentEntry"
        variant="primary"
        size="sm"
        icon="i-carbon-video-chat"
        class="pointer-events-auto"
        @click="convert.openFor([playback.currentEntry])"
      >
        Convert to H.264
      </UiButton>
      <div
        v-if="info.command"
        class="py-1 pl-3 pr-1 rounded-[var(--radius-md)] bg-white/6 flex gap-1 max-w-full pointer-events-auto ring-1 ring-white/10 items-center"
      >
        <code class="text-[11.5px] text-white/80 font-mono select-text truncate">{{ info.command }}</code>
        <UiIconButton icon="i-carbon-copy" label="Copy the ffmpeg line" variant="glass" size="sm" @click="copyText(info.command)" />
      </div>
    </div>
  </div>
</template>
