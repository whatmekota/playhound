<script setup lang="ts">
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, watchEffect } from 'vue'
import { codecNotes, noteCodec } from '~/lib/codecNotes'

/**
 * The codec of a video whose thumbnail failed, when it is one that can't
 * play here: a small "WMV" with the reason in its tooltip. Shown only in
 * the crossed-out camera's place, so its file is read only for those.
 */
const props = defineProps<{
  entry: VideoEntry
  /** The list row's tiny thumbnail. */
  compact?: boolean
}>()

watchEffect(() => noteCodec(props.entry))
const note = computed(() => codecNotes.get(props.entry.name) ?? null)
</script>

<template>
  <span
    v-if="note"
    v-tip="note.tip"
    class="codec-note text-fg-muted leading-none tracking-wide font-medium relative z-[2]"
    :class="compact ? 'text-[9px]' : 'text-[10.5px] px-1.5 py-0.5 rounded-[var(--radius-xs)] bg-fg/6'"
    :aria-label="note.tip"
  >{{ note.short }}</span>
</template>
