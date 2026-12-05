<script setup lang="ts">
import { useElementSize } from '@vueuse/core'
import { computed, onBeforeUnmount, ref, watchEffect } from 'vue'
import { playerChrome } from '~/composables/playerChrome'
import { useRailLayout } from '~/composables/useCompactLayout'
import { usePhonePanel } from '~/composables/usePhonePanel'
import { usePlayerControls } from '~/composables/usePlayerControls'
import { useQuickControls } from '~/composables/useQuickControls'
import { phoneItem, STRIP_BUTTON, stripColumns } from '~/lib/playerControls'
import { usePlayerStore } from '~/stores/playerStore'
import PhoneQuick from './PhoneQuick.vue'

/**
 * The phone's strip of buttons over one side of the video (Settings → Player
 * controls), in the full player (VideoPlayer). It comes and goes with the
 * player's own controls (`shown`), or stays, dimmed, if the viewer asked.
 * A column down the side; another beside it when the picture is too short.
 * It keeps clear of the title along the top, a running edge's badge in the
 * top right, and the player bar when that lies over the video.
 */
const props = defineProps<{ shown: boolean }>()

const controls = usePlayerControls()
const q = useQuickControls()
const player = usePlayerStore()
const rail = useRailLayout()
const panel = usePhonePanel()

const side = computed(() => controls.prefs.value.phone.side)
const always = computed(() => controls.prefs.value.phone.always)
/** The built-in buttons that have something to do, then the plugins' commands picked. */
const pluginByKey = computed(() => new Map(controls.pluginStrip.value.map(b => [b.key, b])))
const items = computed<string[]>(() => [...controls.phone.value.strip.filter(q.usable), ...pluginByKey.value.keys()])

/** The player bar lies over the bottom of the video sideways and in fullscreen (CompactDock). */
const bottom = computed(() => ((rail.value || player.isFullscreen) && !panel.open.value ? 72 : 12))
const top = computed(() => 64 + (side.value === 'right' && q.edgeLive.value ? 52 : 0))

const areaEl = ref<HTMLElement | null>(null)
const areaH = useElementSize(areaEl).height
const columns = computed(() => stripColumns(items.value, areaH.value || 400))
/** The slider gives way to a short picture. */
const sliderH = computed(() => Math.max(STRIP_BUTTON * 2, Math.min(phoneItem('intensitySlider').height, areaH.value || 400)))

const state = computed(() => (props.shown ? 'is-shown' : always.value ? 'is-dim' : 'is-hidden'))

// While the strip shows the intensity level, the player's notice leaves it out.
watchEffect(() => {
  playerChrome.levelShown = state.value !== 'is-hidden' && items.value.some(id => id === 'intensity' || id === 'intensitySlider')
})
onBeforeUnmount(() => (playerChrome.levelShown = false))
</script>

<template>
  <div
    v-if="items.length"
    ref="areaEl"
    class="ps-area"
    :class="[`is-${side}`, state]"
    :style="{ top: `${top}px`, bottom: `${bottom}px` }"
    role="toolbar"
    aria-label="Quick controls"
    aria-orientation="vertical"
  >
    <div v-for="(col, i) in columns" :key="i" class="ps-col">
      <PhoneQuick v-for="id in col" :id="id" :key="id" look="strip" :height="sliderH" :plugin="pluginByKey.get(id)" />
    </div>
  </div>
</template>

<style scoped>
.ps-area {
  position: absolute;
  z-index: 25;
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  transition: opacity var(--dur) var(--ease-out);
}
/* The first column hugs the edge; more grow inward. */
.ps-area.is-right {
  right: 10px;
  flex-direction: row-reverse;
}
.ps-area.is-left {
  left: 10px;
}
.ps-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: auto;
}
.ps-area.is-dim {
  opacity: 0.5;
}
.ps-area.is-hidden {
  opacity: 0;
}
.ps-area.is-hidden .ps-col {
  pointer-events: none;
}
</style>
