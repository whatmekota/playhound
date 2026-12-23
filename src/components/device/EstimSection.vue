<script setup lang="ts">
import type { EstimMapping } from '~/lib/estim'
import { computed, onMounted, ref } from 'vue'
import { useEstim } from '~/composables/useEstim'
import { toast } from '~/composables/useToast'
import { CARRIER_DEFAULT_HZ, CARRIER_MAX_HZ, CARRIER_MIN_HZ, FADE_IN_OPTIONS, RESTIM_RANGES, startDuration, STILL_AFTER_OPTIONS } from '~/lib/estim'
import { AUDIO_EXTS } from '~/lib/mediaFiles'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStimTrackStore } from '~/stores/stimTrackStore'

/**
 * The Device panel's e-stim audio section (experimental): pick an output,
 * set the volume and its limit, and Start. See useEstim for the safety rules.
 */

/** `expanded`: open from the start (the first-run setup, where it is the step), not only while running. */
const props = defineProps<{ expanded?: boolean }>()

const estim = useEstim()
const safety = useSafetyStore()
const control = useSessionControlStore()
const tracks = useStimTrackStore()
const s = estim.settings

const open = ref(props.expanded || estim.running.value)
const pct = (v: number) => `${Math.round(v * 100)}%`

onMounted(() => void estim.refreshOutputs())

const OUTPUT_OPTIONS = computed(() => {
  // Before the page may use a microphone Chrome lists one output with no id:
  // the default one, which e-stim never uses, so not a choice.
  const list = estim.outputs.value
    .filter(o => o.deviceId && o.deviceId !== 'default' && o.deviceId !== 'communications')
    .map((o, i) => ({ value: o.deviceId, label: o.label || `Output ${i + 1} (name hidden)` }))
  const opts = [{ value: '', label: 'Choose an output…' }, ...list]
  // Remembered but not plugged in: keep it visible, by its old name.
  if (s.value.sinkId && !list.some(o => o.value === s.value.sinkId))
    opts.push({ value: s.value.sinkId, label: `${s.value.sinkLabel || 'Last used output'} (not found)` })
  return opts
})
const output = computed({
  get: () => s.value.sinkId,
  set: (id: string) => estim.setOutput(id),
})

const MAPPINGS: { value: EstimMapping, label: string, title: string }[] = [
  { value: 'threephase', label: 'Three-phase', title: 'restim\'s signal for three electrodes on a stereo box: the stroke moves the sensation from the left and right electrodes to the common one' },
  { value: 'balance', label: 'Two channels', title: 'Two separate channels: the stroke pans the carrier from left (bottom) to right (top)' },
]
const mapping = computed({
  get: () => s.value.mapping,
  set: (m: EstimMapping) => {
    s.value = { ...s.value, mapping: m }
  },
})
const swap = computed({
  get: () => !!s.value.swapLR,
  set: (on: boolean) => estim.setSwap(on),
})

const volume = computed({
  get: () => s.value.volume,
  set: (v: number) => estim.setVolume(v),
})
const ceiling = computed({
  get: () => s.value.ceiling,
  set: (v: number) => estim.setCeiling(v),
})
const carrier = computed({
  get: () => s.value.carrierHz,
  set: (v: number) => {
    s.value = { ...s.value, carrierHz: v }
  },
})

const FADE_IN_CHOICES = FADE_IN_OPTIONS.map(v => ({ value: v as number, label: `${v} s` }))
const STILL_CHOICES = STILL_AFTER_OPTIONS.map(v => ({ value: v as number, label: v ? `After ${v} s` : 'Never' }))
const fadeIn = computed({
  get: () => s.value.fadeInSec,
  set: (v: number) => {
    s.value = { ...s.value, fadeInSec: v }
  },
})
const stillAfter = computed({
  get: () => s.value.stillSec,
  set: (v: number) => {
    s.value = { ...s.value, stillSec: v }
  },
})
/** The track's frequency script sets the carrier now. */
const carrierFromTrack = computed(() => estim.meter.track.includes('carrier'))
const [TRACK_HZ_MIN, TRACK_HZ_MAX] = RESTIM_RANGES.frequency

