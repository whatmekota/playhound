<script setup lang="ts">
import type { ClipList } from '~/lib/clips'
import { refDebounced } from '@vueuse/core'
import { computed, nextTick, ref, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiModal from '~/components/ui/UiModal.vue'
import { toast } from '~/composables/useToast'
import { clipLength, clipMatches, rangeLabel, videoTitle } from '~/lib/clips'
import { plural } from '~/lib/entryInfo'
import { formatTime } from '~/lib/time'
import { useClipRunStore } from '~/stores/clipRunStore'
import { useClipStore } from '~/stores/clipStore'
import ClipThumb from './ClipThumb.vue'

/** "Add clips" in a clip list: tick the clips to add, from all of them. */
const list = defineModel<ClipList | null>({ default: null })

const clipStore = useClipStore()
const clipRun = useClipRunStore()

const open = computed({
  get: () => !!list.value,
  set: (v) => {
    if (!v)
      list.value = null
  },
})

const search = ref('')
const query = refDebounced(search, 100)
const picked = ref(new Set<string>())
const input = ref<InstanceType<typeof UiInput> | null>(null)

watch(list, (l) => {
  if (!l)
    return
  search.value = ''
  picked.value = new Set()
  void nextTick(() => input.value?.focus())
})

const inList = computed(() => new Set(list.value?.clipIds ?? []))
const rows = computed(() => clipStore.newestFirst.filter(c => clipMatches(c, query.value)))

function toggle(id: string) {
  if (inList.value.has(id))
    return
  const next = new Set(picked.value)
  if (next.has(id))
    next.delete(id)
  else
    next.add(id)
  picked.value = next
}

function add() {
  const l = list.value
  if (!l)
    return
  // In the order they are listed here, newest first.
  const ids = rows.value.filter(c => picked.value.has(c.id)).map(c => c.id)
  const n = clipStore.addToList(l.id, ids)
  if (n)
    toast.success(`Added ${plural(n, 'clip')}`, { detail: l.name, icon: 'i-carbon-cut', key: 'clip-list' })
  list.value = null
}
</script>

<template>
  <UiModal v-model:open="open" :title="list ? `Add clips to ${list.name}` : 'Add clips'" icon="i-carbon-cut" width="520px" flush>
    <div class="px-4 pb-2 pt-1">
      <UiInput ref="input" v-model="search" size="md" icon="i-carbon-search" placeholder="Search clips or videos" clearable />
    </div>
    <div class="px-2 pb-2 scroll-y max-h-[min(60vh,520px)]">
      <UiEmpty v-if="!rows.length" size="sm" icon="i-carbon-search" :title="clipStore.clips.length ? 'Nothing matches' : 'No clips yet'" />
      <button
        v-for="c in rows"
        :key="c.id"
        type="button"
        class="pick-row focusable"
        :class="{ 'is-picked': picked.has(c.id), 'is-in': inList.has(c.id) }"
        :disabled="inList.has(c.id)"
        :aria-pressed="picked.has(c.id) || inList.has(c.id)"
        @click="toggle(c.id)"
      >
        <span class="box center">
          <span v-if="picked.has(c.id) || inList.has(c.id)" class="i-carbon-checkmark text-[12px]" />
        </span>
        <ClipThumb :clip="c" :entry="clipRun.entryOf(c)" class="h-9 w-16" />
        <span class="text-left flex-1 min-w-0">
          <span class="text-[13px] text-fg block truncate">{{ c.label }}</span>
          <span class="text-[11.5px] text-fg-faint block truncate">{{ videoTitle(c.videoName) }} · <span class="num">{{ rangeLabel(c.start, c.end) }}</span></span>
        </span>
        <span v-if="inList.has(c.id)" class="text-[11.5px] text-fg-faint shrink-0">In the list</span>
        <span v-else class="text-[12px] text-fg-muted num shrink-0">{{ formatTime(clipLength(c)) }}</span>
      </button>
    </div>
    <template #footer>
      <UiButton variant="ghost" @click="open = false">
        Cancel
      </UiButton>
      <UiButton variant="primary" icon="i-carbon-add" :disabled="!picked.size" @click="add">
        {{ picked.size ? `Add ${plural(picked.size, 'clip')}` : 'Add' }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style scoped>
.pick-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  transition: background-color var(--dur-fast);
}
.pick-row:hover:not(:disabled) {
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.pick-row.is-picked {
  background: var(--accent-soft);
}
.pick-row.is-in {
  opacity: 0.55;
  cursor: default;
}
.box {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: var(--accent-contrast);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
}
.is-picked .box,
.is-in .box {
  background: var(--accent);
  box-shadow: none;
}
</style>
