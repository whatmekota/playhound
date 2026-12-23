<script setup lang="ts">
import type { KerfusColor } from '~/lib/kerfus'
import { useDevicePixelRatio, useElementSize } from '@vueuse/core'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import KerfusFace from '~/components/face/KerfusFace.vue'
import KerfusMoodControls from '~/components/face/KerfusMoodControls.vue'
import FloatingPanel from '~/components/shell/FloatingPanel.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import UiTabs from '~/components/ui/UiTabs.vue'
import { useFaceLink } from '~/composables/useFaceLink'
import { faceScreenSettings, useFaceFeed } from '~/composables/useFaceScreen'
import { FLOATING_OPACITY_MIN, floatingOpacity, floatingPlaces, opacityPeek, setFloatingOpacity } from '~/lib/floatingPlace'
import { KERFUS_COLORS } from '~/lib/kerfus'
import { resolveInk } from '~/lib/kerfusLook'

/**
 * Kerfus floating over any view, in a corner like a streamer's camera: the
 * same face as the /face window on a second monitor, fed the same way (over
 * the face channel, useFaceFeed), so it shows the same frames and rules'
 * lines. His look and his mood are the screen face's settings, shared with
 * the Face panel and the face window; they're all here too, in the bar's
 * popover, because the Android app has no Face panel.
 *
 * It opens without a title bar, all face; pointing at it brings the bar back.
 */

// The face channel's host: the shell started it already (useRemoteHost), and
// asking again costs nothing, so this window works wherever it's mounted.
useFaceLink()
const cfg = faceScreenSettings()
const ink = computed(() => resolveInk(cfg.value))
const { msg, edging, celebrate, connected, line } = useFaceFeed({ inline: true })
const COLORS = Object.entries(KERFUS_COLORS) as [KerfusColor, string][]

const TABS = [{ value: 'look' as const, label: 'Look' }, { value: 'mood' as const, label: 'Mood' }]
const tab = ref<'look' | 'mood'>('look')

// The window's opacity is the floating window's own (FloatingPanel), set from
// here because a phone's title bar has no room for one more button. While the
// slider is under the pointer the window shows what is being set.
const places = floatingPlaces()
const opacity = computed(() => floatingOpacity(places.value.kerfus?.opacity))
const popOpen = ref(false)
function peek(on: boolean) {
  if (on)
    opacityPeek.value = 'kerfus'
  else if (opacityPeek.value === 'kerfus')
    opacityPeek.value = null
}
watch(popOpen, open => !open && peek(false))
onBeforeUnmount(() => peek(false))

/**
 * The dot matrix needs room: 160 dots across, so with fewer than about two
 * and a half screen pixels a dot it only shimmers. Counted in the screen's
 * own pixels, not CSS ones: a phone fits three or so in each CSS pixel, so a
 * window across its width has plenty (in CSS pixels it never got there).
 * Smaller than this, the lines are drawn plain.
 */
const LED_MIN_PX = 400
const screen = ref<HTMLElement | null>(null)
const { width } = useElementSize(screen)
const pixelRatio = useDevicePixelRatio().pixelRatio
const led = computed(() => cfg.value.led && width.value * (pixelRatio.value || 1) >= LED_MIN_PX)
</script>

<template>
  <FloatingPanel
    id="kerfus"
    title="Kerfus"
    icon="i-app-kerfus"
    :size="{ w: 288, h: 144 }"
    :aspect="2"
    bare
    corner="tr"
    phone-corner="tl"
    :phone-width="168"
    :opacity-control="false"
  >
    <template #controls="{ phone }">
      <UiPopover v-model:open="popOpen" placement="bottom" align="end" width="264px" flush>
        <template #trigger="{ toggle, open }">
          <UiIconButton icon="i-carbon-color-palette" label="Look and mood" :size="phone ? 'lg' : 'xs'" tip="bottom" :active="open" @click="toggle" />
        </template>
        <UiTabs v-model="tab" :tabs="TABS" class="px-1.5" />
        <div v-if="tab === 'mood'" class="kw-pop p-3 scroll-y">
          <KerfusMoodControls />
        </div>
        <div v-else class="kw-pop p-3 scroll-y flex flex-col gap-3">
          <div @pointerenter="peek(true)" @pointerleave="peek(false)" @focusin="peek(true)" @focusout="peek(false)">
            <UiSlider
              :model-value="Math.round(opacity * 100)"
              label="Window opacity"
              :min="FLOATING_OPACITY_MIN * 100"
              :max="100"
              :step="5"
              unit="%"
              :reset="100"
              hint="Solid again while you point at him"
              @update:model-value="setFloatingOpacity('kerfus', $event / 100)"
            />
          </div>
          <div class="flex gap-2 items-center" role="radiogroup" aria-label="Colour">
            <span class="text-[12px] text-fg-muted mr-auto">Colour</span>
            <button
              v-for="[name, hex] in COLORS"
              :key="name"
              v-tip="name"
              type="button"
              role="radio"
              :aria-checked="cfg.color === name"
              :aria-label="name"
              class="focusable rounded-full h-5 w-5 transition-shadow"
              :class="cfg.color === name ? 'ring-2 ring-fg ring-offset-2 ring-offset-surface-850' : 'opacity-70 hover:opacity-100'"
              :style="{ background: hex }"
              @click="cfg.color = name"
            />
          </div>
          <UiSwitch v-model="cfg.led" size="sm" label="Dot-matrix look" hint="Like the robot's screen, once the window is big enough" />
        </div>
      </UiPopover>
    </template>

    <div ref="screen" class="kw-screen">
      <KerfusFace class="kw-face" :msg="connected ? msg : null" :edging="connected && edging" :celebrate="connected && celebrate" :ink="ink" :led="led" />
      <Transition name="kw-line">
        <p v-if="line" :key="line" class="kw-line" :style="{ color: ink }">
          {{ line }}
        </p>
      </Transition>
    </div>
  </FloatingPanel>
</template>

<style scoped>
.kw-screen {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #000;
  container-type: size;
  user-select: none;
}
/* The popover: everything the Face panel offers, in a window that may be on a phone. */
.kw-pop {
  max-height: min(60vh, 420px);
}
.kw-face {
  width: min(92cqw, calc(84cqh * 320 / 140));
  height: auto;
}
.kw-line {
  position: absolute;
  left: 50%;
  bottom: 7cqh;
  max-width: 90cqw;
  margin: 0;
  transform: translateX(-50%);
  font:
    600 clamp(11px, 5.5cqw, 28px) / 1.2 system-ui,
    sans-serif;
  letter-spacing: 0.04em;
  text-align: center;
  text-wrap: balance;
  text-shadow: 0 0 6px #000;
}
.kw-line-enter-active,
.kw-line-leave-active {
  transition: opacity 0.5s ease;
}
.kw-line-enter-from,
.kw-line-leave-to {
  opacity: 0;
}
</style>
