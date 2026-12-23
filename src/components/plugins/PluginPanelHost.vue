<script setup lang="ts">
import type { PanelDef } from '~/plugins/types'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import { usePluginStore } from '~/stores/pluginStore'
import { useUiStore } from '~/stores/uiStore'

/** Hands a plugin a plain element to build its panel in, and cleans up after it. */
const props = defineProps<{ panel: PanelDef, pluginId: string }>()
const el = ref<HTMLElement | null>(null)
const failed = ref<string | null>(null)
let cleanup: (() => void) | void

/** Also "Try again": from an empty element, as the first time. */
function start() {
  const box = el.value
  if (!box)
    return
  failed.value = null
  box.replaceChildren()
  try {
    cleanup = props.panel.mount(box)
  }
  catch (err) {
    console.error(`[plugin ${props.pluginId}] panel failed`, err)
    cleanup = undefined
    // What it got to build before it threw is half a panel: not shown.
    box.replaceChildren()
    failed.value = (err instanceof Error ? err.message : String(err)) || 'No reason given.'
  }
}
onMounted(start)
onBeforeUnmount(() => {
  try {
    cleanup?.()
  }
  catch {}
})

/** Its card in Settings, where it can be switched off and on, updated or removed. */
function openSettings() {
  usePluginStore().focusSettings = props.pluginId
  const ui = useUiStore()
  ui.settingsSection = 'plugins'
  ui.settingsOpen = true
}
</script>

<template>
  <div class="flex flex-1 flex-col min-h-0">
    <div v-if="failed" class="p-4 flex flex-1 flex-col gap-3 min-h-0 items-center justify-center overflow-y-auto" role="alert">
      <UiEmpty icon="i-carbon-warning-alt" title="This didn't open" :description="failed" size="sm" />
      <div class="flex flex-wrap gap-2 justify-center">
        <UiButton variant="primary" icon="i-carbon-renew" @click="start">
          Try again
        </UiButton>
        <UiButton icon="i-carbon-settings" @click="openSettings">
          Plugins in Settings
        </UiButton>
      </div>
    </div>
    <div v-show="!failed" ref="el" class="plugin-panel flex flex-1 flex-col min-h-0" :data-plugin="pluginId" />
  </div>
</template>

<style scoped>
/*
 * A drawer panel taller than the drawer scrolls here. A panel that sizes itself
 * (flex: 1, min-height: 0, its own overflow) never grows past this box, so it
 * keeps its one scrollbar. Not for pages: those fill the stage, and web views
 * are placed over them by their box.
 */
div:not(.plugin-page) > .plugin-panel {
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}
</style>
