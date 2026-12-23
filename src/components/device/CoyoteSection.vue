<script setup lang="ts">
import type { CoyoteMapping } from '~/lib/coyoteStim'
import { computed, ref } from 'vue'
import { COYOTE_DEFAULT_MAX, useCoyote } from '~/composables/useCoyote'
import { toast } from '~/composables/useToast'
import { STRENGTH_MAX } from '~/lib/coyote'
import { ENV_START_SEC } from '~/lib/coyoteStim'
import { MISSING } from '~/lib/platform'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'

/**
 * The Device panel's DG-LAB Coyote 3 section (experimental): connect, set
 * each channel's max, pick what the stroke does, Start. See useCoyote for
 * the safety rules.
 */

const co = useCoyote()
const c = co.coyote
const safety = useSafetyStore()
const control = useSessionControlStore()
const s = co.settings

const open = ref(c.status === 'connected' || c.status === 'lost')
const pct = (v: number) => `${Math.round(v * 100)}%`

const MAPPINGS: { value: CoyoteMapping, label: string, title: string }[] = [
  { value: 'balance', label: 'Balance', title: 'The stroke moves the feeling from A (bottom) to B (top)' },
  { value: 'together', label: 'Together', title: 'Both channels follow the stroke: stronger toward the bottom' },
  { value: 'split', label: 'Stroke + speed', title: 'A follows the stroke; B follows how fast it goes, like a vibrator' },
]
const mapping = computed({
  get: () => s.value.mapping,
  set: (m: CoyoteMapping) => co.setMapping(m),
})
const swap = computed({
  get: () => !!s.value.swap,
  set: (on: boolean) => co.setSwap(on),
})

const maxA = computed({
  get: () => s.value.maxA,
  set: (v: number) => co.setMax('a', v),
})
const maxB = computed({
  get: () => s.value.maxB,
  set: (v: number) => co.setMax('b', v),
})

const CHANNELS = computed(() => [
  { key: 'a', name: 'A', box: c.boxA, out: c.outA, max: maxA },
  { key: 'b', name: 'B', box: c.boxB, out: c.outB, max: maxB },
] as const)

const summary = computed(() => {
  if (c.status === 'lost')
    return 'Link lost'
  if (c.status !== 'connected')
    return 'Off'
  switch (co.phase.value) {
    case 'on': return `A ${c.boxA ?? '–'} · B ${c.boxB ?? '–'}`
    case 'starting': return 'Starting'
    case 'waiting': return 'Waiting'
    case 'stopping': return 'Stopping'
    default: return 'Connected'
  }
})

const stateLine = computed<{ tone: 'ok' | 'info' | 'warn' | 'idle' | 'danger', text: string }>(() => {
  if (c.status === 'connecting')
    return { tone: 'info', text: 'Connecting…' }
  if (c.status === 'lost')
    return { tone: 'danger', text: 'The Bluetooth link dropped, so it stopped. Reconnect, then press Start.' }
  if (c.status !== 'connected')
    return { tone: 'idle', text: 'Not connected' }
  switch (co.phase.value) {
    case 'starting':
      return { tone: 'info', text: `Fading in: strength rises slowly to your max (at least ${ENV_START_SEC} s)` }
    case 'on':
      return { tone: 'ok', text: 'Following the stroke' }
    case 'waiting':
      return { tone: 'idle', text: 'Silent until something moves the stroke' }
    case 'stopping':
      return { tone: 'warn', text: 'Going to 0' }
  }
  switch (co.stoppedBy.value) {
    case 'panic': return { tone: 'danger', text: 'Stopped by panic. Press Start when you are ready.' }
    case 'hidden': return { tone: 'warn', text: 'Stopped when playhound went out of sight. Press Start when you are back.' }
    case 'link': return { tone: 'danger', text: 'The link failed, so it stopped. Press Start when you are ready.' }
    case 'idle': return { tone: 'warn', text: 'Stopped after a while with nothing touched.' }
  }
  return { tone: 'idle', text: 'Connected, both channels at 0. Starts from 0 and fades in.' }
})

const DOT = {
  ok: 'bg-ok',
  info: 'bg-info',
  warn: 'bg-warn',
  danger: 'bg-danger',
  idle: 'bg-fg-faint',
}

const batteryIcon = computed(() => {
  const b = c.battery
  if (b === null)
    return 'i-carbon-battery-empty'
  if (b < 20)
    return 'i-carbon-battery-low'
  if (b < 60)
    return 'i-carbon-battery-half'
  return 'i-carbon-battery-full'
})

async function connect() {
  await co.connect()
  if (c.status === 'connected') {
    open.value = true
    toast.success('Coyote connected', { detail: 'Both channels at 0 until you press Start', icon: 'i-carbon-flash', key: 'coyote' })
  }
  else if (c.error) {
    toast.error('DG-LAB Coyote', { detail: c.error, key: 'coyote' })
  }
}

async function start() {
  if (await co.start())
    toast('Coyote started', { detail: 'Fading in from 0', icon: 'i-carbon-flash', key: 'coyote' })
  else if (c.error)
    toast.error('DG-LAB Coyote', { detail: c.error, key: 'coyote' })
}

function stop() {
  co.stop()
  toast('Coyote stopped', { detail: 'Both channels at 0', icon: 'i-carbon-flash-off', key: 'coyote' })
}
</script>

