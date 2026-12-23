<script setup lang="ts">
/**
 * Content that opens and closes by height.
 *
 *   <UiCollapse :open="custom">…the extra card…</UiCollapse>
 *
 * It carries the two wrappers the shared `t-collapse` transition needs, so a
 * block shown by a switch glides open and pushes what is under it, in place of
 * popping in. Spacing belongs inside the slot: a margin on the content would
 * still show while closed.
 */
defineProps<{ open: boolean }>()
</script>

<template>
  <Transition name="t-collapse">
    <div v-if="open">
      <div class="min-h-0 overflow-hidden">
        <slot />
      </div>
    </div>
  </Transition>
</template>
