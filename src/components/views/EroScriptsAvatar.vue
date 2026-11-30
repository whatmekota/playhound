<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { avatarFor } from '~/composables/useAvatars'
import { avatarInitial } from '~/lib/avatars'

/** An author's picture, or their first letter where the forum never showed one (or it did not load). Decorative: the name always sits beside it. */
const props = withDefaults(defineProps<{ name: string, size?: number }>(), { size: 20 })

const failed = ref(false)
// Twice the size, so it stays sharp on a dense screen.
const src = computed(() => avatarFor(props.name, props.size * 2))
watch(src, () => { failed.value = false })
</script>

<template>
  <img
    v-if="src && !failed"
    :src="src"
    alt=""
    loading="lazy"
    decoding="async"
    class="rounded-full bg-surface-700 shrink-0 object-cover"
    :style="{ width: `${size}px`, height: `${size}px` }"
    @error="failed = true"
  >
  <span
    v-else
    class="text-fg-muted font-medium rounded-full bg-surface-700 flex shrink-0 select-none items-center justify-center"
    :style="{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.5)}px` }"
    aria-hidden="true"
  >{{ avatarInitial(name) }}</span>
</template>
