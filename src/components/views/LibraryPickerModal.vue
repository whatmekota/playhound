<script setup lang="ts">
import type { VideoEntry } from '~/stores/libraryStore'
import { refDebounced } from '@vueuse/core'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { pickable } from '~/composables/useLibraryMedia'
import { matchesQuery } from '~/lib/libraryQuery'
import { vLazyThumb } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaylistStore } from '~/stores/playlistStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * Pick videos from the library for the media wall or the slideshow: search,
 * narrow to the starred ones or a playlist, tap as many as you like. They
 * come back in the order they were picked. Full screen on a phone (UiModal).
 */
const props = defineProps<{
  /** Where they go: "the wall", "the slideshow". */
  target: string
  /** Picking more than this says it may slow things down (the wall plays every one at once). */
  warnAbove?: number
}>()

const emit = defineEmits<{ pick: [entries: VideoEntry[]] }>()
const open = defineModel<boolean>('open', { default: false })

const library = useLibraryStore()
const playlists = usePlaylistStore()
const ui = useUiStore()
const compact = useCompactLayout()

const query = ref('')
/** What the list is filtered by: the typing, once it pauses. */
const searched = refDebounced(query, 120)
const source = ref('all')
/** In the order they were tapped. */
const picked = shallowRef<Set<VideoEntry>>(new Set())
const search = ref<InstanceType<typeof UiInput> | null>(null)

// A big library is searched rather than scrolled: the grid draws a page at a
// time, which keeps it light on a phone. Picking all takes every match, drawn
// or not.
const PAGE = 120
const limit = ref(PAGE)

watch(open, (v) => {
  if (!v)
    return
  query.value = ''
  limit.value = PAGE
  picked.value = new Set()
  // Not on a phone: the keyboard would cover the list before anyone asked for it.
  if (!compact.value)
    void nextTick(() => search.value?.focus())
})

const pool = computed(() => library.videos.filter(pickable))

const sources = computed(() => [
  { value: 'all', label: 'All videos' },
  ...(pool.value.some(v => v.starred) ? [{ value: 'starred', label: 'Starred' }] : []),
  ...playlists.playlists
    .filter(p => p.id !== 'favorites' && p.entries.length)
    .map(p => ({ value: `pl:${p.id}`, label: p.name })),
])

const list = computed(() => {
  let l = pool.value
  if (source.value === 'starred') {
    l = l.filter(v => v.starred)
  }
  else if (source.value.startsWith('pl:')) {
    const pl = playlists.playlists.find(p => `pl:${p.id}` === source.value)
    const names = new Set(pl?.entries.map(e => e.videoName))
    l = l.filter(v => names.has(v.name))
  }
  const q = searched.value.trim().toLowerCase()
  return q ? l.filter(v => matchesQuery(v, q)) : l
})

watch([searched, source], () => {
  limit.value = PAGE
})
const shown = computed(() => list.value.slice(0, limit.value))
const allPicked = computed(() => list.value.length > 0 && list.value.every(e => picked.value.has(e)))
const pickAllLabel = computed(() => {
  if (allPicked.value)
    return 'Clear these'
  return list.value.length > shown.value.length ? `Pick all ${list.value.length}` : 'Pick all shown'
})
const tooMany = computed(() => props.warnAbove !== undefined && picked.value.size > props.warnAbove)

function toggle(e: VideoEntry) {
  const next = new Set(picked.value)
  if (next.has(e))
    next.delete(e)
  else
    next.add(e)
  picked.value = next
}

/** Every video that matches the search and the source, shown yet or not (or none of them again). */
function pickAll() {
  const next = new Set(picked.value)
  if (allPicked.value) {
    for (const e of list.value)
      next.delete(e)
  }
  else {
    for (const e of list.value)
      next.add(e)
  }
  picked.value = next
}

function add() {
  if (!picked.value.size)
    return
  emit('pick', [...picked.value])
  open.value = false
}

function toLibrary() {
  open.value = false
  ui.openView('library')
}
</script>

