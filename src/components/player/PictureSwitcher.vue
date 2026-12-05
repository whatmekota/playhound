<script setup lang="ts">
import type { VideoPicture } from '~/composables/useVideoPicture'
import { onClickOutside } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import { AUDIO_VISUALS } from '~/composables/useAudioVisual'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { useVideoPicture } from '~/composables/useVideoPicture'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'

/**
 * The title bar's "what to show": the video itself, the slideshow, the media
 * wall, hypno or the cover (an audio file has all but the first). A row of
 * buttons on a computer; on a phone one button whose list drops down in
 * place, so the title keeps its room in portrait. The list is drawn inside
 * the player rather than over <body>, so it works in fullscreen too.
 */
const busy = defineModel<boolean>('busy', { default: false })

const player = usePlayerStore()
const playback = usePlaybackStore()
const picture = useVideoPicture()
const compact = useCompactLayout()

const options = computed(() => (player.audioOnly
  ? AUDIO_VISUALS.map(v => ({ ...v, value: v.value as VideoPicture }))
  : picture.options))
const current = computed(() => options.value.find(o => o.value === picture.choice.value) ?? options.value[0])

const open = ref(false)
const root = ref<HTMLElement | null>(null)
onClickOutside(root, () => (open.value = false))
watch(open, v => (busy.value = v))
watch(() => playback.trackSeq, () => (open.value = false))

function pick(v: VideoPicture) {
  picture.set(v)
  open.value = false
}
</script>

<template>
  <!-- Phone: one button, its list in place -->
  <div v-if="compact" ref="root" class="pointer-events-auto relative">
    <UiIconButton
      :icon="current.icon"
      :label="`Showing: ${current.label}`"
      variant="glass"
      size="md"
      tip="bottom"
      :active="open || picture.choice.value !== 'video'"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="open = !open"
    />
    <Transition name="t-pop">
      <div
        v-if="open"
        role="menu"
        :aria-label="player.audioOnly ? 'What to show with the track' : 'What to show'"
        class="mt-1.5 p-1 rounded-[var(--radius-lg)] bg-black/75 w-[210px] ring-1 ring-white/12 shadow-[var(--shadow-lg)] right-0 top-full absolute z-30 backdrop-blur-xl"
        style="transform-origin: top right"
      >
        <button
          v-for="o in options"
          :key="o.value"
          type="button"
          role="menuitemradio"
          :aria-checked="picture.choice.value === o.value"
          class="text-[13px] px-2.5 rounded-[var(--radius-sm)] flex gap-2.5 h-10 w-full transition-colors items-center"
          :class="picture.choice.value === o.value ? 'bg-white/14 text-white' : 'text-white/80 hover:bg-white/8'"
          @click="pick(o.value)"
        >
          <span :class="o.icon" class="text-[16px] shrink-0" />
          <span class="text-left flex-1">{{ o.label }}</span>
          <span v-if="picture.choice.value === o.value" class="i-carbon-checkmark text-[14px] text-accent-300" />
        </button>
      </div>
    </Transition>
  </div>

  <!-- Computer: the whole row -->
  <div
    v-else
    class="p-0.5 rounded-full bg-black/35 flex gap-0.5 pointer-events-auto backdrop-blur-md"
    role="group"
    :aria-label="player.audioOnly ? 'What to show with the track' : 'What to show'"
  >
    <UiIconButton
      v-for="o in options"
      :key="o.value"
      :icon="o.icon"
      :label="`${o.label}: ${o.hint.charAt(0).toLowerCase()}${o.hint.slice(1)}`"
      variant="glass"
      size="md"
      tip="bottom"
      class="!rounded-full"
      :active="picture.choice.value === o.value"
      @click="picture.set(o.value)"
    />
  </div>
</template>
