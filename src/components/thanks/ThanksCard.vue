<script setup lang="ts">
import type { VideoEntry } from '~/stores/libraryStore'
import { computed } from 'vue'
import { threadInfo } from '~/composables/useThreadThanks'
import { effectiveMeta } from '~/lib/entryInfo'
import { creatorKey, creatorOf } from '~/lib/libraryQuery'
import { threadOfUrl, titleFromSlug } from '~/lib/threadThanks'
import { useLibraryStore } from '~/stores/libraryStore'
import ThanksButtons from './ThanksButtons.vue'

/**
 * The playing video's thread on EroScripts, in the Scripts panel: who made the
 * script, a like for it and a way to say thanks, right where the script is
 * being tried. Shown only for a video whose info links a thread.
 */
const props = defineProps<{ entry: VideoEntry }>()

const library = useLibraryStore()

const thread = computed(() => threadOfUrl(effectiveMeta(props.entry).url))
const creator = computed(() => creatorOf(props.entry))
const title = computed(() => (thread.value ? threadInfo(thread.value)?.title ?? titleFromSlug(thread.value) : ''))
const libraryCount = computed(() => {
  const key = creator.value ? creatorKey(creator.value) : ''
  return key ? library.videos.filter(v => creatorKey(creatorOf(v)) === key).length : 0
})
</script>

<template>
  <section v-if="thread" class="p-3 card flex flex-col gap-2" data-testid="thanks-card">
    <div class="flex gap-2 items-start">
      <span class="i-carbon-forum text-[14px] text-accent-300 mt-0.5 shrink-0" />
      <div class="flex flex-1 flex-col min-w-0">
        <span v-tip="title" class="text-[12.5px] text-fg font-medium truncate">{{ title }}</span>
        <span class="hint truncate">{{ creator ? `Script by ${creator}, on EroScripts` : 'On EroScripts' }}</span>
      </div>
    </div>
    <ThanksButtons :thread="thread" :creator="creator || null" :library-count="libraryCount" />
  </section>
</template>
