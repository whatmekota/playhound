<script setup lang="ts">
/**
 * Content replaced in place: a tab's panel, an inspector, a settings section.
 *
 *   <UiSwap :id="tab">…the panel for `tab`…</UiSwap>
 *
 * When `id` changes the old content fades out quickly and the new one fades in
 * with a small rise (the shared `t-swap` transition, out then in).
 */
defineProps<{ id: string | number }>()
</script>

<template>
  <Transition name="t-swap" mode="out-in">
    <div :key="id">
      <slot />
    </div>
  </Transition>
</template>
