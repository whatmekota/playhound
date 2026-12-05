<script setup lang="ts">
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, ref } from 'vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import { useLibraryStore } from '~/stores/libraryStore'

/**
 * Picks one video from the library for a rule to play, by searching. Kept
 * by its file name, as playlists keep theirs, with its title for when the
 * library no longer has it.
 */
const props = defineProps<{
  video?: string
  label?: string
}>()

const emit = defineEmits<{ pick: [{ video: string, label: string }] }>()

const library = useLibraryStore()
const search = ref('')

/** Enough to scroll through; a search narrows a big library down. */
const SHOWN = 80

const matches = computed(() => {
  const q = search.value.trim().toLowerCase()
  return q
    ? library.videos.filter(v => v.basename.toLowerCase().includes(q) || v.path.toLowerCase().includes(q))
    : library.videos
})
const rows = computed(() => matches.value.slice(0, SHOWN))
const current = computed(() => (props.video ? library.videos.find(v => v.name === props.video) ?? null : null))

function folderOf(v: VideoEntry): string {
  const parts = v.path.split('/')
  return parts.length > 1 ? parts.slice(0, -1).join(' / ') : ''
}

function pick(v: VideoEntry, close: () => void) {
  emit('pick', { video: v.name, label: v.basename })
  search.value = ''
  close()
}
</script>

<template>
  <UiPopover placement="bottom" align="start" flush width="min(340px, 92vw)">
    <template #trigger="{ toggle, open }">
      <button
        type="button"
        class="text-[12.5px] pl-2.5 pr-2 text-left focusable border border-edge-strong rounded-[var(--radius-sm)] bg-surface-800 flex gap-2 h-7 w-full transition-colors items-center hover:bg-surface-700"
        :aria-expanded="open"
        @click="toggle"
      >
        <span class="i-carbon-video text-[13px] text-fg-faint shrink-0" />
        <span class="flex-1 min-w-0 truncate" :class="props.video ? 'text-fg' : 'text-fg-faint'">
          {{ current?.basename ?? (props.label || 'Pick a video') }}
        </span>
        <span class="i-carbon-chevron-down text-[12px] text-fg-faint shrink-0" />
      </button>
    </template>
    <template #default="{ close }">
      <div class="p-2">
        <UiInput v-model="search" icon="i-carbon-search" placeholder="Search the library" clearable />
      </div>
      <div class="px-1 pb-1 scroll-y max-h-[min(50vh,360px)]">
        <UiEmpty
          v-if="!rows.length"
          size="sm"
          icon="i-carbon-search"
          :title="library.videos.length ? 'Nothing matches' : 'The library is empty'"
        />
        <button
          v-for="v in rows"
          :key="v.name"
          type="button"
          class="px-2 py-1.5 text-left focusable rounded-[var(--radius-sm)] flex flex-col w-full transition-colors hover:bg-fg/5"
          :class="v.name === props.video ? 'bg-accent-soft' : ''"
          @click="pick(v, close)"
        >
          <span class="text-[12.5px] text-fg truncate">{{ v.basename }}</span>
          <span v-if="folderOf(v)" class="text-[11px] text-fg-faint truncate">{{ folderOf(v) }}</span>
        </button>
        <p v-if="matches.length > SHOWN" class="hint px-2 py-1.5">
          {{ SHOWN }} of {{ matches.length }} shown. Search to find the rest.
        </p>
      </div>
    </template>
  </UiPopover>
</template>
