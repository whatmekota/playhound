<script setup lang="ts">
defineProps<{ name: string, selected: boolean, favorite: boolean }>()
defineEmits<{ toggle: [], star: [] }>()
</script>

<template>
  <span
    class="text-[12px] font-medium border rounded-full flex shrink-0 h-7 whitespace-nowrap items-center"
    :class="selected ? 'border-accent/60 bg-accent-soft text-accent-300' : 'border-edge-strong text-fg-muted hover:border-fg/30'"
  >
    <button
      type="button" class="pl-3 pr-1 focusable rounded-full flex gap-1 h-full items-center hover:text-fg"
      :aria-pressed="selected" @click="$emit('toggle')"
    >
      {{ name }}
      <span v-if="selected" class="i-carbon-close text-[12px]" />
    </button>
    <button
      v-tip="favorite ? 'Remove from favorites' : 'Add to favorites'"
      type="button" class="focusable rounded-full center h-full w-7 hover:text-warn"
      :aria-label="favorite ? `Remove ${name} from favorites` : `Add ${name} to favorites`"
      :aria-pressed="favorite" @click="$emit('star')"
    >
      <span :class="favorite ? 'i-carbon-star-filled text-warn' : 'i-carbon-star'" />
    </button>
  </span>
</template>
