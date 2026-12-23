<script setup lang="ts">
import { computed, ref } from 'vue'
import { AUTOBLOW_DEFAULTS, useAutoblow } from '~/composables/useAutoblow'
import { toast } from '~/composables/useToast'
import { KIND_NAME, RATE_BUDGET } from '~/lib/autoblow'
import { GLIDE_MAX_SPEED, GLIDE_TEST, inHg, PUMP_MAX_VACUUM, PUMP_TEST } from '~/lib/autoblowDrive'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'

/**
 * The Device panel's Autoblow section (experimental): the VacuGlide 2 and
 * the VacuPump over Autoblow's cloud. Paste the token, connect, set the max,
 * Start. See useAutoblow for the safety rules.
 */

const ab = useAutoblow()
const a = ab.autoblow
const safety = useSafetyStore()
const control = useSessionControlStore()
const s = ab.settings

const open = ref(a.status === 'connected' || a.status === 'lost')
const showToken = ref(false)
const busy = ref(false)

const pump = computed(() => a.kind === 'vacupump')
const name = computed(() => (a.kind ? KIND_NAME[a.kind] : 'Autoblow'))
const pct = (v: number) => `${Math.round(v * 100)}%`
const kpa = (v: number) => `${v.toFixed(1)} kPa (${inHg(v).toFixed(1)} inHg)`

const maxSpeed = computed({
  get: () => s.value.maxSpeed,
  set: (v: number) => ab.setMaxSpeed(v),
})
const maxVacuum = computed({
  get: () => s.value.maxVacuum,
  set: (v: number) => ab.setMaxVacuum(v),
})

/** What it is told now, 0–1 of the max. */
const level = computed(() => (pump.value
  ? (s.value.maxVacuum > 0 ? a.vacuum / s.value.maxVacuum : 0)
  : (s.value.maxSpeed > 0 ? a.speed / s.value.maxSpeed : 0)))
const now = computed(() => (pump.value ? `${a.vacuum.toFixed(1)} kPa` : `${a.speed}%`))

const summary = computed(() => {
  if (a.status === 'lost')
    return 'Link lost'
  if (a.status !== 'connected')
    return 'Off'
  if (a.rateWaitMs > 0)
    return 'Rate limited'
  switch (ab.phase.value) {
    case 'on':
    case 'testing': return now.value
    case 'waiting': return 'Waiting'
    case 'venting': return 'Letting out'
    default: return name.value
  }
})

const stateLine = computed<{ tone: 'ok' | 'info' | 'warn' | 'idle' | 'danger', text: string }>(() => {
  if (a.status === 'connecting')
    return { tone: 'info', text: 'Connecting…' }
  if (a.status === 'lost')
    return { tone: 'danger', text: 'Lost. Check the device, then connect again.' }
  if (a.status !== 'connected')
    return { tone: 'idle', text: 'Not connected' }
  if (a.rateWaitMs > 0)
    return { tone: 'warn', text: `Autoblow's server asked to slow down. Only stops go for ${Math.ceil(a.rateWaitMs / 1000)} s.` }
  switch (ab.phase.value) {
    case 'testing':
      return { tone: 'info', text: pump.value ? 'Testing: a light vacuum for a few seconds, then let out' : `Testing: ${a.speed}% for a few seconds` }
    case 'venting':
      return { tone: 'warn', text: 'Letting the vacuum out (about 3 s)' }
    case 'on':
      return { tone: 'ok', text: pump.value ? `Following the pace: ${a.vacuum.toFixed(1)} kPa` : `Following the pace: ${a.speed}%` }
    case 'waiting':
      return { tone: 'idle', text: pump.value ? 'No vacuum until something moves the stroke' : 'Stopped until something moves the stroke' }
  }
  switch (ab.stoppedBy.value) {
    case 'panic': return { tone: 'danger', text: 'Stopped by panic. Press Start when you are ready.' }
    case 'button': return { tone: 'warn', text: 'Stopped from the VacuGlide\'s mode button. Press Start to go on.' }
    case 'idle': return { tone: 'warn', text: 'Stopped after a while with nothing touched.' }
    case 'device': return { tone: 'danger', text: `Stopped: the ${name.value} reports a problem.` }
  }
  return { tone: 'idle', text: pump.value ? 'Connected, no vacuum. Press Start to follow the stroke.' : 'Connected and stopped. Press Start to follow the stroke.' }
})

const DOT = {
  ok: 'bg-ok',
  info: 'bg-info',
  warn: 'bg-warn',
  danger: 'bg-danger',
  idle: 'bg-fg-faint',
}