// ── What plays: the scripts, or an audio track ──────────────────────────────
// playhound finds both by itself, next to the video. The choice reads as
// such: "Stim track" with "None" read as if a script had to be loaded here.

/** The select's value for a file picked by hand (no file name looks like it). */
const PICKED = '\u0000picked'
const TRACK_OPTIONS = computed(() => [
  { value: '', label: 'Scripts: made live from the funscripts' },
  ...tracks.found.map(t => ({ value: t.file.name, label: `Audio track: ${t.file.name}` })),
  ...(tracks.picked ? [{ value: PICKED, label: `Audio track: ${tracks.picked.name} (picked)` }] : []),
])
const trackChoice = computed({
  get: () => (tracks.picked ? PICKED : tracks.current?.name ?? ''),
  set: (v: string) => {
    if (v !== PICKED)
      tracks.choose(v)
  },
})
const trackInput = ref<HTMLInputElement | null>(null)
const TRACK_ACCEPT = ['audio/*', ...AUDIO_EXTS.map(e => `.${e}`)].join(',')
function onTrackFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file)
    tracks.pick(file)
}
const trackHint = computed(() => {
  if (!tracks.videoName)
    return 'Play a video: its scripts, and an audio track made for the box if there is one, are found by themselves.'
  if (tracks.picked)
    return 'Picked for this video. Plays in step with it instead of the scripts; your volume and limit still apply.'
  if (tracks.current)
    return 'Found next to the video. Plays in step with it instead of the scripts; your volume and limit still apply.'
  if (tracks.found.length)
    return 'Made as it plays from the scripts found with the video. The audio track found next to it is in the list too.'
  return 'Made as it plays from the scripts found with the video. Nothing to load: an audio track next to it ("Clip.estim.mp3") is found too.'
})

const limitsOpen = ref(false)

const summary = computed(() => {
  switch (estim.state.value) {
    case 'starting': return 'Starting'
    case 'on': return pct(estim.meter.level)
    case 'waiting': return 'Waiting'
    case 'stopping': return 'Stopping'
    default: return 'Off'
  }
})

const stateLine = computed<{ tone: 'ok' | 'info' | 'warn' | 'idle' | 'danger', text: string }>(() => {
  switch (estim.state.value) {
    case 'starting':
      return { tone: 'info', text: `Fading in from silence (about ${Math.round(startDuration(Math.min(s.value.volume, s.value.ceiling), s.value.fadeInSec))} s)` }
    case 'on':
      if (estim.meter.file)
        return { tone: 'ok', text: `Playing the audio track ${tracks.current?.name ?? ''}` }
      if (estim.meter.still)
        return { tone: 'idle', text: 'The stroke holds still, so it fades out until it moves' }
      if (estim.meter.track.length)
        return { tone: 'ok', text: `Following the track's restim scripts: ${estim.meter.track.join(', ')}` }
      return { tone: 'ok', text: 'Following the stroke' }
    case 'waiting':
      return { tone: 'idle', text: tracks.current && !estim.trackError.value ? 'Silent until the video plays' : 'Silent until something moves the stroke' }
    case 'stopping':
      return { tone: 'warn', text: 'Fading out' }
  }
  if (estim.stoppedBy.value === 'panic')
    return { tone: 'danger', text: 'Stopped by panic. Press Start when you are ready.' }
  if (estim.stoppedBy.value === 'output-lost')
    return { tone: 'danger', text: 'The output went away, so it stopped.' }
  return { tone: 'idle', text: 'Off. Starts silent and fades in.' }
})

const DOT = {
  ok: 'bg-ok',
  info: 'bg-info',
  warn: 'bg-warn',
  danger: 'bg-danger',
  idle: 'bg-fg-faint',
}

async function start() {
  if (await estim.start())
    toast('E-stim audio started', { detail: 'Fading in from silence', icon: 'i-carbon-volume-up', key: 'estim' })
  else if (estim.error.value)
    toast.error('E-stim audio', { detail: estim.error.value, key: 'estim' })
}

function stop() {
  estim.stop()
  toast('E-stim audio stopped', { icon: 'i-carbon-volume-mute', key: 'estim' })
}
</script>

