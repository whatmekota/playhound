<script setup lang="ts">
import type { useTopicFilters } from '~/composables/useTopicFilters'
import { computed, ref, watch } from 'vue'

/**
 * The author filter, beside the search: a picker listing every author the app has seen (the topic
 * index, not only the list on screen) with their picture and how many of their posts it knows,
 * a search of the forum's users for anyone else, and the chosen ones as removable chips. It is
 * the "creators" field of the filters, so a saved view and Clear filters keep covering it.
 * Picking one emits `picked`: the view moves to a list that holds all their posts and fetches
 * them (EroScriptsView).
 */
const props = defineProps<{
  f: ReturnType<typeof useTopicFilters>
  /** Usernames on the forum matching what was typed. */
  findOnForum?: (term: string) => Promise<string[]>
  /** Authors whose posts are being fetched (lowercase). */
  fetching?: ReadonlySet<string>
}>()
const emit = defineEmits<{ picked: [value: string] }>()

/** Chips shown before the rest fold into "+N". */
const CHIPS = 3
/** Rows drawn at once; typing narrows the rest. */
const ROWS = 60

const open = ref(false)
const q = ref('')
const picked = computed(() => props.f.filters.value.creators)
/** Spellings of names found on the forum, kept for their chips. */
const found = ref(new Map<string, string>())
/** The forum's own spelling of each chosen name (the filter keeps them lowercase). */
const spelled = computed(() => {
  if (!picked.value.length)
    return new Map<string, string>()
  const m = new Map(found.value)
  for (const x of props.f.facetsEverywhere('creators'))
    m.set(x.value, x.label)
  return m
})
const rows = computed(() => {
  if (!open.value)
    return []
  const needle = q.value.trim().toLowerCase()
  return props.f.facetsEverywhere('creators').filter(x => !needle || x.label.toLowerCase().includes(needle))
})
const isPicked = (value: string) => picked.value.includes(value)

function pick(value: string) {
  const adding = !isPicked(value)
  props.f.toggle('creators', value)
  if (adding)
    emit('picked', value)
}

// ─── Anyone else, from the forum ──────────────────────────────────────────────
const forum = ref<{ term: string, names: string[] } | null>(null)
const forumBusy = ref(false)
const forumFailed = ref(false)
watch(q, () => {
  forum.value = null
  forumFailed.value = false
})
/** Names the forum found that aren't listed already. */
const forumRows = computed(() => {
  const listed = new Set(rows.value.map(x => x.value))
  return (forum.value?.names ?? []).filter(n => !listed.has(n.toLowerCase()))
})
async function searchForum() {
  const term = q.value.trim()
  if (!props.findOnForum || term.length < 2 || forumBusy.value)
    return
  forumBusy.value = true
  forumFailed.value = false
  try {
    const names = await props.findOnForum(term)
    if (q.value.trim() === term)
      forum.value = { term, names }
  }
  catch {
    forumFailed.value = true
  }
  finally {
    forumBusy.value = false
  }
}
function pickFromForum(name: string) {
  found.value = new Map(found.value).set(name.toLowerCase(), name)
  pick(name.toLowerCase())
}
</script>

