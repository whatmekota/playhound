<script setup lang="ts">
/**
 * One card of a settings page: an optional title and hint, then the rows.
 * The `aside` slot sits on the right of the title (a switch, a button, a
 * badge). One padding and one gap for every settings card.
 */
defineProps<{
  title?: string
  hint?: string
}>()
</script>

<template>
  <section class="px-4 py-3 card flex flex-col gap-3 min-w-0">
    <header v-if="title || hint || $slots.aside" class="flex gap-3 min-w-0 items-start justify-between">
      <div class="flex flex-col gap-0.5 min-w-0">
        <h3 v-if="title" class="text-[13px] text-fg font-medium">
          {{ title }}
        </h3>
        <p v-if="hint" class="hint">
          {{ hint }}
        </p>
      </div>
      <div v-if="$slots.aside" class="flex shrink-0 gap-2 items-center">
        <slot name="aside" />
      </div>
    </header>
    <slot />
  </section>
</template>
