<script setup lang="ts">
import type { InspectorId } from '~/lib/views'
import { computed, ref } from 'vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { usePhonePanel } from '~/composables/usePhonePanel'
import { useAndroidBack } from '~/lib/android/back'
import { INSPECTOR_COMPONENTS } from '~/lib/viewComponents'
import { findView } from '~/lib/views'
import { usePluginStore } from '~/stores/pluginStore'
import { DRAWER_MAX, DRAWER_MIN, useUiStore } from '~/stores/uiStore'

const ui = useUiStore()
const pluginStore = usePluginStore()
/**
 * On a phone the drawer holds one panel: no width, no split, no pin. It is
 * a full-screen page, except on the player with something loaded, where it
 * sits beside the video (usePhonePanel, styles/android.css .ph-beside).
 */
const compact = useCompactLayout()
const beside = usePhonePanel().beside

/** The Plugins drawer is titled after the plugin it shows. */
function titleOf(id: InspectorId) {
  const p = id === 'plugins' ? pluginStore.shownPanel : null
  return p ? p.panel?.title || p.manifest.name : findView(id)?.label
}
const pluginIcon = (id: InspectorId) => (id === 'plugins' ? pluginStore.shownPanel?.panel?.icon : undefined)

const slots = computed(() => {
  const out: { id: InspectorId, pinned: boolean }[] = []
  if (compact.value) {
    const id = ui.inspector ?? ui.pinned
    return id ? [{ id, pinned: false }] : out
  }
  if (ui.pinned)
    out.push({ id: ui.pinned, pinned: true })
  if (ui.inspector && ui.inspector !== ui.pinned)
    out.push({ id: ui.inspector, pinned: false })
  return out
})

// On a phone the phone's Back closes the panel, like its X.
useAndroidBack(() => compact.value && slots.value.length > 0, () => {
  const shown = slots.value[0]
  if (shown)
    ui.closeInspector(shown.id)
})

// ─── Width ──────────────────────────────────────────────────────────────────
const resizing = ref(false)
function onResizeDown(e: PointerEvent) {
  e.preventDefault()
  const startX = e.clientX
  const startW = ui.drawerWidth
  resizing.value = true
  const move = (ev: PointerEvent) => {
    // The drawer sits on the right, so dragging left widens it.
    ui.drawerWidth = Math.max(DRAWER_MIN, Math.min(DRAWER_MAX, startW - (ev.clientX - startX)))
  }
  const up = () => {
    resizing.value = false
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

// ─── Split ──────────────────────────────────────────────────────────────────
const bodyEl = ref<HTMLElement | null>(null)
function onSplitDown(e: PointerEvent) {
  e.preventDefault()
  const startY = e.clientY
  const startH = ui.pinnedHeight
  const total = bodyEl.value?.clientHeight ?? 600
  const move = (ev: PointerEvent) => {
    ui.pinnedHeight = Math.max(20, Math.min(80, startH + ((ev.clientY - startY) / total) * 100))
  }
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}
</script>

<template>
  <!-- Beside the video it comes and goes at once: the video takes its room
       back straight away, with nothing left fading beside it. -->
  <Transition name="drawer" :css="!(compact && beside)">
    <aside
      v-if="ui.drawerOpen"
      class="bg-surface-900 flex shrink-0 overflow-hidden"
      :class="!compact ? 'border-l border-edge relative' : beside ? 'ph-beside' : 'border-l border-edge fixed right-0 top-0 left-[var(--phone-rail-w,0px)] bottom-[var(--mobile-nav-h)] z-[600]'"
      :style="compact ? undefined : { width: `${ui.drawerWidth}px` }"
    >
      <div
        v-if="!compact"
        class="w-1.5 cursor-col-resize transition-colors bottom-0 left-0 top-0 absolute z-10"
        :class="resizing ? 'bg-accent/50' : 'hover:bg-accent/30'"
        @pointerdown="onResizeDown"
      />

      <div ref="bodyEl" class="flex flex-1 flex-col min-w-0" :style="compact ? undefined : { width: `${ui.drawerWidth}px` }">
        <template v-for="(slot, i) in slots" :key="slot.id">
          <div
            v-if="i > 0"
            class="bg-edge shrink-0 h-1 cursor-row-resize transition-colors hover:bg-accent/40"
            @pointerdown="onSplitDown"
          />
          <section
            class="flex flex-col min-h-0"
            :class="slot.pinned && slots.length > 1 ? 'shrink-0' : 'flex-1'"
            :style="slot.pinned && slots.length > 1 ? { height: `${ui.pinnedHeight}%` } : undefined"
          >
            <header class="pl-4 pr-2 border-b border-edge flex shrink-0 gap-2 h-12 items-center">
              <span v-if="pluginIcon(slot.id)" class="plugin-icon text-[16px] text-accent-300 shrink-0" v-html="pluginIcon(slot.id)" />
              <span v-else :class="findView(slot.id)?.icon" class="text-[16px] text-accent-300 shrink-0" />
              <h2 class="text-[14px] tracking-[-0.01em] font-semibold truncate">
                {{ titleOf(slot.id) }}
              </h2>
              <div class="ml-auto flex shrink-0 gap-0.5 items-center">
                <UiIconButton
                  v-if="!compact"
                  :icon="slot.pinned ? 'i-carbon-pin-filled' : 'i-carbon-pin'"
                  :label="slot.pinned ? 'Unpin' : 'Pin above other panels'"
                  :active="slot.pinned"
                  tip="bottom"
                  size="sm"
                  @click="ui.togglePin(slot.id)"
                />
                <UiIconButton icon="i-carbon-close" label="Close" tip="bottom" :size="compact ? 'lg' : 'sm'" @click="ui.closeInspector(slot.id)" />
              </div>
            </header>
            <Transition name="t-fade" mode="out-in">
              <KeepAlive :max="4">
                <component :is="INSPECTOR_COMPONENTS[slot.id]" :key="slot.id" class="flex-1 min-h-0" />
              </KeepAlive>
            </Transition>
          </section>
        </template>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.drawer-enter-active,
.drawer-leave-active {
  transition:
    width var(--dur-slow) var(--ease-out),
    opacity var(--dur) var(--ease-out);
}
.drawer-enter-from,
.drawer-leave-to {
  width: 0 !important;
  opacity: 0;
}
</style>
