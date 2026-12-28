<script setup lang="ts">
import type { IntifaceMode } from '~/composables/useIntifaceEngine'
import { computed, onMounted, ref } from 'vue'
import { useButtplug } from '~/composables/useButtplug'
import { useDeviceConnect } from '~/composables/useDeviceConnect'
import { ENGINE_PORT, engineAvailable, engineDownload, engineSettings, engineStarting, engineStatus, refreshEngine, usesEngine } from '~/composables/useIntifaceEngine'

/**
 * Device → Intiface: which Intiface. Built in (playhound runs Intiface
 * Engine itself, downloaded the first time) or Intiface Central, run by
 * hand. What the engine looks for, as Intiface Central's settings. Nothing
 * at all where the engine can't run (the phone app, a browser without the
 * local backend): there it is Intiface Central only, as before.
 */

const bp = useButtplug()
const conn = useDeviceConnect()

const MODES: { value: IntifaceMode, label: string, icon: string, title: string }[] = [
  { value: 'engine', label: 'Built in', icon: 'i-carbon-application', title: 'playhound runs Intiface Engine itself: nothing else to open' },
  { value: 'central', label: 'Intiface Central', icon: 'i-brand-intiface', title: 'Run Intiface Central yourself and connect to its server' },
]

const mode = computed({
  get: () => engineSettings.value.mode,
  set: v => (engineSettings.value = { ...engineSettings.value, mode: v }),
})

/** Busy or connected: what it runs with stays as it is until Disconnect. */
const locked = computed(() => bp.connected.value || bp.reconnecting.value || conn.bpConnecting.value || engineStarting.value)

type Flag = 'bluetooth' | 'serial' | 'dongle' | 'lovenseConnect' | 'gamepad' | 'allInterfaces'
const FLAGS: { key: Flag, label: string, hint: string, short: string }[] = [
  { key: 'bluetooth', label: 'Bluetooth toys', hint: 'Lovense, We-Vibe, Kiiroo, the Handy and most others', short: 'Bluetooth' },
  { key: 'serial', label: 'USB and serial toys', hint: 'Toys plugged in by cable', short: 'USB' },
  { key: 'dongle', label: 'Lovense USB dongle', hint: 'Lovense toys through Lovense\'s own USB adapter', short: 'Lovense dongle' },
  { key: 'lovenseConnect', label: 'Lovense Connect app', hint: 'Toys already connected to the Lovense Connect app, on this network', short: 'Lovense Connect' },
  { key: 'gamepad', label: 'Game controllers', hint: 'Rumble on an Xbox or other controller', short: 'Controllers' },
  { key: 'allInterfaces', label: 'Let other devices connect', hint: 'The phone app can reach it over Wi-Fi. Windows may ask to let it through the firewall.', short: 'Network' },
]

function flag(key: Flag) {
  return computed({
    get: () => engineSettings.value[key],
    set: (v: boolean) => (engineSettings.value = { ...engineSettings.value, [key]: v }),
  })
}
const flags = Object.fromEntries(FLAGS.map(f => [f.key, flag(f.key)])) as Record<Flag, ReturnType<typeof flag>>

const settingsOpen = ref(false)
const summary = computed(() => FLAGS.filter(f => engineSettings.value[f.key]).map(f => f.short).join(' · ') || 'Nothing')

/** One line about the engine itself: there or not, which version, where it runs. */
const engineLine = computed(() => {
  const st = engineStatus.value
  if (!st)
    return ''
  if (engineDownload.value)
    return `Downloading Intiface Engine · ${engineDownload.value.text}`
  if (engineStarting.value)
    return st.installed ? 'Starting Intiface Engine…' : 'Getting Intiface Engine…'
  const v = st.version ? ` ${st.version}` : ''
  if (st.running && bp.engineLink.value)
    return `Intiface Engine${v} · running at ${st.url}`
  if (st.installed)
    return `Intiface Engine${v} · starts when you connect`
  return 'Intiface Engine is downloaded when you first connect (about 7 MB, from the Buttplug project on GitHub)'
})

const phoneAt = computed(() => {
  const st = engineStatus.value
  if (!st?.running || !st.allInterfaces || !st.lan.length)
    return ''
  return st.lan.map(ip => `ws://${ip}:${st.port}`).join(', ')
})

/** The engine is on another port because something had the usual one: Intiface Central, most likely. */
const portTaken = computed(() => !!engineStatus.value?.running && engineStatus.value.portTaken && !!bp.engineLink.value)

async function useCentral() {
  await conn.disconnectIntiface()
  mode.value = 'central'
  await conn.connectIntiface()
}

onMounted(() => void refreshEngine())
</script>

<template>
  <div v-if="engineAvailable" class="flex flex-col gap-2" data-testid="intiface-engine">
    <div :class="locked ? 'opacity-60 pointer-events-none' : ''" :aria-disabled="locked">
      <UiSegmented v-model="mode" :options="MODES" size="sm" block data-testid="intiface-mode" />
    </div>

    <template v-if="usesEngine">
      <div class="text-[12px] text-fg-muted px-0.5 flex gap-1.5 items-start" data-testid="intiface-engine-line">
        <span class="i-carbon-application text-[13px] mt-px shrink-0" :class="engineStatus?.running && bp.engineLink.value ? 'text-ok' : 'text-fg-faint'" />
        <span class="min-w-0 break-words">{{ engineLine }}</span>
      </div>
      <UiProgress v-if="engineDownload" :value="engineDownload.value" data-testid="intiface-download" />

      <UiCallout v-if="portTaken" tone="warn" data-testid="intiface-port-taken">
        Port {{ ENGINE_PORT }} was taken, most likely by Intiface Central, so the engine runs on {{ engineStatus?.port }}.
        Toys connected to Intiface Central stay with it: close it, or use it instead.
        <template #action>
          <UiButton size="xs" variant="secondary" @click="useCentral">
            Use Intiface Central
          </UiButton>
        </template>
      </UiCallout>

      <p v-if="phoneAt" class="text-[11.5px] text-fg-faint px-0.5 break-words" data-testid="intiface-phone-at">
        The phone app connects at <span class="mono text-fg-muted">{{ phoneAt }}</span>
      </p>

      <UiDisclosure v-model:open="settingsOpen" label="What it looks for" icon="i-carbon-settings-adjust" :summary="summary" data-testid="intiface-engine-settings">
        <p v-if="locked" class="text-[11.5px] text-fg-faint">
          Disconnect to change these.
        </p>
        <UiSwitch
          v-for="f in FLAGS"
          :key="f.key"
          v-model="flags[f.key].value"
          size="sm"
          :label="f.label"
          :hint="f.hint"
          :disabled="locked"
          :data-testid="`intiface-flag-${f.key}`"
        />
      </UiDisclosure>
    </template>
  </div>
</template>
