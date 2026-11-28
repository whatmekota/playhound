<script setup lang="ts">
import type { Clip } from '~/lib/clips'
import type { VideoEntry } from '~/stores/libraryStore'
import { useIntersectionObserver } from '@vueuse/core'
import { computed, ref, watchEffect } from 'vue'
import { clipFrameKey, clipFrames, ensureClipFrame, ensureThumb } from '~/lib/thumbs'

/**
 * A clip's picture: a frame at its start, taken once it comes near the
 * screen (lib/thumbs.ts keeps them). The video's own picture meanwhile, and
 * for sound and videos from other apps, which have no frame to take.
 */
const props = defineProps<{ clip: Clip, entry: VideoEntry | null }>()

const el = ref<HTMLElement | null>(null)
const near = ref(false)
useIntersectionObserver(el, ([e]) => {
  if (e?.isIntersecting)
    near.value = true
}, { rootMargin: '300px' })

watchEffect(() => {
  const entry = props.entry
  if (!near.value || !entry)
    return
  if (entry.kind === 'audio' || entry.remote)
    void ensureThumb(entry)
  else
    void ensureClipFrame(entry, props.clip)
})

const src = computed(() => clipFrames.get(clipFrameKey(props.clip)) ?? props.entry?.thumbnailUrl ?? null)
</script>

<template>
  <span ref="el" class="rounded-[var(--radius-xs)] bg-surface-800 shrink-0 relative overflow-hidden">
    <img v-if="src" :src="src" alt="" class="h-full w-full animate-fade-in object-cover" draggable="false">
    <span v-else-if="!entry" class="text-fg-faint center inset-0 absolute"><span class="i-carbon-unlink text-[14px]" /></span>
    <span v-else class="skeleton inset-0 absolute" />
    <slot />
  </span>
</template>
