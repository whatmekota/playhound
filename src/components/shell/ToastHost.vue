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

/**
 * A leaving card steps out of the flow so the others can glide into its place
 * (t-toast's move). It is pinned from the stack's bottom edge, the edge that
 * stays put while the stack gets shorter.
 */
function pinLeaving(el: Element) {
  const card = el as HTMLElement
  const box = stack.value
  if (!box)
    return
  const bottom = box.clientHeight - card.offsetTop - card.offsetHeight
  const { offsetLeft, offsetWidth } = card
  card.style.bottom = `${bottom}px`
  card.style.left = `${offsetLeft}px`
  card.style.width = `${offsetWidth}px`
}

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
    class="ph-toasts flex flex-col-reverse gap-2 pointer-events-none items-stretch fixed z-[1200]"
    :class="webviewPlaced ? 'is-low' : ''"
    aria-live="polite"
  >
    <TransitionGroup name="t-toast" @before-leave="pinLeaving">
      <div
        v-for="t in shown"
        :key="t.id"
        class="p-2 pr-2.5 text-left pop flex gap-2.5 min-w-0 pointer-events-auto items-center"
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

<!-- Not scoped: the position answers to classes on <html>, and the transition
     classes are put on by TransitionGroup. The t-toast rules are written
     under .ph-toasts so they hold whatever the shared stylesheet says for the
     same name. -->
<style>
/* One width for the whole stack: every card is as wide as the widest. */
.ph-toasts {
  left: 50%;
  bottom: calc(var(--dock-h) + 44px);
  transform: translateX(-50%);
  width: max-content;
  min-width: min(280px, calc(100vw - 32px));
  max-width: min(360px, calc(100vw - 32px));
}
/* Over the player bar, clear of a plugin's web page on the stage. */
.ph-toasts.is-low {
  bottom: 6px;
}
/* The phone layout: above its player bar and nav, whatever the nav's height
   (none when the phone is held sideways or in fullscreen). */
.ph-compact .ph-toasts:not(.is-low) {
  bottom: calc(var(--mobile-nav-h, 0px) + 140px);
}
/* A narrow window with the mini player in the stage's corner: to the left, clear of it. */
@media (max-width: 1099px) {
  html.ph-mini:not(.ph-compact) .ph-toasts:not(.is-low) {
    left: calc(var(--nav-w) + 16px);
    transform: none;
    max-width: min(360px, calc((100vw - var(--nav-w) - var(--rail-w)) * 0.6 - 48px));
    min-width: min(240px, calc((100vw - var(--nav-w) - var(--rail-w)) * 0.6 - 48px));
  }
}

.ph-toasts > .t-toast-enter-active {
  transition:
    opacity var(--dur) var(--ease-out),
    transform var(--dur-slow) var(--ease-out);
}
.ph-toasts > .t-toast-leave-active {
  position: absolute;
  pointer-events: none;
  transition:
    opacity var(--dur-exit, 100ms) var(--ease-in, ease-in),
    transform var(--dur-exit, 100ms) var(--ease-in, ease-in);
}
.ph-toasts > .t-toast-move {
  transition: transform var(--dur) var(--ease-out);
}
.ph-toasts > .t-toast-enter-from {
  opacity: 0;
  transform: translateY(calc(12px * var(--shift, 1)));
}
.ph-toasts > .t-toast-leave-to {
  opacity: 0;
  transform: translateY(calc(6px * var(--shift, 1))) scale(0.98);
}
</style>
