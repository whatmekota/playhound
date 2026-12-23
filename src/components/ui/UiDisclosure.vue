<script setup lang="ts">
import UiCollapse from './UiCollapse.vue'

/**
 * A row that opens to show more: advanced options, details, "what is sent".
 * Lighter than UiSection (no card), for use inside one. While closed the
 * `summary` on the right says what is in there.
 */
defineProps<{
  label: string
  /** Shown on the right while closed. */
  summary?: string
  icon?: string
}>()

const open = defineModel<boolean>('open', { default: false })
</script>

<template>
  <div class="flex flex-col min-w-0">
    <button
      type="button"
      class="text-left focusable rounded-[var(--radius-sm)] flex gap-2 h-7 min-w-0 w-full select-none transition-colors items-center hover:bg-fg/4"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span
        class="i-carbon-chevron-right text-[12px] text-fg-faint shrink-0 transition-transform"
        :class="open ? 'rotate-90' : ''"
      />
      <span v-if="icon" :class="icon" class="text-[14px] text-fg-muted shrink-0" />
      <span class="text-[12.5px] text-fg-muted font-medium truncate">{{ label }}</span>
      <span v-if="summary && !open" class="text-[11.5px] text-fg-faint num ml-auto pl-2 truncate">{{ summary }}</span>
    </button>
    <UiCollapse :open="open">
      <div class="pt-2 flex flex-col gap-3">
        <slot />
      </div>
    </UiCollapse>
  </div>
</template>
