<script setup lang="ts">
import type { useTopicFilters } from '~/composables/useTopicFilters'
import { computed, ref } from 'vue'

/**
 * The author filter, beside the search: a picker listing the authors of the list on screen with
 * their picture and how many posts each has there, and the chosen ones as removable chips. It is
 * the "creators" field of the filters, so a saved view and Clear filters keep covering it.
 */
const props = defineProps<{ f: ReturnType<typeof useTopicFilters> }>()

/** Chips shown before the rest fold into "+N". */
const CHIPS = 3
/** Rows drawn at once; typing narrows the rest. */
const ROWS = 60

const open = ref(false)
const q = ref('')
const picked = computed(() => props.f.filters.value.creators)
/** The forum's own spelling of each chosen name (the filter keeps them lowercase). */
const spelled = computed(() => (picked.value.length ? new Map(props.f.facets('creators').map(x => [x.value, x.label])) : new Map<string, string>()))
const rows = computed(() => {
  if (!open.value)
    return []
  const needle = q.value.trim().toLowerCase()
  return props.f.facets('creators').filter(x => !needle || x.label.toLowerCase().includes(needle))
})
const isPicked = (value: string) => picked.value.includes(value)
</script>

<template>
  <div class="flex gap-1.5 min-w-0 items-center">
    <UiPopover v-model:open="open" align="start" width="300px">
      <template #trigger="{ toggle, open: isOpen }">
        <UiButton
          v-tip="'Only posts by these authors, among the topics in the list'"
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
        <UiInput v-model="q" icon="i-carbon-search" placeholder="Find an author" clearable autofocus />
        <ul class="flex flex-col max-h-72 overflow-y-auto -mx-1" role="listbox" aria-multiselectable="true" aria-label="Authors in this list">
          <li v-for="a in rows.slice(0, ROWS)" :key="a.value" role="presentation">
            <button
              type="button"
              role="option"
              :aria-selected="isPicked(a.value)"
              class="text-[12.5px] px-1.5 py-1 text-left focusable rounded-[var(--radius-sm)] flex gap-2 w-full transition-colors duration-150 items-center hover:bg-fg/7"
              :class="isPicked(a.value) ? 'text-accent-300 bg-accent-soft' : 'text-fg'"
              @click="f.toggle('creators', a.value)"
            >
              <EroScriptsAvatar :name="a.label" :size="22" />
              <span class="flex-1 min-w-0 truncate">{{ a.label }}</span>
              <span class="text-fg-muted num">{{ a.count }}</span>
            </button>
          </li>
        </ul>
        <span v-if="!rows.length" class="text-[12px] text-fg-muted leading-snug">{{ q.trim() ? 'No author by that name in this list.' : 'No authors in this list yet.' }}</span>
        <span v-else-if="rows.length > ROWS" class="text-[12px] text-fg-muted leading-snug">{{ rows.length - ROWS }} more: type to narrow them down.</span>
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
      <EroScriptsAvatar :name="spelled.get(v) ?? v" :size="20" />
      <span class="min-w-0 truncate">{{ spelled.get(v) ?? v }}</span>
      <span class="i-carbon-close text-[12px] shrink-0" aria-hidden="true" />
      <span class="sr-only">Take off</span>
    </button>
    <UiButton v-if="picked.length > CHIPS" size="xs" variant="ghost" @click="open = true">
      +{{ picked.length - CHIPS }}
    </UiButton>
  </div>
</template>