<template>
  <UiModal
    v-model:open="open"
    title="Add from your library"
    :subtitle="`Pick videos for ${props.target}. They stay after playhound restarts.`"
    icon="i-carbon-video-chat"
    width="760px"
  >
    <!-- Opening the folders -->
    <div v-if="library.restoring || (library.scanning && !pool.length)" class="text-fg-muted py-12 flex flex-col gap-3 items-center">
      <UiSpinner :size="22" />
      <span class="text-[13px]">Opening your library…</span>
    </div>

    <!-- The desktop asks again before the folder can be read -->
    <UiEmpty
      v-else-if="library.needsReconnect && !pool.length"
      icon="i-carbon-folder"
      title="Your library needs your OK again"
      description="Give playhound access to your library folder once more, and its videos show up here."
    >
      <UiButton variant="primary" icon="i-carbon-folder" @click="library.reconnect()">
        Open the library folder
      </UiButton>
    </UiEmpty>

    <UiEmpty
      v-else-if="!pool.length"
      icon="i-carbon-video-chat"
      title="No videos in your library yet"
      description="Add a folder in the Library, and its videos can go on the wall and into the slideshow."
    >
      <UiButton variant="primary" icon="i-carbon-folder-add" @click="toLibrary">
        Go to the Library
      </UiButton>
    </UiEmpty>

    <div v-else class="flex flex-col gap-3">
      <!-- Search and source stay put while the grid scrolls under them. -->
      <div class="pb-2 pt-0.5 bg-surface-850 flex flex-wrap gap-2 items-end top-0 sticky z-10">
        <UiInput
          ref="search"
          v-model="query"
          class="flex-[2_1_220px]"
          icon="i-carbon-search"
          placeholder="Search names, creators and tags"
          size="md"
          clearable
          @enter="shown.length === 1 && toggle(shown[0])"
        />
        <UiSelect v-if="sources.length > 1" v-model="source" :options="sources" size="md" class="flex-[1_1_140px]" />
      </div>

      <p v-if="!list.length" class="text-[13px] text-fg-muted py-10 text-center">
        Nothing matches “{{ query.trim() }}”.
      </p>

      <div v-else class="gap-2.5 grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))]">
        <button
          v-for="e in shown"
          :key="e.path"
          type="button"
          class="group text-left focusable rounded-[var(--radius-md)] pressable"
          :aria-pressed="picked.has(e)"
          @click="toggle(e)"
        >
          <span
            v-lazy-thumb="e"
            class="rounded-[var(--radius-sm)] bg-surface-800 aspect-video block relative overflow-hidden"
            :class="picked.has(e) ? 'ring-2 ring-accent' : 'ring-1 ring-edge group-hover:ring-edge-strong'"
          >
            <img v-if="e.thumbnailUrl" :src="e.thumbnailUrl" alt="" class="h-full w-full animate-fade-in object-cover" draggable="false">
            <span v-else class="text-fg-faint center inset-0 absolute"><span class="i-carbon-video text-[20px]" /></span>
            <span v-if="e.duration" class="text-[10.5px] text-white num px-1 rounded-[var(--radius-xs)] bg-black/60 bottom-1 right-1 absolute">{{ formatTime(e.duration) }}</span>
            <span
              class="rounded-full center h-5 w-5 transition-colors left-1.5 top-1.5 absolute"
              :class="picked.has(e) ? 'bg-accent text-accent-contrast' : 'bg-black/35 ring-1 ring-white/60'"
            >
              <span v-if="picked.has(e)" class="i-carbon-checkmark text-[12px]" />
            </span>
          </span>
          <span class="text-[12px] mt-1 px-0.5 block truncate" :class="picked.has(e) ? 'text-fg' : 'text-fg-muted'" :title="e.name">{{ e.basename }}</span>
        </button>
      </div>

      <div v-if="list.length > shown.length" class="flex flex-col gap-2 items-center">
        <p class="hint text-center">
          Showing {{ shown.length }} of {{ list.length }}. Search to narrow it, or
        </p>
        <UiButton size="sm" variant="secondary" @click="limit += PAGE">
          Show {{ Math.min(PAGE, list.length - shown.length) }} more
        </UiButton>
      </div>
    </div>

    <template #footer>
      <UiButton v-if="list.length" variant="ghost" size="sm" @click="pickAll">
        {{ pickAllLabel }}
      </UiButton>
      <span class="text-[12px] mr-auto self-center" :class="tooMany ? 'text-warn' : 'hidden'" role="status">
        <template v-if="tooMany">They all play at once on {{ props.target }}: this many may slow it down.</template>
      </span>
      <UiButton variant="ghost" @click="open = false">
        Cancel
      </UiButton>
      <UiButton variant="primary" icon="i-carbon-add" :disabled="!picked.size" @click="add">
        {{ picked.size ? `Add ${picked.size}` : 'Add' }}
      </UiButton>
    </template>
  </UiModal>
</template>