async function connect() {
  busy.value = true
  try {
    await ab.connect()
  }
  finally {
    busy.value = false
  }
  if (a.status === 'connected') {
    open.value = true
    toast.success(`${name.value} connected`, { detail: 'Stopped until you press Start', icon: 'i-carbon-cloud', key: 'autoblow' })
  }
  else if (a.error) {
    toast.error('Autoblow', { detail: a.error, key: 'autoblow' })
  }
}

async function start() {
  if (await ab.start())
    toast(`${name.value} started`, { detail: 'Following the stroke', icon: 'i-carbon-cloud', key: 'autoblow' })
  else if (a.error)
    toast.error(name.value, { detail: a.error, key: 'autoblow' })
}

function stop() {
  ab.stop()
  toast(`${name.value} stopped`, { detail: pump.value ? 'Letting the vacuum out' : 'Motor stopped', icon: 'i-carbon-stop-filled-alt', key: 'autoblow' })
}

async function test() {
  if (!(await ab.test()) && a.error)
    toast.error(name.value, { detail: a.error, key: 'autoblow' })
}
</script>

<template>
  <UiSection
    v-model:open="open"
    title="Autoblow"
    icon="i-carbon-cloud"
    collapsible
    :live="ab.phase.value === 'on' || ab.phase.value === 'testing'"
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
          18+. Not tried on a real VacuGlide or VacuPump yet: tell us how it goes.
        </p>
        <ul class="pl-3.5 list-disc flex flex-col gap-0.5">
          <li>
            Stop needs the internet and Autoblow's server. If either drops, the device keeps its last speed or vacuum
            until you stop it on the device.
          </li>
          <li>VacuPump: vacuum on the body. Start with a low max, and keep the pump's hand button (it lets the vacuum out) within reach.</li>
          <li>Stop, panic, pausing and closing playhound all stop it.</li>
        </ul>
      </div>
    </div>

    <template v-if="a.status !== 'connected'">
      <UiInput
        v-model="ab.token.value"
        :type="showToken ? 'text' : 'password'"
        icon="i-carbon-password"
        label="Device token"
        placeholder="From the device"
        mono
        size="md"
        :disabled="a.status === 'connecting'"
        @enter="connect"
      >
        <template #suffix>
          <button
            type="button"
            class="text-fg-faint mr-1.5 rounded center shrink-0 h-6 w-6 hover:text-fg hover:bg-fg/8"
            :aria-label="showToken ? 'Hide the token' : 'Show the token'"
            @click="showToken = !showToken"
          >
            <span :class="showToken ? 'i-carbon-view-off' : 'i-carbon-view'" class="text-[14px]" />
          </button>
        </template>
      </UiInput>
      <UiButton
        variant="secondary"
        block
        icon="i-carbon-connect"
        :loading="busy || a.status === 'connecting'"
        :disabled="busy || a.status === 'connecting' || !ab.token.value.trim()"
        @click="connect"
      >
        {{ a.status === 'lost' ? 'Connect again' : 'Connect' }}
      </UiButton>
      <p v-if="a.error" class="text-[12px] text-danger">
        {{ a.error }}
      </p>
      <p class="hint">
        Put the device online first. VacuGlide: hold the mode (play) button about 2.5 s, until the lights flash.
        VacuPump: open Online on its screen, which also shows the token. The VacuGlide shows its token once, at the end of its WiFi setup. The token is
        full control of the device: keep it to yourself.
      </p>
    </template>

    <template v-else>
      <div class="text-[12px] flex gap-2 items-center">
        <span class="i-carbon-cloud text-[14px] text-ok shrink-0" />
        <span class="text-fg shrink-0">{{ name }}</span>
        <span v-if="a.mode" class="text-[11px] text-fg-faint font-mono min-w-0 truncate" :title="`What the ${name} says it is doing`">{{ a.mode }}</span>
        <UiButton size="xs" variant="ghost" icon="i-carbon-close" class="ml-auto shrink-0" @click="ab.disconnect()">
          Disconnect
        </UiButton>
      </div>
      <p v-if="a.error" class="text-[12px] text-danger">
        {{ a.error }}
      </p>
      <p v-if="a.note" class="hint">
        {{ a.note }}
      </p>

      <!-- VacuGlide: speed only, and the stroke length by hand -->
      <div v-if="!pump" class="flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <div class="flex items-baseline justify-between">
            <span class="label">Speed</span>
            <span class="text-[11.5px] num">
              <span class="text-fg">{{ a.speed }}%</span>
              <span class="text-fg-faint"> / {{ s.maxSpeed }}%</span>
            </span>
          </div>
          <UiProgress :value="level" />
          <UiSlider
            v-model="maxSpeed"
            label="Max speed"
            :min="GLIDE_MAX_SPEED.min"
            :max="GLIDE_MAX_SPEED.max"
            :step="5"
            unit="%"
            :reset="AUTOBLOW_DEFAULTS.maxSpeed"
          />
        </div>
        <p class="hint">
          The VacuGlide has a speed and nothing else, so it can't follow single strokes. Its speed follows how fast
          the stroke moves over the last second or two, up to this max, scaled by the intensity knob
          ({{ pct(control.effectiveIntensity) }} now) and edges. It stops when the stroke holds still. The speed
          buttons on the VacuGlide move this max.
        </p>
        <div class="flex flex-col gap-1">
          <span class="label">Stroke length</span>
          <div class="gap-1.5 grid grid-cols-2">
            <UiButton size="sm" icon="i-carbon-row-expand" :disabled="a.pulsing || safety.panicked" @click="ab.pulseValve('longer')">
              Longer stroke
            </UiButton>
            <UiButton size="sm" icon="i-carbon-row-collapse" :disabled="a.pulsing || safety.panicked" @click="ab.pulseValve('shorter')">
              Shorter stroke
            </UiButton>
          </div>
          <span class="hint">Each press lets a little air through one valve. playhound never moves them by itself.</span>
        </div>
      </div>

      <!-- VacuPump: a vacuum level -->
      <div v-else class="flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <div class="flex items-baseline justify-between">
            <span class="label">Vacuum</span>
            <span class="text-[11.5px] num">
              <span class="text-fg">{{ a.vacuum.toFixed(1) }}</span>
              <span class="text-fg-faint"> / {{ s.maxVacuum.toFixed(1) }} kPa</span>
            </span>
          </div>
          <UiProgress :value="level" tone="warn" />
          <span v-if="a.measured !== null" class="hint">The pump measured {{ a.measured.toFixed(1) }} kPa when last asked.</span>
          <UiSlider
            v-model="maxVacuum"
            label="Max vacuum"
            :min="PUMP_MAX_VACUUM.min"
            :max="PUMP_MAX_VACUUM.max"
            :step="PUMP_MAX_VACUUM.step"
            :format="kpa"
            :reset="AUTOBLOW_DEFAULTS.maxVacuum"
            tone="danger"
          />
        </div>
        <p class="hint">
          The VacuPump plays a vacuum level, not strokes: the cloud is too slow for those. The level follows the pace
          and the intensity knob ({{ pct(control.effectiveIntensity) }} now), up to this max, and changes every 2 s at
          most, deepening a little at a time. It goes back to 0 when the stroke holds still, on pause and on Stop.
          Never deeper than {{ PUMP_MAX_VACUUM.max }} kPa, Autoblow's own limit for scripts made by others.
        </p>
      </div>
    </template>

    <div class="text-[12px] px-2.5 rounded-[var(--radius-sm)] bg-surface-950/60 flex gap-2 min-h-8 items-center">
      <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="DOT[stateLine.tone]" />
      <span class="text-fg-muted py-1.5">{{ stateLine.text }}</span>
    </div>

    <div class="flex gap-1.5">
      <!-- The span carries the reason: a disabled button takes no pointer, so no tip of its own. -->
      <span
        v-if="!ab.armed.value && !ab.testing.value"
        v-tip="safety.panicked ? 'Stopped by panic. Resume first.' : a.status !== 'connected' ? 'Connect the Autoblow first' : undefined"
        class="flex flex-1"
      >
        <UiButton
          variant="primary"
          block
          icon="i-carbon-play-filled-alt"
          :disabled="a.status !== 'connected' || safety.panicked"
          @click="start"
        >
          Start
        </UiButton>
      </span>
      <UiButton v-else variant="secondary" block icon="i-carbon-stop-filled-alt" class="flex-1" @click="stop">
        Stop
      </UiButton>
      <UiButton
        v-if="a.status === 'connected' && !ab.armed.value"
        v-tip="pump ? `${PUMP_TEST.kpa} kPa for ${PUMP_TEST.ms / 1000} s, then let out. Only while nothing plays.` : `${GLIDE_TEST.speed}% for ${GLIDE_TEST.ms / 1000} s. Only while nothing plays.`"
        variant="secondary"
        icon="i-carbon-test-tool"
        :disabled="ab.testing.value || safety.panicked || a.venting"
        @click="test"
      >
        Test
      </UiButton>
    </div>

    <p class="hint">
      Follows the stroke from the script, the motion generator or a plugin. Off every time the app starts.
      <template v-if="a.status === 'connected'">
        Requests in the last minute: {{ a.used }}. playhound keeps under {{ RATE_BUDGET.soft }} of the 160 Autoblow allows.
      </template>
    </p>
  </UiSection>
</template>