<template>
  <UiSection
    v-model:open="open"
    title="E-stim audio"
    icon="i-carbon-flash"
    collapsible
    :live="estim.state.value === 'on'"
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
          18+. New: tell us how it works with your box.
        </p>
        <ul class="pl-3.5 list-disc flex flex-col gap-0.5">
          <li>Only through a stim box made for audio input. Never wire electrodes to a headphone jack.</li>
          <li>Never above the waist, never across the chest, never with a pacemaker or a heart condition.</li>
          <li>Start low: turn the box down first, then raise it slowly.</li>
          <li>Stop at once if anything hurts, stings or burns.</li>
        </ul>
      </div>
    </div>

    <div class="flex flex-col gap-1">
      <UiSelect v-model="output" label="Sound output" :options="OUTPUT_OPTIONS" size="md" />
      <div class="flex gap-1 items-center">
        <span class="hint flex-1 min-w-0">Not the one your video plays on.</span>
        <UiButton v-if="!estim.namesShown.value" size="xs" variant="ghost" icon="i-carbon-view" @click="estim.showNames()">
          Show names
        </UiButton>
        <UiIconButton icon="i-carbon-renew" label="Look for outputs again" size="xs" @click="estim.refreshOutputs()" />
      </div>
      <p v-if="!estim.namesShown.value" class="hint">
        Browsers hide output names until the page may use a microphone. Show names asks once and closes it straight away; nothing is recorded.
      </p>
    </div>

    <div
      v-if="estim.problem.value && s.sinkId"
      class="text-[12px] text-danger px-2.5 py-2 rounded-[var(--radius-md)] bg-danger/10 flex gap-2 ring-1 ring-danger/20"
    >
      <span class="i-carbon-error-filled text-[14px] mt-px shrink-0" />
      <span class="min-w-0">{{ estim.problem.value }}</span>
    </div>

    <div class="flex flex-col gap-1">
      <UiSelect v-model="trackChoice" label="Plays" :options="TRACK_OPTIONS" size="md" :disabled="!tracks.videoName" />
      <div class="flex gap-1 items-center">
        <span class="hint flex-1 min-w-0">{{ trackHint }}</span>
        <UiButton
          v-tip="'Play an audio file of your own on the box, for this video'"
          size="xs"
          variant="ghost"
          icon="i-carbon-document-audio"
          class="shrink-0"
          :disabled="!tracks.videoName"
          @click="trackInput?.click()"
        >
          Other file…
        </UiButton>
        <input ref="trackInput" type="file" :accept="TRACK_ACCEPT" class="hidden" @change="onTrackFile">
      </div>
      <div
        v-for="t in tracks.offered"
        :key="t.file.name"
        class="text-[12px] text-fg-muted px-2.5 py-2 rounded-[var(--radius-md)] bg-info/8 flex flex-wrap gap-2 ring-1 ring-info/20 items-center"
      >
        <span class="flex-1 min-w-40">{{ t.file.name }} is named like this video. Is it an audio track for your box?</span>
        <UiButton size="xs" variant="secondary" @click="tracks.choose(t.file.name)">
          Use it
        </UiButton>
        <UiButton size="xs" variant="ghost" @click="tracks.choose('')">
          No
        </UiButton>
      </div>
      <p v-if="estim.trackError.value" class="text-[12px] text-danger">
        {{ estim.trackError.value }}. Playing from the scripts instead.
      </p>
    </div>

    <div v-if="!tracks.current || estim.trackError.value" class="flex flex-col gap-1">
      <span class="label">Signal</span>
      <UiSegmented v-model="mapping" :options="MAPPINGS" size="xs" block />
    </div>

    <UiSwitch
      v-model="swap"
      label="Swap left and right"
      hint="For a track or a box with left and right the other way round. Changes over smoothly, even mid-track."
    />

    <UiSlider
      v-model="volume"
      label="Volume"
      :max="s.ceiling"
      :step="0.005"
      :reset="0"
      :format="pct"
      tone="warn"
      hint="Changes fade in slowly. Your limit is the top of this slider."
    />

    <div class="flex flex-col">
      <button
        type="button"
        class="text-[11.5px] text-fg-faint px-1 focusable rounded-[var(--radius-sm)] flex gap-1.5 h-6 transition-colors items-center hover:text-fg-muted"
        :aria-expanded="limitsOpen"
        @click="limitsOpen = !limitsOpen"
      >
        <span class="i-carbon-chevron-right text-[11px] transition-transform duration-200" :class="limitsOpen ? 'rotate-90' : ''" />
        <span>Limit, carrier and fades</span>
        <span class="num ml-auto">max {{ pct(s.ceiling) }} · {{ carrierFromTrack ? `${Math.round(estim.meter.carrierHz)} Hz (track)` : `${s.carrierHz} Hz` }}</span>
      </button>
      <Transition name="t-collapse">
        <div v-if="limitsOpen">
          <div class="min-h-0 overflow-hidden">
            <div class="pt-1.5 flex flex-col gap-2.5">
              <UiSlider
                v-model="ceiling"
                label="Volume limit"
                :min="0.01"
                :max="1"
                :step="0.01"
                :format="pct"
                :reset="0.25"
                tone="danger"
                hint="Nothing goes above this, whatever drives it. Set the system volume for this output once and leave it."
              />
              <UiSlider
                v-model="carrier"
                label="Carrier"
                :min="CARRIER_MIN_HZ"
                :max="CARRIER_MAX_HZ"
                :step="10"
                unit=" Hz"
                :reset="CARRIER_DEFAULT_HZ"
                :hint="carrierFromTrack
                  ? `The track's frequency script sets it now (${Math.round(estim.meter.carrierHz)} Hz, between ${TRACK_HZ_MIN} and ${TRACK_HZ_MAX}); this is for tracks without one.`
                  : 'The tone itself. restim uses 700 Hz; lower feels rougher, higher smoother.'"
              />
              <div class="gap-2 grid grid-cols-2">
                <UiSelect v-model="fadeIn" label="Fade in" :options="FADE_IN_CHOICES" />
                <UiSelect v-model="stillAfter" label="Stroke holds still" :options="STILL_CHOICES" />
              </div>
              <p class="hint">
                Fade in: how long a start from silence takes, after Start, a pause, a seek or another video. Stroke holds still: the signal
                fades out when the stroke stops moving for that long, and back in when it moves. A track with its own volume
                script decides that itself.
              </p>
            </div>
          </div>
        </div>
      </Transition>
    </div>

    <div class="text-[12px] px-2.5 rounded-[var(--radius-sm)] bg-surface-950/60 flex gap-2 h-8 items-center">
      <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="DOT[stateLine.tone]" />
      <span class="text-fg-muted truncate">{{ stateLine.text }}</span>
    </div>

    <div v-if="estim.running.value" class="gap-2 grid grid-cols-2 animate-fade-in">
      <div class="flex flex-col gap-1">
        <div class="flex items-baseline justify-between">
          <span class="label">Left</span>
          <span class="text-[11.5px] text-fg num">{{ pct(estim.meter.left) }}</span>
        </div>
        <UiProgress :value="s.ceiling ? estim.meter.left / s.ceiling : 0" />
      </div>
      <div class="flex flex-col gap-1">
        <div class="flex items-baseline justify-between">
          <span class="label">Right</span>
          <span class="text-[11.5px] text-fg num">{{ pct(estim.meter.right) }}</span>
        </div>
        <UiProgress :value="s.ceiling ? estim.meter.right / s.ceiling : 0" />
      </div>
    </div>

    <!-- The span carries the reason: a disabled button takes no pointer, so no tip of its own. -->
    <span v-if="!estim.armed.value" v-tip="safety.panicked ? 'Stopped by panic. Resume first.' : (estim.problem.value || undefined)" class="flex">
      <UiButton
        variant="primary"
        block
        icon="i-carbon-play-filled-alt"
        :disabled="!!estim.problem.value || safety.panicked"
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
      ({{ pct(control.effectiveIntensity) }} now) and edges. A track made for restim follows its own scripts instead
      (.volume, .alpha, .beta and .frequency next to the video), and an audio track plays itself, knob and edges
      included. Fades out when the stroke holds still and on stop, goes silent in a blink on a pause, a seek or another
      video (and fades back in once it plays), and cuts out at once on panic. Off every time the app starts.
    </p>
  </UiSection>
</template>
