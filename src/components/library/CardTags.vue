<script setup lang="ts">
import type { ShownTag } from '~/lib/tags'
import { computed } from 'vue'
import { chipWidth, fitChips } from '~/lib/chipFit'
import TagPill from './TagPill.vue'

/**
 * A narrow library card's tags, on a line of their own: as many whole chips
 * as fit in `width`, then "+N" for the rest (named in its tooltip).
 */
const props = defineProps<{
  tags: ShownTag[]
  /** The line's width, px. */
  width: number
}>()

const fit = computed(() => fitChips(props.tags.map(t => chipWidth(t.tag)), props.width))
const shown = computed(() => props.tags.slice(0, fit.value))
const rest = computed(() => props.tags.slice(fit.value))
</script>

<template>
  <span v-if="tags.length" class="flex gap-1 h-4 min-w-0 items-center overflow-hidden">
    <!-- Only the first may be cut short, and only to make room for "+N". -->
    <TagPill v-for="(t, i) in shown" :key="t.tag" :tag="t.tag" :auto="t.auto" class="!h-4" :class="i ? 'shrink-0' : ''" />
    <span v-if="rest.length" v-tip="rest.map(t => t.tag).join(', ')" class="text-[10.5px] text-fg-faint num shrink-0">+{{ rest.length }}</span>
  </span>
</template>
