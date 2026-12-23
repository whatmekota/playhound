<script setup lang="ts">
import { computed } from 'vue'
import HeadphoneDelayControl from '~/components/device/HeadphoneDelayControl.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useVideoSound } from '~/composables/useVideoSound'
import { BOOST_MAX, boostLabel } from '~/lib/loudness'
import { usePlayerStore } from '~/stores/playerStore'

/**
 * The dock's Sound button: this video's boost past 100%, evening out loud
 * and quiet videos, and the headphone delay. Boosted, the button itself says
 * how loud ("150%") in the warning colour, so sound over 100% is never a
 * surprise; it shows then even when the dock's preset leaves it out.
 * `inline` renders just the panel, like the speed control's.
 */
defineProps<{ inline?: boolean }>()

const sound = useVideoSound()
const player = usePlayerStore()

const boostPct = computed({
  get: () => Math.round(sound.boost.value * 100),
  set: (v: number) => sound.setBoost(v / 100),
})

/** Why nothing changes, when something is asked for. */
const blockedNote = computed(() => {
  if (!sound.wanted.value || !player.videoUrl)
    return ''
  if (sound.blocked.value === 'browser')
    return 'This browser can\'t change a video\'s sound. Chrome, Edge and the desktop app can.'
  if (sound.blocked.value === 'other-site')
    return 'Not for this video: it comes straight from a site that doesn\'t allow it, so it plays as it is.'
  return ''
})

const label = computed(() => {
  const parts = [sound.boosted.value && `boosted to ${boostLabel(sound.boost.value)}`, sound.normalise.value && 'loudness evened out'].filter(Boolean)
  return parts.length ? `Sound: ${parts.join(', ')}` : 'Sound: boost, even out loudness, headphone delay'
})
</script>

<template>
  <component :is="inline ? 'div' : UiPopover" v-bind="inline ? {} : { placement: 'top', align: 'end', width: '280px' }">
    <template v-if="!inline" #trigger="{ toggle, open }">
      <UiButton
        v-if="sound.boosted.value"
        v-tip="label"
        variant="ghost"
        size="sm"
        icon="i-carbon-audio-console"
        class="num !text-warn !px-2 !bg-warn/14 hover:!bg-warn/22"
        :aria-label="label"
        :aria-expanded="open"
        @click="toggle"
      >
        {{ boostLabel(sound.boost.value) }}
      </UiButton>
      <UiIconButton
        v-else
        icon="i-carbon-audio-console"
        :label="label"
        size="sm"
        :active="open || sound.normalise.value"
        :aria-expanded="open"
        @click="toggle"
      />
    </template>

    <div class="flex flex-col gap-3" :class="inline ? '' : 'p-1'">
      <span v-if="!inline" class="eyebrow">Sound</span>
      <UiSlider
        v-model="boostPct"
        label="Boost this video"
        :min="100"
        :max="BOOST_MAX * 100"
        :step="10"
        :reset="100"
        :tone="sound.boosted.value ? 'warn' : 'accent'"
        :format="v => (v > 100 ? `${v}%` : 'Off')"
        :disabled="!player.videoUrl"
        hint="Louder than the volume can go, for a quiet video. Remembered for this video."
      />
      <UiSwitch
        v-model="sound.normalise.value"
        size="sm"
        label="Even out loudness"
        hint="Every video at about the same level: loud ones turned down, quiet ones up, slowly, so each keeps its own ups and downs."
      />
      <p v-if="blockedNote" class="hint text-warn">
        {{ blockedNote }}
      </p>
      <div class="divider-y" />
      <HeadphoneDelayControl compact />
    </div>
  </component>
</template>
