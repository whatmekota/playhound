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

<!-- The same rules as the shared stylesheet's t-swap, for a build where that
     has not landed; identical values, so it does not matter which one wins. -->
<style>
.t-swap-leave-active {
  pointer-events: none;
  transition: opacity calc(80ms * var(--motion, 1)) var(--ease-in, ease-in);
}
.t-swap-enter-active {
  transition:
    opacity calc(160ms * var(--motion, 1)) var(--ease-out),
    transform calc(160ms * var(--motion, 1)) var(--ease-out);
}
.t-swap-enter-from {
  opacity: 0;
  transform: translateY(calc(4px * var(--shift, 1)));
}
.t-swap-leave-to {
  opacity: 0;
}
</style>
