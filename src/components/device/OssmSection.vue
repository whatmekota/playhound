<script setup lang="ts">
import { computed, ref } from 'vue'
import { ossmSupported, useOssm } from '~/composables/useOssm'
import { toast } from '~/composables/useToast'
import { OSSM_DEFAULTS } from '~/lib/ossm'
import { MISSING } from '~/lib/platform'
import { useSafetyStore } from '~/stores/safetyStore'

/**
 * The Device panel's OSSM section (experimental): connect over Bluetooth,
 * set how deep, how long and how fast, Start. See useOssm for the safety rules.
 */

const link = useOssm()
const o = link.ossm
const s = link.settings
const safety = useSafetyStore()

const open = ref(o.status === 'connected' || o.status === 'lost')

/** Ready, but its knob holds the speed at zero: nothing will move. */
const knobDown = computed(() => o.phase === 'ready' && s.value.knobLimits && o.speed === 0)

const summary = computed(() => {
  if (o.status === 'lost')
    return 'Link lost'
  if (o.status !== 'connected')
    return 'Off'
  switch (o.phase) {
    case 'ready': return knobDown.value ? 'Knob at zero' : 'On'
    case 'homing': return 'Homing'
    case 'knob':
    case 'starting': return 'Waiting'
    default: return 'Stopped'
  }
})

const line = computed<{ tone: 'ok' | 'info' | 'warn' | 'idle' | 'danger', text: string }>(() => {
  if (o.status === 'connecting')
    return { tone: 'info', text: 'Connecting…' }
  if (o.status === 'lost')
    return { tone: 'danger', text: 'Lost. Connect again when you are ready.' }
  if (o.status !== 'connected')
    return { tone: 'idle', text: 'Not connected' }
  switch (o.phase) {
    case 'starting': return { tone: 'info', text: 'Starting…' }
    case 'homing': return { tone: 'warn', text: 'Finding its ends: keep clear of it' }
    case 'knob': return { tone: 'warn', text: 'Turn the knob on the OSSM to zero to go on' }
    case 'ready': return knobDown.value
      ? { tone: 'warn', text: 'Ready. Its knob is at zero: turn it up to let it move.' }
      : { tone: 'ok', text: 'Following the stroke' }
  }
  switch (o.stoppedBy) {
    case 'panic': return { tone: 'danger', text: 'Stopped by panic. Press Start when you are ready.' }
    case 'idle': return { tone: 'warn', text: 'Stopped after a while with nothing touched.' }
    case 'machine': return { tone: 'warn', text: 'Stopped on the machine. Press Start to go on.' }
    case 'homed': return { tone: 'info', text: 'Back in its menu after homing. Press Start again to go on.' }
    case 'timeout': return { tone: 'danger', text: 'It did not start.' }
    case 'error': return { tone: 'danger', text: 'The OSSM reports an error.' }
  }
  return { tone: 'idle', text: 'Connected and stopped. Press Start to follow the stroke.' }
})

const DOT = { ok: 'bg-ok', info: 'bg-info', warn: 'bg-warn', danger: 'bg-danger', idle: 'bg-fg-faint' }

async function connect() {
  if (await link.connect()) {
    open.value = true
    toast.success('OSSM connected', { detail: 'Stopped until you press Start', icon: 'i-carbon-bluetooth', key: 'ossm' })
  }
  else if (o.error) {
    toast.error('OSSM', { detail: o.error, key: 'ossm' })
  }
}
</script>

