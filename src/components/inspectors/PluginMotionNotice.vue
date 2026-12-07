<script setup lang="ts">
import { computed } from 'vue'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePluginStore } from '~/stores/pluginStore'

// What plugins are doing with the device, in one place: the ones moving the
// stroke or extra axes, or holding an axis at rest (and a way to take them
// back), and the ones a stop is keeping off. Extra axes move without the
// generator, and a held axis keeps the user's links and secondary axes off it,
// so nothing else says so.
const device = useDeviceStore()
const motion = useMotionStore()
const pluginStore = usePluginStore()

const nameOf = (id: string) => pluginStore.plugins.find(p => p.manifest.id === id)?.manifest.name ?? id

interface Row { key: string, text: string, action: string, label: string, run: () => void }

const rows = computed(() => {
  const out: Row[] = []
  // Who moves or holds what: the stroke's holder, and the owners of held axes
  // (not the ones on their way back).
  const holder = pluginStore.motionHolder?.id
  const owners = new Map<string, { moving: string[], resting: string[] }>(holder ? [[holder, { moving: [], resting: [] }]] : [])
  for (const [channel, held] of Object.entries(motion.heldAxes)) {
    if (held.releasing)
      continue
    const axes = owners.get(held.owner) ?? { moving: [], resting: [] }
    ;(held.run.mode === 'run' ? axes.moving : axes.resting).push(device.axisConfigs[channel]?.label ?? channel)
    owners.set(held.owner, axes)
  }
  for (const [id, { moving, resting }] of owners) {
    const stroke = id === holder ? 'your device' : ''
    const parts = [
      stroke || moving.length ? `is moving ${[stroke, moving.join(', ')].filter(Boolean).join(', with ')}` : '',
      resting.length ? `${stroke || moving.length ? 'holding' : 'is holding'} ${resting.join(', ')} at rest` : '',
    ].filter(Boolean)
    out.push({ key: `moving ${id}`, text: `${nameOf(id)} ${parts.join(', and ')}`, action: 'Take it back', label: `Take it back from ${nameOf(id)}`, run: () => pluginStore.stopPlugin(id) })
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
