<script setup lang="ts">
import type { useTopicFilters } from '~/composables/useTopicFilters'
import type { ChipAction } from '~/lib/filterChips'
import type { PickField } from '~/lib/topicFilters'
import { computed } from 'vue'
import { filterChips } from '~/lib/filterChips'
import { categoryLabel } from '~/lib/scriptCategories'
import { STATUS_LABELS } from '~/lib/topicFilters'

/**
 * The filters in force, as removable chips, while the panel is closed. The selection is kept when
 * you switch lists, so this is where you see what is narrowing the list you are looking at.
 * Authors are not here: they sit beside the Author button. It sits on the search row, after them.
 */
/** `count` says what the numbers are: 'loaded' on a list the forum pages (more may follow), 'shown' on a list kept here; null leaves them out. */
const props = defineProps<{ f: ReturnType<typeof useTopicFilters>, count?: 'loaded' | 'shown' | null }>()

function nameOf(field: PickField, value: string): string {
  if (field === 'status')
    return STATUS_LABELS[value as keyof typeof STATUS_LABELS] ?? value
  if (field === 'downloaded' || field === 'library')
    return value.charAt(0).toUpperCase() + value.slice(1)
  const label = props.f.facets(field).find(x => x.value === value)?.label ?? value
  return field === 'categories' ? categoryLabel(label) : label
}
/** The Library picks are chips made here, after Downloaded: filterChips.ts lists the fields it was written for. */
const chips = computed(() => {
  const out = filterChips(props.f.filters.value, nameOf)
  const mine = props.f.filters.value.library.map(value => ({ key: `library:${value}`, text: nameOf('library', value), action: { kind: 'pick' as const, field: 'library' as const, value } }))
  const at = out.findLastIndex(c => c.action.kind === 'pick' && (c.action.field === 'status' || c.action.field === 'downloaded')) + 1
  return [...out.slice(0, at), ...mine, ...out.slice(at)]
})

function remove(a: ChipAction) {
  if (a.kind === 'pick')
    props.f.toggle(a.field, a.value)
  else if (a.kind === 'new')
    props.f.setNew(false)
  else if (a.kind === 'streamable')
    props.f.setStreamableOnly(false)
  else
    props.f.setDuration(null, null)
}
</script>

<template>
  <div v-if="chips.length" class="flex flex-wrap gap-1 min-w-0 items-center self-center" :class="f.total.value === 0 ? 'opacity-60' : ''" role="group" aria-label="Filters in force">
    <UiButton
      v-for="c in chips"
      :key="c.key"
      v-tip="'Take this filter off'"
      size="xs"
      variant="subtle"
      active
      icon-right="i-carbon-close"
      aria-pressed="true"
      @click="remove(c.action)"
    >
      {{ c.text }}
    </UiButton>
    <span v-if="f.total.value === 0" class="text-[12px] text-fg-muted px-1">set, but this list is empty</span>
    <span v-else-if="count" class="text-[12px] text-fg-muted num px-1" role="status">{{ f.shown.value.length }} of {{ f.total.value }} {{ count }}</span>
  </div>
</template>
