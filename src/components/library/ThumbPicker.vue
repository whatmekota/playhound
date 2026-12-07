<script setup lang="ts">
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import { toast } from '~/composables/useToast'
import { useAndroidBack } from '~/lib/android/back'
import { isNativeMediaUrl } from '~/lib/android/nativeFile'
import { freeDecoder } from '~/lib/releaseMedia'
import { isVrVideo } from '~/lib/tags'
import { pickThumbFrom, pickThumbImage, thumbMoment } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { looksVrFrame } from '~/lib/vrFormat'

/**
 * Choose a video's preview: scrub to a moment and use that frame, or use a
 * picture from a file. Shown in place of the picture in the Info dialog.
 */
const props = defineProps<{ entry: VideoEntry }>()
const emit = defineEmits<{ done: [], cancel: [] }>()

const videoEl = shallowRef<HTMLVideoElement | null>(null)
const fileEl = ref<HTMLInputElement | null>(null)
let url: string | null = null

const ready = ref(false)
const failed = ref(false)
const duration = ref(0)
const time = ref(0)
const playing = ref(false)
const saving = ref(false)
/** Where the slider is while it is held, ahead of the frame catching up. */
const dragTo = ref<number | null>(null)

const shown = computed(() => dragTo.value ?? time.value)
const vr = computed(() => {
  const v = videoEl.value
  return isVrVideo(props.entry) || (ready.value && !!v && looksVrFrame(props.entry.name, v.videoWidth, v.videoHeight))
})

// Back closes this first, then the dialog.
useAndroidBack(() => true, () => emit('cancel'))

onMounted(async () => {
  const v = videoEl.value
  if (!v)
    return
  url = URL.createObjectURL(props.entry.file)
  // The Android app streams files from its media server: drawing a frame from there needs CORS.
  if (isNativeMediaUrl(url))
    v.crossOrigin = 'anonymous'
  const start = await thumbMoment(props.entry).catch(() => null)
  v.addEventListener('loadedmetadata', () => {
    duration.value = Number.isFinite(v.duration) ? v.duration : 0
    const at = start !== null && start < duration.value ? start : Math.min(duration.value * 0.12, 60)
    v.currentTime = at
    time.value = at
  }, { once: true })
  v.src = url
})

onBeforeUnmount(() => {
  const v = videoEl.value
  if (v)
    freeDecoder(v, () => url && URL.revokeObjectURL(url))
})

function onSeeked() {
  ready.value = true
  time.value = videoEl.value?.currentTime ?? 0
}

function onTime() {
  if (dragTo.value === null)
    time.value = videoEl.value?.currentTime ?? 0
}

function seek(t: number) {
  const v = videoEl.value
  if (!v || !duration.value)
    return
  const at = Math.min(Math.max(t, 0), Math.max(0, duration.value - 0.05))
  v.currentTime = at
  time.value = at
}

function onInput(e: Event) {
  const t = Number((e.target as HTMLInputElement).value)
  dragTo.value = t
  const v = videoEl.value as (HTMLVideoElement & { fastSeek?: (t: number) => void }) | null
  if (!v)
    return
  v.pause()
  // A key frame near it while the thumb moves, the exact frame when it is let go.
  if (typeof v.fastSeek === 'function')
    v.fastSeek(t)
  else
    v.currentTime = t
}

function onChange(e: Event) {
  dragTo.value = null
  seek(Number((e.target as HTMLInputElement).value))
}

function nudge(by: number) {
  videoEl.value?.pause()
  seek(time.value + by)
}

function togglePlay() {
  const v = videoEl.value
  if (!v)
    return
  if (v.paused)
    void v.play().catch(() => {})
  else
    v.pause()
}

async function useFrame() {
  const v = videoEl.value
  if (!v || !ready.value || saving.value)
    return
  v.pause()
  saving.value = true
  try {
    if (await pickThumbFrom(props.entry, v)) {
      toast.success('Preview set', { detail: `${props.entry.basename}, at ${formatTime(v.currentTime)}`, icon: 'i-carbon-image', key: 'thumb' })
      emit('done')
    }
    else {
      toast.error('Could not take that frame')
    }
  }
  finally {
    saving.value = false
  }
}

async function onImage(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file)
    return
  saving.value = true
  try {
    if (await pickThumbImage(props.entry, file)) {
      toast.success('Preview set', { detail: file.name, icon: 'i-carbon-image', key: 'thumb' })
      emit('done')
    }
    else {
      toast.error('Could not read that picture', { detail: file.name })
    }
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="rounded-[var(--radius-md)] bg-black aspect-video relative overflow-hidden">
      <video
        ref="videoEl"
        class="h-full w-full object-contain"
        muted
        playsinline
        preload="auto"
        @seeked="onSeeked"
        @timeupdate="onTime"
        @play="playing = true"
        @pause="playing = false"
        @error="failed = true"
      />
      <div v-if="failed" class="text-[12.5px] text-white/80 p-4 text-center flex flex-col gap-1.5 items-center inset-0 justify-center absolute">
        <span class="i-carbon-video-off text-[22px]" />
        This video doesn't play here. You can still use a picture from a file.
      </div>
      <div v-else-if="!ready" class="center inset-0 absolute">
        <UiSpinner :size="18" />
      </div>
    </div>

    <div class="flex gap-1 items-center">
      <UiIconButton :icon="playing ? 'i-carbon-pause-filled' : 'i-carbon-play-filled-alt'" :label="playing ? 'Pause' : 'Play'" :disabled="!ready" @click="togglePlay" />
      <UiIconButton icon="i-carbon-chevron-left" label="Back 1 second" :disabled="!ready" @click="nudge(-1)" />
      <input
        type="range"
        class="thumb-scrub flex-1 min-w-0"
        min="0"
        :max="duration || 1"
        step="0.1"
        :value="shown"
        :disabled="!ready"
        aria-label="Moment in the video"
        @input="onInput"
        @change="onChange"
      >
      <UiIconButton icon="i-carbon-chevron-right" label="On 1 second" :disabled="!ready" @click="nudge(1)" />
      <span class="text-[12px] text-fg-muted num text-right shrink-0 w-12">{{ formatTime(shown) }}</span>
    </div>
    <p v-if="vr" class="hint">
      A VR video's preview shows one eye, as in the library.
    </p>

    <div class="flex flex-wrap gap-2 items-center">
      <UiButton v-tip="'Use a picture from a file instead'" variant="ghost" size="sm" icon="i-carbon-image" :disabled="saving" @click="fileEl?.click()">
        Image file…
      </UiButton>
      <input ref="fileEl" type="file" accept="image/*" class="hidden" @change="onImage">
      <span class="flex-1" />
      <UiButton v-tip="'Keep the preview as it is'" variant="ghost" size="sm" :disabled="saving" @click="emit('cancel')">
        Back
      </UiButton>
      <UiButton variant="primary" size="sm" icon="i-carbon-checkmark" :disabled="!ready" :loading="saving" @click="useFrame">
        Use this frame
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.thumb-scrub {
  accent-color: var(--accent);
  height: 28px;
}
</style>
