<script setup lang="ts">
import { useEventListener, useIdle } from '@vueuse/core'
import { computed, onMounted, ref } from 'vue'
import KerfusFace from '~/components/face/KerfusFace.vue'
import { faceScreenSettings, useFaceFeed } from '~/composables/useFaceScreen'
import { resolveInk } from '~/lib/kerfusLook'

defineOptions({ name: 'FacePage' })

/**
 * The face, full window, for a second monitor. Fed by the main window over a
 * BroadcastChannel (useFaceFeed in useFaceScreen, the same as the floating
 * Kerfus over the app).
 *
 * Getting out has to be obvious on a screen with nothing else on it: moving
 * the mouse shows full-screen and close buttons, Esc leaves full screen and
 * then closes, and the Face panel can close it from the main window.
 */
const cfg = faceScreenSettings()
const ink = computed(() => resolveInk(cfg.value))
const { msg, edging, celebrate, connected, line, bye } = useFaceFeed({ onClose: close })

onMounted(() => {
  document.title = 'playhound face'
})

const fullscreen = ref(false)
useEventListener(document, 'fullscreenchange', () => {
  fullscreen.value = !!document.fullscreenElement
})

function toggleFullscreen() {
  if (document.fullscreenElement)
    void document.exitFullscreen()
  else
    void document.documentElement.requestFullscreen().catch(() => {})
}

function close() {
  bye()
  window.close()
}

// The browser handles Esc in full screen itself; out of it, Esc closes.
useEventListener(window, 'keydown', (e: KeyboardEvent) => {
  if (e.key === 'Escape' && !document.fullscreenElement) {
    close()
  }
  else if (e.key === 'F11' || e.key.toLowerCase() === 'f') {
    e.preventDefault()
    toggleFullscreen()
  }
})

const { idle } = useIdle(2500)
</script>

<template>
  <main class="face-page" :class="{ 'cursor-none': idle }" @dblclick="toggleFullscreen">
    <KerfusFace class="face" :msg="connected ? msg : null" :edging="connected && edging" :celebrate="connected && celebrate" :ink="ink" :led="cfg.led" :glow="cfg.glow" :look="cfg" />
    <Transition name="line">
      <p v-if="line && cfg.lines" :key="line" class="line" :style="{ color: ink }">
        {{ line }}
      </p>
    </Transition>
    <div class="controls" :class="{ shown: !idle }" @dblclick.stop>
      <button type="button" :title="fullscreen ? 'Leave full screen (Esc)' : 'Full screen (F)'" @click="toggleFullscreen">
        <span :class="fullscreen ? 'i-carbon-minimize' : 'i-carbon-maximize'" />
      </button>
      <button type="button" title="Close (Esc)" @click="close">
        <span class="i-carbon-close" />
      </button>
    </div>
    <p v-if="cfg.status || !connected" class="status" :class="{ shown: !connected || !idle }" :style="{ color: ink }">
      {{ connected ? (fullscreen ? 'Esc leaves full screen' : 'double-click for full screen · Esc closes') : 'waiting for playhound' }}
    </p>
  </main>
</template>

<style scoped>
.face-page {
  position: fixed;
  inset: 0;
  background: #000;
  display: flex;
  align-items: center;
  justify-content: center;
  user-select: none;
}
.face {
  width: min(92vw, calc(92vh * 320 / 140));
  height: auto;
}
.line {
  position: absolute;
  left: 50%;
  bottom: 9vh;
  max-width: 86vw;
  transform: translateX(-50%);
  font:
    600 clamp(20px, 4.2vh, 44px) / 1.2 system-ui,
    sans-serif;
  letter-spacing: 0.04em;
  text-align: center;
  text-wrap: balance;
}
.line-enter-active,
.line-leave-active {
  transition: opacity 0.5s ease;
}
.line-enter-from,
.line-leave-to {
  opacity: 0;
}
.controls {
  position: absolute;
  top: 14px;
  right: 14px;
  display: flex;
  gap: 6px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.3s ease;
}
.controls.shown {
  opacity: 1;
  pointer-events: auto;
}
.controls button {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  font-size: 18px;
  color: rgb(255 255 255 / 0.75);
  background: rgb(255 255 255 / 0.08);
  transition: background 0.15s ease;
}
.controls button:hover {
  color: #fff;
  background: rgb(255 255 255 / 0.18);
}
.controls button:last-child:hover {
  background: rgb(220 50 70 / 0.7);
}
.status {
  position: absolute;
  bottom: 18px;
  left: 0;
  right: 0;
  text-align: center;
  font:
    500 13px ui-sans-serif,
    system-ui,
    sans-serif;
  letter-spacing: 0.04em;
  opacity: 0;
  transition: opacity 0.4s ease;
}
.status.shown {
  opacity: 0.45;
}
</style>
