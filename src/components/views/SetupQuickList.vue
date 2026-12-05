<script setup lang="ts">
import type { SetupKind } from '~/composables/useMediaSetups'
import { computed } from 'vue'
import { useSetupActions } from '~/composables/useMediaSetups'

/**
 * Saved walls or slideshows as a row of buttons, for an empty state: one
 * press loads one. Nothing at all while none are saved.
 */
const props = defineProps<{
  kind: SetupKind
  /** The wall's size, to fit a wall saved on a bigger screen into. */
  bounds?: () => { w: number, h: number }
}>()

const actions = useSetupActions(props.kind, { bounds: props.bounds })
const MAX = 6
const shown = computed(() => actions.rows.value.slice(0, MAX))
const more = computed(() => actions.rows.value.length - shown.value.length)
</script>

<template>
  <div v-if="shown.length" class="flex flex-col gap-2 items-center">
    <span class="eyebrow">Or load a saved {{ actions.noun }}</span>
    <div class="flex flex-wrap gap-1.5 max-w-[520px] justify-center">
      <button
        v-for="row in shown"
        :key="row.id"
        type="button"
        class="text-[12.5px] text-fg px-3 focusable rounded-full bg-fg/6 flex gap-1.5 h-8 max-w-[220px] ring-1 ring-edge pressable transition-colors items-center hover:bg-fg/10"
        @click="actions.load(row.id)"
      >
        <span class="i-carbon-bookmark text-[13px] text-fg-faint shrink-0" />
        <span class="truncate">{{ row.name }}</span>
        <span class="text-[11px] text-fg-faint num shrink-0">{{ row.count }}</span>
      </button>
      <span v-if="more > 0" class="text-[12px] text-fg-faint px-1 self-center">+{{ more }} more</span>
    </div>
  </div>
</template>
