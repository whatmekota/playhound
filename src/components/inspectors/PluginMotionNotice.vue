<script setup lang="ts">
import { computed } from 'vue'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePluginStore } from '~/stores/pluginStore'

// What plugins are doing with the device, in one place: the ones moving the
// stroke or extra axes (and a way to take them back), and the ones a stop is
// keeping off. Extra axes move without the generator, so nothing else says so.
const device = useDeviceStore()
const motion = useMotionStore()
const pluginStore = usePluginStore()

const nameOf = (id: string) => pluginStore.plugins.find(p => p.manifest.id === id)?.manifest.name ?? id

interface Row { key: string, text: string, action: string, label: string, run: () => void }

const rows = computed(() => {
  const out: Row[] = []
  // Who moves what: the stroke's holder, and the owners of moving axes.
  const holder = pluginStore.motionHolder?.id
  const moving = new Map<string, string[]>(holder ? [[holder, []]] : [])
  for (const channel of motion.movingAxes) {
    const { owner } = motion.heldAxes[channel]
    moving.set(owner, [...(moving.get(owner) ?? []), device.axisConfigs[channel]?.label ?? channel])
  }
  for (const [id, axes] of moving) {
    const stroke = id === holder ? 'your device' : ''
    const text = `${nameOf(id)} is moving ${[stroke, axes.join(', ')].filter(Boolean).join(', with ')}`
    out.push({ key: `moving ${id}`, text, action: 'Take it back', label: `Take it back from ${nameOf(id)}`, run: () => pluginStore.stopPlugin(id) })
  }
  for (const id of motion.stoppedPlugins)
    out.push({ key: `stopped ${id}`, text: `${nameOf(id)} is stopped and can't move your device`, action: 'Allow', label: `Allow ${nameOf(id)} to move your device again`, run: () => motion.allowPlugin(id) })
  // A stop reached these, or refused them since.
  const held = motion.pluginsHeld ? motion.heldPlugins.filter(id => !motion.stoppedPlugins.includes(id)) : []
  if (held.length)
    out.push({ key: 'held', text: `Stopped: ${held.map(nameOf).join(', ')} can't move your device`, action: 'Allow', label: 'Allow plugins to move your device again', run: () => motion.allowPlugins() })
  return out
})
</script>

<template>
  <div v-if="rows.length" class="px-3 py-2 well flex flex-col gap-1.5">
    <div v-for="row in rows" :key="row.key" class="flex gap-2 items-center">
      <span class="i-carbon-plug text-[15px] text-accent-300 shrink-0" />
      <span class="text-[12.5px] text-fg flex-1 min-w-0">{{ row.text }}</span>
      <UiButton size="xs" variant="ghost" :aria-label="row.label" @click="row.run()">
        {{ row.action }}
      </UiButton>
    </div>
  </div>
</template>
