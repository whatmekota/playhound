<script setup lang="ts">
import type { MenuItem } from './menu'
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useAndroidBack } from '~/lib/android/back'
import { useOccluder } from '~/lib/occluders'
import { isTopOverlay, popOverlay, pushOverlay } from '~/lib/overlayStack'
import UiMenu from './UiMenu.vue'

/**
 * Right-click menu at a point.
 *
 *   const menu = ref<{ x: number, y: number, items: MenuItem[] } | null>(null)
 *   <div @contextmenu.prevent="menu = { x: $event.clientX, y: $event.clientY, items: [...] }" />
 *   <UiContextMenu v-model="menu" />
 */
const model = defineModel<{ x: number, y: number, items: MenuItem[] } | null>({ default: null })
const el = ref<HTMLElement | null>(null)
const pos = ref({ x: 0, y: 0 })
// Never taller than the window: a long menu (or a big interface size on a phone) scrolls instead of running off it.
const maxH = ref(0)

function close() {
  model.value = null
}

function onDown(e: PointerEvent) {
  if (!el.value?.contains(e.target as Node))
    close()
}
/** Its place in the stack of open layers, while open. */
let layer: symbol | null = null
function dropLayer() {
  popOverlay(layer)
  layer = null
}

function onKey(e: KeyboardEvent) {
  // Escape belongs to the layer in front: one press closes one thing.
  if (e.key === 'Escape' && !isTopOverlay(layer))
    return
  if (e.key === 'Escape') {
    e.stopPropagation()
    close()
  }
}

watch(model, async (m) => {
  if (m)
    layer ??= pushOverlay('menu')
  else
    dropLayer()
  if (m) {
    pos.value = { x: m.x, y: m.y }
    maxH.value = Math.max(120, window.innerHeight - 16)
    await nextTick()
    // Its layout size, not getBoundingClientRect: it opens scaled to 96%
    // (t-pop), which measured a long menu short, so it was placed that much
    // too low and its last items ran off the bottom of a phone.
    const box = el.value
    if (box) {
      pos.value = {
        x: Math.max(8, Math.min(m.x, window.innerWidth - box.offsetWidth - 8)),
        y: Math.max(8, Math.min(m.y, window.innerHeight - box.offsetHeight - 8)),
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
  }
  else {
    document.removeEventListener('pointerdown', onDown, true)
    document.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', close)
    window.removeEventListener('resize', close)
  }
})

onBeforeUnmount(() => {
  close()
  dropLayer()
  document.removeEventListener('pointerdown', onDown, true)
  document.removeEventListener('keydown', onKey, true)
  window.removeEventListener('blur', close)
  window.removeEventListener('resize', close)
})

// A plugin's web page under it steps aside while it is open.
useOccluder(() => !!model.value, () => el.value)
// The phone's Back closes it, like Escape.
useAndroidBack(() => !!model.value, close)
</script>

<template>
  <Teleport to="body">
    <Transition name="t-pop">
      <div
        v-if="model"
        ref="el"
        data-ui-popover
        class="p-1 overscroll-contain pop fixed z-[1100] overflow-y-auto"
        style="transform-origin: top left; --pop-dy: 0"
        :style="{ left: `${pos.x}px`, top: `${pos.y}px`, maxHeight: `${maxH}px` }"
        @contextmenu.prevent
      >
        <UiMenu :items="model.items" @done="close" />
      </div>
    </Transition>
  </Teleport>
</template>
