<script setup lang="ts">
import type { Toast } from '~/composables/useToast'
import { computed, ref } from 'vue'
import { useToast } from '~/composables/useToast'
import { useOccluder } from '~/lib/occluders'
import { webviewPlaced } from '~/plugins/webview'

const { toasts, dismiss, hold, release } = useToast()

// A plugin's web page would draw over the toasts: it steps aside while one is up over it.
const stack = ref<HTMLElement | null>(null)
useOccluder(() => toasts.length > 0, () => stack.value)

/**
 * With a plugin's web page on the stage, a toast over the stage would hide the
 * whole page while it shows. So it goes down over the player bar instead, one
 * at a time, clear of the page.
 */
const shown = computed(() => (webviewPlaced.value ? toasts.slice(-1) : toasts))

const KIND_ICON: Record<Toast['kind'], string> = {
  info: 'i-carbon-information-filled',
  success: 'i-carbon-checkmark-filled',
  warn: 'i-carbon-warning-filled',
  error: 'i-carbon-error-filled',
}
const KIND_TONE: Record<Toast['kind'], string> = {
  info: 'text-fg-muted',
  success: 'text-ok',
  warn: 'text-warn',
  error: 'text-danger',
}
</script>

<template>
  <div
    ref="stack"
    class="flex flex-col-reverse gap-2 max-w-[calc(100vw-32px)] w-[360px] pointer-events-none items-center left-1/2 fixed z-[1200] -translate-x-1/2"
    :class="webviewPlaced ? 'bottom-[6px]' : 'bottom-[calc(var(--dock-h)+44px)]'"
    aria-live="polite"
  >
    <TransitionGroup name="t-slide-up">
      <div
        v-for="t in shown"
        :key="t.id"
        class="p-2 pr-2.5 pop flex gap-2.5 max-w-full pointer-events-auto items-center"
        @pointerenter="hold(t.id)"
        @pointerleave="release(t.id)"
      >
        <img v-if="t.image" :src="t.image" alt="" class="rounded-[var(--radius-sm)] shrink-0 h-9 w-16 object-cover">
        <div v-else class="rounded-[var(--radius-sm)] bg-fg/6 center shrink-0 h-8 w-8" :class="KIND_TONE[t.kind]">
          <span :class="t.icon ?? KIND_ICON[t.kind]" class="text-[16px]" />
        </div>
        <div class="py-0.5 flex-1 min-w-0">
          <p class="text-[13px] text-fg font-medium truncate">
            {{ t.message }}
          </p>
          <p v-if="t.detail" class="text-[12px] text-fg-muted" :class="t.wrap ? 'line-clamp-4' : 'truncate'">
            {{ t.detail }}
          </p>
        </div>
        <button
          v-if="t.action"
          type="button"
          class="text-[12.5px] text-accent-300 font-medium px-2 rounded-[var(--radius-sm)] shrink-0 h-7 hover:bg-accent-soft"
          @click="t.action.run(); dismiss(t.id)"
        >
          {{ t.action.label }}
        </button>
        <button
          type="button"
          class="text-fg-faint rounded-[var(--radius-sm)] center shrink-0 h-6 w-6 hover:text-fg hover:bg-fg/8"
          aria-label="Dismiss"
          @click="dismiss(t.id)"
        >
          <span class="i-carbon-close text-[13px]" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>