<template>
  <UiSection
    v-model:open="open"
    title="OSSM"
    icon="i-carbon-bluetooth"
    collapsible
    :live="o.phase === 'ready'"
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
          Not tried on a real OSSM yet: try it with nobody on it first, and tell us how it goes.
        </p>
        <ul class="pl-3.5 list-disc flex flex-col gap-0.5">
          <li>Start can move it at once: an OSSM that hasn't found its ends yet runs to both of them.</li>
          <li>Keep the power switch within reach. Stop and panic go over Bluetooth, and it also stops by itself when the link drops.</li>
          <li>On pause it finishes the stroke it is on, a second at most.</li>
        </ul>
      </div>
    </div>

    <template v-if="o.status !== 'connected'">
      <UiButton
        variant="secondary"
        block
        icon="i-carbon-connect"
        :loading="o.status === 'connecting'"
        :disabled="o.status === 'connecting' || !ossmSupported"
        data-testid="ossm-connect"
        @click="connect"
      >
        {{ o.status === 'lost' ? 'Connect again' : 'Connect' }}
      </UiButton>
      <p v-if="!ossmSupported" class="hint">
        {{ MISSING.bluetooth }}
      </p>
      <p class="hint">
        For an OSSM on its own (KinkyMakers) firmware, with the streaming mode in its menu. The XToys firmware isn't
        supported. Disconnect it in Intiface first, so the two don't both drive it.
      </p>
    </template>

    <template v-else>
      <div class="text-[12px] flex gap-2 items-center">
        <span class="i-carbon-bluetooth text-[14px] text-ok shrink-0" />
        <span class="text-fg shrink-0">{{ o.name }}</span>
        <span v-if="o.machine" class="text-[11px] text-fg-faint font-mono min-w-0 truncate" title="What the OSSM says it is doing">{{ o.machine }}</span>
        <UiButton size="xs" variant="ghost" icon="i-carbon-close" class="ml-auto shrink-0" @click="link.disconnect()">
          Disconnect
        </UiButton>
      </div>
      <UiSlider v-model="s.maxSpeed" label="Max speed" :min="5" :max="100" :step="5" unit="%" :reset="OSSM_DEFAULTS.maxSpeed" tone="danger" />
      <UiSlider v-model="s.depth" label="Depth" :min="5" :max="100" :step="5" unit="%" :reset="OSSM_DEFAULTS.depth" />
      <UiSlider v-model="s.stroke" label="Stroke length" :min="5" :max="100" :step="5" unit="%" :reset="OSSM_DEFAULTS.stroke" />
      <p class="hint">
        Depth is how far in the bottom of a stroke goes. Stroke length is how much of that it uses: at 100% it comes all
        the way out. Strokes too fast for the max speed get shorter, not late.
      </p>
      <UiSwitch
        v-model="s.knobLimits"
        label="The OSSM's knob limits the speed"
        hint="Turn it down to slow it by hand. Off for one without a knob."
        size="sm"
      />
    </template>

    <p v-if="o.error" class="text-[12px] text-danger">
      {{ o.error }}
    </p>

    <div class="text-[12px] px-2.5 rounded-[var(--radius-sm)] bg-surface-950/60 flex gap-2 min-h-8 items-center" role="status">
      <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="DOT[line.tone]" />
      <span class="text-fg-muted py-1.5">{{ line.text }}</span>
    </div>

    <div v-if="o.status === 'connected'" class="flex gap-1.5">
      <span v-if="o.phase === 'stopped'" v-tip="safety.panicked ? 'Stopped by panic. Resume first.' : undefined" class="flex flex-1">
        <UiButton variant="primary" block icon="i-carbon-play-filled-alt" :disabled="safety.panicked" data-testid="ossm-start" @click="link.start()">
          Start
        </UiButton>
      </span>
      <template v-else>
        <UiButton variant="secondary" block icon="i-carbon-stop-filled-alt" class="flex-1" data-testid="ossm-stop" @click="link.stop()">
          Stop
        </UiButton>
        <UiButton
          v-if="o.phase === 'ready'"
          v-tip="'A slow stroke in and out, while nothing plays'"
          variant="secondary"
          icon="i-carbon-test-tool"
          :disabled="link.testing.value"
          @click="link.test()"
        >
          Test
        </UiButton>
      </template>
    </div>

    <p class="hint">
      Follows the stroke from the script, the motion generator or a plugin, within the stroke axis's range. Off every time the app starts.
    </p>
  </UiSection>
</template>
