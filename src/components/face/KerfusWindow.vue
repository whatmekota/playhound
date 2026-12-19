<script setup lang="ts">
import type { KerfusColor } from '~/lib/kerfus'
import { useDevicePixelRatio, useElementSize } from '@vueuse/core'
import { computed, ref } from 'vue'
import KerfusFace from '~/components/face/KerfusFace.vue'
import FloatingPanel from '~/components/shell/FloatingPanel.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useFaceLink } from '~/composables/useFaceLink'
import { faceScreenSettings, useFaceFeed } from '~/composables/useFaceScreen'
import { KERFUS_COLORS } from '~/lib/kerfus'

/**
 * Kerfus floating over any view, in a corner like a streamer's camera: the
 * same face as the /face window on a second monitor, fed the same way (over
 * the face channel, useFaceFeed), so it shows the same frames and rules'
 * lines. Its colour and the dot-matrix look are the screen face's settings,
 * shared with the Face panel and the face window; they're here too because
 * the Android app has no Face panel.
 *
 * It opens without a title bar, all face; pointing at it brings the bar back.
 */

// The face channel's host: the shell started it already (useRemoteHost), and
// asking again costs nothing, so this window works wherever it's mounted.
useFaceLink()
const cfg = faceScreenSettings()
const { msg, edging, connected, line } = useFaceFeed({ inline: true })
const COLORS = Object.entries(KERFUS_COLORS) as [KerfusColor, string][]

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
  >
    <template #controls="{ phone }">
      <UiPopover placement="bottom" align="end" width="232px">
        <template #trigger="{ toggle, open }">
          <UiIconButton icon="i-carbon-color-palette" label="Colour and look" :size="phone ? 'lg' : 'xs'" tip="bottom" :active="open" @click="toggle" />
        </template>
        <div class="p-1 flex flex-col gap-3">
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
      <KerfusFace class="kw-face" :msg="connected ? msg : null" :edging="connected && edging" :color="cfg.color" :led="led" />
      <Transition name="kw-line">
        <p v-if="line" :key="line" class="kw-line" :style="{ color: KERFUS_COLORS[cfg.color] }">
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