<template>
  <div class="flex gap-1.5 min-w-0 items-center">
    <UiPopover v-model:open="open" align="start" width="300px">
      <template #trigger="{ toggle, open: isOpen }">
        <UiButton
          v-tip="'Only posts by these authors: every post of theirs the app has seen, and their latest from the forum'"
          size="md"
          variant="secondary"
          icon="i-carbon-user"
          icon-right="i-carbon-chevron-down"
          :active="isOpen || picked.length > 0"
          aria-haspopup="dialog"
          :aria-expanded="isOpen"
          @click="toggle"
        >
          Author
        </UiButton>
      </template>
      <div class="flex flex-col gap-2" role="group" aria-label="Authors">
        <UiInput v-model="q" icon="i-carbon-search" placeholder="Find an author" clearable autofocus @enter="!rows.length && searchForum()" />
        <div v-if="rows.length" class="text-[11px] text-fg-faint flex gap-2 justify-between">
          <span>Picking one fetches their posts from the forum</span>
          <span v-tip="'Posts of theirs the app has seen so far'">seen</span>
        </div>
        <ul class="flex flex-col max-h-72 overflow-y-auto -mx-1" role="listbox" aria-multiselectable="true" aria-label="Authors">
          <li v-for="a in rows.slice(0, ROWS)" :key="a.value" role="presentation">
            <button
              type="button"
              role="option"
              :aria-selected="isPicked(a.value)"
              class="text-[12.5px] px-1.5 py-1 text-left focusable rounded-[var(--radius-sm)] flex gap-2 w-full transition-colors duration-150 items-center hover:bg-fg/7"
              :class="isPicked(a.value) ? 'text-accent-300 bg-accent-soft' : 'text-fg'"
              @click="pick(a.value)"
            >
              <EroScriptsAvatar :name="a.label" :size="22" />
              <span class="flex-1 min-w-0 truncate">{{ a.label }}</span>
              <span class="text-fg-muted num" :aria-label="`${a.count} seen`">{{ a.count }}</span>
            </button>
          </li>
          <li v-for="n in forumRows" :key="`forum-${n}`" role="presentation">
            <button
              type="button"
              role="option"
              :aria-selected="isPicked(n.toLowerCase())"
              class="text-[12.5px] px-1.5 py-1 text-left focusable rounded-[var(--radius-sm)] flex gap-2 w-full transition-colors duration-150 items-center hover:bg-fg/7"
              :class="isPicked(n.toLowerCase()) ? 'text-accent-300 bg-accent-soft' : 'text-fg'"
              @click="pickFromForum(n)"
            >
              <EroScriptsAvatar :name="n" :size="22" />
              <span class="flex-1 min-w-0 truncate">{{ n }}</span>
              <span class="text-[11px] text-fg-faint">forum</span>
            </button>
          </li>
        </ul>
        <span v-if="!rows.length && !forumRows.length" class="text-[12px] text-fg-muted leading-snug">{{ forum ? 'Nobody on the forum by that name.' : q.trim() ? 'No author by that name among the posts seen so far.' : 'No authors seen yet.' }}</span>
        <span v-else-if="rows.length > ROWS" class="text-[12px] text-fg-muted leading-snug">{{ rows.length - ROWS }} more: type to narrow them down.</span>
        <UiButton
          v-if="findOnForum && q.trim().length >= 2 && forum?.term !== q.trim()"
          size="sm"
          variant="ghost"
          icon="i-carbon-search"
          :loading="forumBusy"
          @click="searchForum"
        >
          Search the forum for "{{ q.trim() }}"
        </UiButton>
        <span v-if="forumFailed" class="text-[12px] text-danger leading-snug">Couldn't search the forum.</span>
      </div>
    </UiPopover>

    <button
      v-for="v in picked.slice(0, CHIPS)"
      :key="v"
      v-tip="'Take this author off'"
      type="button"
      aria-pressed="true"
      class="text-[12px] text-accent-300 font-medium pl-1 pr-2 focusable border border-accent/60 rounded-full bg-accent-soft flex shrink-0 gap-1.5 h-7 max-w-[10rem] whitespace-nowrap pressable items-center"
      @click="f.toggle('creators', v)"
    >
      <UiSpinner v-if="fetching?.has(v)" :size="14" class="shrink-0" />
      <EroScriptsAvatar v-else :name="spelled.get(v) ?? v" :size="20" />
      <span class="min-w-0 truncate">{{ spelled.get(v) ?? v }}</span>
      <span class="i-carbon-close text-[12px] shrink-0" aria-hidden="true" />
      <span class="sr-only">Take off</span>
    </button>
    <UiButton v-if="picked.length > CHIPS" size="xs" variant="ghost" @click="open = true">
      +{{ picked.length - CHIPS }}
    </UiButton>
  </div>
</template>