<template>
  <UiSection
    v-model:open="open"
    title="DG-LAB Coyote 3"
    icon="i-carbon-flash"
    collapsible
    :live="co.phase.value === 'on'"
    :summary="summary"
  >
    <template #actions>
      <UiBadge size="xs" tone="warn">
        Experimental
      </UiBadge>
    </template>

    <div class="text-[12px] text-fg-muted leading-relaxed px-2.5 py-2 border border-warn/20 rounded-[var(--radius-md)] bg-warn/8 flex gap-2">
      <span class="i-carbon-warning-alt text-[15px] text-warn mt-px shrink-0" />
      <div class="flex flex-col gap-1 min-w-0">
        <p class="text-fg font-medium">
          18+. Not tested on a real Coyote yet: tell us how it goes.
        </p>
        <ul class="pl-3.5 list-disc flex flex-col gap-0.5">
          <li>Never above the waist, never across the chest, never with a pacemaker or a heart condition.</li>
          <li>Keep the max low to begin with. The box itself won't go past it, wheel or not.</li>
          <li>Stop at once if anything hurts, stings or burns. Panic sets both channels to 0.</li>
        </ul>
      </div>
    </div>

    <p v-if="!co.supported" class="hint">
      {{ MISSING.heartRate }}
    </p>

    <template v-else-if="c.status !== 'connected'">
      <UiButton
        variant="secondary"
        block
        icon="i-carbon-bluetooth"
        :loading="c.status === 'connecting'"
        :disabled="c.status === 'connecting'"
        @click="c.status === 'lost' ? co.reconnect() : connect()"
      >
        {{ c.status === 'lost' ? 'Reconnect' : 'Connect a Coyote 3' }}
      </UiButton>
      <p v-if="c.error" class="text-[12px] text-danger">
        {{ c.error }}
      </p>
      <p v-else class="hint">
        Turn the box on and close the DG-LAB app first: the box takes one connection at a time.
      </p>
    </template>

    <template v-else>
      <div class="text-[12px] flex gap-2 items-center">
        <span class="i-carbon-bluetooth text-[14px] text-ok shrink-0" />
        <span class="text-fg truncate">{{ c.deviceName }}</span>
        <span v-if="c.battery !== null" class="text-fg-muted num flex shrink-0 gap-1 items-center" :title="`Battery ${c.battery}%`">
          <span :class="batteryIcon" class="text-[14px]" />{{ c.battery }}%
        </span>
        <UiButton size="xs" variant="ghost" icon="i-carbon-close" class="ml-auto shrink-0" @click="co.disconnect()">
          Disconnect
        </UiButton>
      </div>
      <p v-if="c.error" class="text-[12px] text-danger">
        {{ c.error }}
      </p>
    </template>

    <div class="flex flex-col gap-3">
      <div v-for="ch in CHANNELS" :key="ch.key" class="flex flex-col gap-1">
        <div class="flex items-baseline justify-between">
          <span class="label">Channel {{ ch.name }}</span>
          <span class="text-[11.5px] num">
            <span class="text-fg" :title="`What the box says channel ${ch.name} is at`">{{ ch.box ?? '–' }}</span>
            <span class="text-fg-faint"> / {{ ch.max.value }}</span>
          </span>
        </div>
        <UiProgress :value="ch.out" tone="warn" />
        <UiSlider
          v-model="ch.max.value"
          :label="`Max ${ch.name}`"
          :min="1"
          :max="STRENGTH_MAX"
          :step="1"
          :reset="COYOTE_DEFAULT_MAX"
          tone="danger"
        />
      </div>
      <p class="hint">
        The box's own steps (0–200), as in the DG-LAB app. playhound raises each channel slowly to its max, and tells the
        box the same max as its limit. Turn a wheel down to go lower while it runs.
      </p>
    </div>

    <div class="flex flex-col gap-1">
      <span class="label">The stroke</span>
      <UiSegmented v-model="mapping" :options="MAPPINGS" size="xs" block />
      <span class="hint">{{ MAPPINGS.find(m => m.value === mapping)?.title }}. Pulses get faster as the strokes do.</span>
    </div>

    <UiSwitch
      v-model="swap"
      label="Swap A and B"
      hint="What A would get goes to B, and back. Each channel keeps its own max. Changes over smoothly."
    />

    <div class="text-[12px] px-2.5 rounded-[var(--radius-sm)] bg-surface-950/60 flex gap-2 min-h-8 items-center">
      <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="DOT[stateLine.tone]" />
      <span class="text-fg-muted py-1.5">{{ stateLine.text }}</span>
    </div>

    <!-- The span carries the reason: a disabled button takes no pointer, so no tip of its own. -->
    <span v-if="!co.armed.value" v-tip="safety.panicked ? 'Stopped by panic. Resume first.' : c.status !== 'connected' ? 'Connect the Coyote first' : undefined" class="flex">
      <UiButton
        variant="primary"
        block
        icon="i-carbon-play-filled-alt"
        :disabled="c.status !== 'connected' || safety.panicked"
        @click="start"
      >
        Start
      </UiButton>
    </span>
    <UiButton v-else variant="secondary" block icon="i-carbon-stop-filled-alt" @click="stop">
      Stop
    </UiButton>

    <p class="hint">
      Follows the stroke from the script, the motion generator or a plugin, scaled by the intensity knob
      ({{ pct(control.effectiveIntensity) }} now) and edges. Silent when nothing moves. Both channels go to 0 on Stop,
      panic, a lost link or when playhound goes out of sight. Off every time the app starts.
    </p>
  </UiSection>
</template>
