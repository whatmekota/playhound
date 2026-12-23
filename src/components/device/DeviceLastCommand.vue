<script setup lang="ts">
import { useDeviceStore } from '~/stores/deviceStore'

/**
 * The last command sent over the serial or network link, as one mono line.
 *
 * Its own component because the text changes with every command, dozens of times a second
 * while a script plays: read here, only this line is rendered again, not the Device panel
 * around it. It shows what was sent; it sends nothing.
 */
const device = useDeviceStore()
</script>

<template>
  <div
    v-if="device.connected && device.lastCommand"
    class="text-[11px] text-fg-faint font-mono px-2 rounded-[var(--radius-sm)] bg-surface-950/60 flex gap-1.5 h-6 items-center"
  >
    <span class="i-carbon-arrow-up-right text-[11px] text-accent-300 shrink-0" />
    <span class="truncate">{{ device.lastCommand }}</span>
  </div>
</template>
