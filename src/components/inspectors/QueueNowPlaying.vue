<script setup lang="ts">
import { computed, watch } from 'vue'
import Equaliser from '~/components/library/Equaliser.vue'
import { scriptBadge } from '~/lib/entryInfo'
import { ensureThumb } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useQueueStore } from '~/stores/queueStore'

/**
 * The Queue panel's "Now playing" card.
 *
 * Its own component because the time and the bar move with the playhead, several times a
 * second: read here, only this card is rendered again, not the list of what is up next
 * beside it. It shows; it plays nothing.
 */
const emit = defineEmits<{ menu: [e: MouseEvent] }>()

const queue = useQueueStore()
const playback = usePlaybackStore()
const player = usePlayerStore()

const nowEntry = computed(() => queue.current ?? playback.currentEntry)
/** A loose file (opened or dropped) has no library entry, only a name. */
const nowTitle = computed(() => nowEntry.value?.basename ?? player.videoPath?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? '')
const progress = computed(() => player.videoDuration > 0 ? player.currentTime / player.videoDuration : 0)

watch(nowEntry, (e) => {
  if (e)
    void ensureThumb(e)
}, { immediate: true })
</script>

<template>
  <div
    :key="playback.trackSeq"
    class="p-2.5 card flex gap-3 animate-rise items-center"
    @contextmenu.prevent="emit('menu', $event)"
  >
    <div class="rounded-[var(--radius-sm)] bg-surface-800 shrink-0 h-[54px] w-24 relative overflow-hidden">
      <img v-if="nowEntry?.thumbnailUrl" :src="nowEntry.thumbnailUrl" alt="" class="h-full w-full animate-fade-in object-cover">
      <div v-else-if="nowEntry" class="skeleton inset-0 absolute" />
      <div v-else class="text-fg-faint center inset-0 absolute">
        <span class="i-carbon-video text-[18px]" />
      </div>
      <div class="now-eq px-1 rounded-[var(--radius-xs)] flex h-4 items-center bottom-1 left-1 absolute">
        <Equaliser :playing="player.isPlaying" class="text-white" />
      </div>
    </div>
    <div class="flex-1 min-w-0">
      <p class="text-[13px] text-fg leading-snug font-medium truncate" :title="nowTitle">
        {{ nowTitle || 'Nothing loaded' }}
      </p>
      <p class="text-[11.5px] text-fg-faint mt-0.5 truncate">
        <template v-if="queue.sourceLabel">
          Playing from <span class="text-fg-muted">{{ queue.sourceLabel }}</span>
        </template>
        <template v-else-if="nowEntry && nowEntry.scriptType !== 'none'">
          {{ scriptBadge(nowEntry).long }}
        </template>
        <template v-else>
          Single video
        </template>
      </p>
      <div class="mt-2 flex gap-2 items-center">
        <div class="rounded-full bg-surface-700 flex-1 h-1 overflow-hidden">
          <div class="rounded-full bg-accent h-full transition-[width] ease-linear duration-300" :style="{ width: `${progress * 100}%` }" />
        </div>
        <span class="text-[10.5px] text-fg-faint num shrink-0">
          {{ formatTime(player.currentTime) }} / {{ formatTime(player.videoDuration) }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Over a thumbnail, so white on a dark scrim in every theme. */
.now-eq {
  background: rgba(0, 0, 0, 0.6);
}
</style>
