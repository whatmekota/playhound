<script setup lang="ts">
import type { LibraryQueryState } from './useLibraryQuery'
import UiMenu from '~/components/ui/UiMenu.vue'
import UiPopover from '~/components/ui/UiPopover.vue'

/**
 * The library's sort, as a chip in the look of the filter chips it sits with
 * (FilterChips' .chip): which order, which way, and the menu to change it.
 * Lit when the order is anything but the one a library starts in.
 */
defineProps<{ lq: LibraryQueryState }>()
</script>

<template>
  <UiPopover placement="bottom" align="end" flush>
    <template #trigger="{ toggle, open }">
      <button
        v-tip="'Sort'"
        type="button"
        class="sort-chip focusable pressable"
        :class="[open ? 'is-open' : '', lq.sorted ? 'is-on' : '']"
        :aria-expanded="open"
        aria-haspopup="menu"
        @click="toggle"
      >
        <span :class="lq.sort.asc ? 'i-carbon-sort-ascending' : 'i-carbon-sort-descending'" class="text-[13px]" />
        {{ lq.sortLabel }}
        <span class="i-carbon-chevron-down text-[11px] opacity-60" />
      </button>
    </template>
    <template #default="{ close }">
      <div class="p-1">
        <UiMenu :items="lq.sortMenu" @done="close" />
      </div>
    </template>
  </UiPopover>
</template>

<style scoped>
.sort-chip {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  color: var(--text-muted);
  font-size: 12.5px;
  white-space: nowrap;
}
.sort-chip:hover,
.sort-chip.is-open {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.sort-chip.is-on,
.sort-chip.is-on:hover {
  color: var(--accent-light);
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  background: var(--accent-soft);
}
</style>
