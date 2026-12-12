<script setup lang="ts">
import type { FloatingDef } from '~/plugins/types'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import FloatingPanel from '~/components/shell/FloatingPanel.vue'
import { pluginFloatingId } from '~/lib/views'

/**
 * One plugin's floating window (ctx.ui.floating, API 15): playhound's frame,
 * the plugin's DOM inside it. `mount` runs when the window opens and its
 * cleanup when it closes, as a panel's does.
 */
const props = defineProps<{ def: FloatingDef, pluginId: string, name: string }>()
const el = ref<HTMLElement | null>(null)
const failed = ref<string | null>(null)
let cleanup: (() => void) | void

onMounted(() => {
  try {
    cleanup = props.def.mount(el.value!)
  }
  catch (err) {
    console.error(`[plugin ${props.pluginId}] floating window failed`, err)
    failed.value = err instanceof Error ? err.message : String(err)
  }
})
onBeforeUnmount(() => {
  try {
    cleanup?.()
  }
  catch {}
})
</script>

<template>
  <FloatingPanel
    :id="pluginFloatingId(pluginId)"
    :title="def.title || name"
    :size="def.size"
    :aspect="def.aspect"
    corner="tr"
    phone-corner="tr"
  >
    <template v-if="def.icon" #icon>
      <span class="plugin-icon text-[14px] text-accent-300 shrink-0" v-html="def.icon" />
    </template>
    <p v-if="failed" class="text-[12px] text-danger m-0 px-3 py-2">
      The window failed to open: {{ failed }}
    </p>
    <div ref="el" class="plugin-floating inset-0 absolute overflow-hidden" :data-plugin="pluginId" />
  </FloatingPanel>
</template>
