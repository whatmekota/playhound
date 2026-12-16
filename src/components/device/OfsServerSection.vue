<script setup lang="ts">
import type { OfsPlayer } from '~/lib/browserApi'
import { computed } from 'vue'
import { TONE_DOT as DOT } from '~/composables/useDeviceConnect'
import { LIVE_LEAD_MS, useOfsServer } from '~/composables/useOfsServer'

/**
 * The Device panel's OFS tab: serve the OpenFunscripter WebSocket API for a
 * device player (useOfsServer), see who is connected and, with
 * ofs-ws-extended, the devices each one drives and their travel.
 */

const { available, settings, state, setRange } = useOfsServer()

const MODES = [
  { value: 'extended' as const, label: 'ofs-ws-extended', title: 'OFS plus device state: players say which devices they drive, and their travel can be set here' },
  { value: 'plain' as const, label: 'ofs-ws', title: 'Plain OFS, as OpenFunscripter serves it: playback and scripts only' },
]
const mode = computed({
  get: () => (settings.value.extended ? 'extended' : 'plain'),
  set: (v: 'extended' | 'plain') => (settings.value = { ...settings.value, extended: v === 'extended' }),
})
function toggle() {
  settings.value = { ...settings.value, on: !settings.value.on }
}

const OUTPUT_TONE: Record<string, 'ok' | 'info' | 'danger' | 'idle'> = { connected: 'ok', connecting: 'info', disconnecting: 'info', failed: 'danger' }
const pct = (v: number) => `${Math.round(v * 100)}%`
const MIN_SPAN = 0.05
function axisName(p: OfsPlayer, axis: string) {
  return p.devices?.axes.find(a => a.axis === axis)?.name || axis
}
function playbackLine(p: OfsPlayer) {
  const b = p.devices?.playback
  if (!b)
    return ''
  const at = `${b.position.toFixed(1)} s${b.duration ? ` of ${b.duration.toFixed(0)} s` : ''}`
  return [b.media?.split(/[\\/]/).pop(), b.playing ? `playing at ${at}` : `paused at ${at}`].filter(Boolean).join(' · ')
}
function scripted(p: OfsPlayer) {
  return (p.devices?.axes ?? []).filter(a => a.script)
}
</script>

<template>
  <div class="flex flex-col gap-2.5 relative">
    <p v-if="!available" class="hint">
      Serving the OFS WebSocket API needs the desktop app: a browser page cannot listen on a socket.
    </p>
    <template v-else>
      <UiSegmented v-model="mode" :options="MODES" size="sm" block />

      <UiButton
        :variant="settings.on ? 'secondary' : 'primary'"
        :size="settings.on ? 'md' : 'lg'"
        block
        :icon="settings.on ? 'i-carbon-close' : 'i-carbon-data-share'"
        @click="toggle"
      >
        {{ settings.on ? 'Stop serving' : 'Serve to a device player' }}
      </UiButton>

      <div v-if="state.on" class="text-[11px] text-fg-faint font-mono px-2 rounded-[var(--radius-sm)] bg-surface-950/60 flex gap-1.5 h-6 items-center">
        <span class="i-carbon-network-3 text-[11px] text-accent-300 shrink-0" />
        <span class="truncate">{{ state.endpoint }}</span>
      </div>

      <div
        v-if="state.error"
        class="text-[12px] text-danger px-2.5 py-2 rounded-[var(--radius-md)] bg-danger/10 flex gap-2 ring-1 ring-danger/20 animate-fade-in"
      >
        <span class="i-carbon-error-filled text-[14px] mt-px shrink-0" />
        <span class="min-w-0 break-words">{{ state.error }}</span>
      </div>

      <div v-for="p in state.players" :key="p.id" class="p-1.5 well flex flex-col gap-1">
        <div class="pl-1.5 flex gap-1.5 h-7 items-center">
          <span class="text-ok rounded-full bg-ok shrink-0 h-1.5 w-1.5" />
          <span class="text-[12.5px] text-fg flex-1 min-w-0 truncate">{{ p.application ?? 'A device player' }} <span class="text-fg-faint">{{ p.version }}</span></span>
          <UiBadge size="xs" :tone="p.extended ? 'accent' : 'neutral'">
            {{ p.extended ? 'extended' : 'plain' }}
          </UiBadge>
        </div>
        <p v-if="playbackLine(p)" class="hint px-1.5 truncate">
          {{ playbackLine(p) }}
        </p>
        <p v-if="scripted(p).length" class="hint px-1.5 truncate">
          {{ scripted(p).map(a => `${a.name || a.axis}${a.syncing ? ' (syncing)' : ''}`).join(' · ') }}
        </p>
        <p v-if="p.extended && !p.devices?.outputs.length" class="hint px-1.5">
          No devices yet: connect one in {{ p.application ?? 'the player' }}.
        </p>
        <div v-for="o in p.devices?.outputs ?? []" :key="o.id" class="px-2 py-1.5 rounded-[var(--radius-sm)] bg-surface-850 flex flex-col gap-1.5">
          <div class="flex gap-2 items-center">
            <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="DOT[OUTPUT_TONE[o.status] ?? 'idle']" />
            <span class="text-[12px] text-fg min-w-0 truncate">{{ o.kind }}</span>
            <span class="text-[11px] text-fg-faint font-mono min-w-0 truncate">{{ o.detail }}</span>
            <span class="text-[11px] text-fg-faint ml-auto shrink-0">{{ o.status }}{{ o.rate ? ` · ${o.rate} Hz` : '' }}</span>
          </div>
          <p v-if="o.error" class="text-[11.5px] text-danger">
            {{ o.error }}
          </p>
          <template v-for="a in o.axes.filter(x => x.enabled)" :key="a.axis">
            <div class="gap-2 grid grid-cols-2">
              <UiSlider
                :model-value="a.minimum"
                :label="`${axisName(p, a.axis)} min`"
                :format="pct"
                :reset="0"
                @update:model-value="v => setRange(o.id, a.axis, Math.min(v, a.maximum - MIN_SPAN), a.maximum)"
              />
              <UiSlider
                :model-value="a.maximum"
                :label="`${axisName(p, a.axis)} max`"
                :format="pct"
                :reset="1"
                @update:model-value="v => setRange(o.id, a.axis, a.minimum, Math.max(v, a.minimum + MIN_SPAN))"
              />
            </div>
          </template>
        </div>
      </div>

      <p v-if="!state.players.length" class="hint">
        playhound announces itself over Funlink: open RustyFunPlayer and accept its offer to connect. Any other player
        that speaks the OpenFunscripter WebSocket API (MultiFunPlayer's OFS source, for one) connects to the address
        above. A video with scripts goes to the player as it is, and it keeps time itself; generated strokes are projected
        ahead to stay in sync. Direct input and plugin commands still use a {{ LIVE_LEAD_MS }} ms buffer.
      </p>
    </template>
  </div>
</template>
