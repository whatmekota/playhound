<script setup lang="ts">
import { computed } from 'vue'
import { useMotionStore } from '~/stores/motionStore'
import { usePluginStore } from '~/stores/pluginStore'

// What plugins are doing with the device, in one place: the one moving it
// (and a way to take it back), and the ones a stop is keeping off.
const motion = useMotionStore()
const pluginStore = usePluginStore()

const nameOf = (id: string) => pluginStore.plugins.find(p => p.manifest.id === id)?.manifest.name ?? id

interface Row { key: string, text: string, action: string, run: () => void }

const rows = computed(() => {
  const out: Row[] = []
  const holder = pluginStore.motionHolder?.id
  if (holder)
    out.push({ key: `moving ${holder}`, text: `${nameOf(holder)} is moving your device`, action: 'Take it back', run: () => pluginStore.stopPlugin(holder) })
  for (const id of motion.stoppedPlugins)
    out.push({ key: `stopped ${id}`, text: `${nameOf(id)} is stopped and can't move your device`, action: 'Allow', run: () => motion.allowPlugin(id) })
  // A stop reached these, or refused them since.
  const held = motion.pluginsHeld ? motion.heldPlugins.filter(id => !motion.stoppedPlugins.includes(id)) : []
  if (held.length)
    out.push({ key: 'held', text: `Stopped: ${held.map(nameOf).join(', ')} can't move your device`, action: 'Allow', run: () => motion.allowPlugins() })
  return out
})
</script>

<template>
  <div v-if="rows.length" class="px-3 py-2 well flex flex-col gap-1.5">
    <div v-for="row in rows" :key="row.key" class="flex gap-2 items-center">
      <span class="i-carbon-plug text-[15px] text-accent-300 shrink-0" />
      <span class="text-[12.5px] text-fg flex-1 min-w-0">{{ row.text }}</span>
      <UiButton size="xs" variant="ghost" @click="row.run()">
        {{ row.action }}
      </UiButton>
    </div>
  </div>
</template>
