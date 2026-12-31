<script setup lang="ts">
/**
 * Pairing the Handy with this computer for the local network: where it dials
 * is written into it over Bluetooth, once. Shown above the Connect button in
 * the Device panel and the first-run setup.
 */
const handy = useHandy()
const busy = computed(() => handy.pairing.value)
const locked = computed(() => busy.value || handy.state.value === 'connecting')

async function pair() {
  if (!await handy.pairLan())
    return
  toast.success('The Handy is paired with this computer', { icon: 'i-carbon-network-3', key: 'handy' })
  if (handy.state.value === 'idle')
    void useDeviceConnect().connectHandy()
}

async function unpair() {
  if (await handy.unpairLan())
    toast.success('The Handy is back on Handy\'s server', { detail: 'It restarts now. Then the Handy app and the WiFi link reach it again', icon: 'i-carbon-wifi', key: 'handy' })
}
</script>

<template>
  <div class="text-[12px] p-3 border border-edge rounded-[var(--radius-md)] flex flex-col gap-2.5" data-testid="handy-lan-pair">
    <template v-if="handy.lanPairing.value">
      <p class="text-fg m-0 flex gap-2 items-start">
        <span class="i-carbon-link text-[14px] text-ok mt-px shrink-0" />
        <span class="min-w-0">{{ handy.lanPairing.value.name }} is paired and looks for this computer at <span class="num">{{ handy.lanPairing.value.host }}</span>.</span>
      </p>
      <p class="text-fg-muted m-0">
        Until you undo it, the Handy app can't reach it online, and neither can the WiFi link here.
      </p>
      <p class="text-fg-muted m-0" data-testid="handy-lan-bt-hint">
        Turn on Bluetooth on the Handy first: hold its Bluetooth button. It can be off again after a restart.
      </p>
      <div class="flex flex-wrap gap-1">
        <UiButton size="xs" icon="i-carbon-bluetooth" :loading="busy" :disabled="locked" @click="pair">
          Pair again
        </UiButton>
        <UiButton size="xs" variant="ghost" icon="i-carbon-bluetooth" :disabled="locked" data-testid="handy-lan-unpair" @click="unpair">
          Back to Handy's server
        </UiButton>
      </div>
    </template>
    <template v-else>
      <p class="text-fg-muted m-0">
        Pair it once over Bluetooth, and it comes to this computer by itself from then on. The Handy has to be on the same
        WiFi already, with Bluetooth on (hold its Bluetooth button). While paired, the Handy app can't reach it online; one click undoes it.
      </p>
      <UiButton variant="secondary" icon="i-carbon-bluetooth" block :loading="busy" :disabled="!handy.bluetoothSupported" data-testid="handy-lan-pair-button" @click="pair">
        Pair the Handy
      </UiButton>
      <UiButton size="xs" variant="ghost" icon="i-carbon-bluetooth" class="self-start" :disabled="locked" @click="unpair">
        Send a Handy back to Handy's server
      </UiButton>
    </template>
  </div>
</template>
