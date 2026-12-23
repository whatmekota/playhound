<script setup lang="ts">
/**
 * A small pill to pick with: a filter, a source, one of a few choices that
 * can each be on. With `active` given (true or false) it is a toggle and says
 * so to a screen reader; without it, it is a plain small action.
 */
withDefaults(defineProps<{
  active?: boolean
  icon?: string
  size?: 'sm' | 'md'
  disabled?: boolean
}>(), { active: undefined, size: 'md' })

const emit = defineEmits<{ click: [e: MouseEvent] }>()
</script>

<template>
  <button
    type="button"
    :aria-pressed="active"
    :disabled="disabled"
    class="font-medium focusable border rounded-full inline-flex shrink-0 select-none whitespace-nowrap pressable items-center disabled:opacity-40 disabled:pointer-events-none"
    :class="[
      size === 'sm' ? 'h-6 px-2 text-[11.5px] gap-1' : 'h-7 px-2.5 text-[12.5px] gap-1.5',
      active ? 'ui-chip-on' : 'border-edge-strong text-fg-muted hover:text-fg hover:bg-fg/6',
    ]"
    @click="emit('click', $event)"
  >
    <span v-if="icon" :class="icon" class="text-[1.1em] shrink-0" />
    <slot />
  </button>
</template>

<style scoped>
.ui-chip-on {
  color: var(--accent-light);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
}
</style>
