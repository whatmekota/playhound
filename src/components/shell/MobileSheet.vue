<script setup lang="ts">
import { useAndroidBack } from '~/lib/android/back'

/**
 * A sheet in the phone layout: up from the bottom bar, or in from the right
 * when the phone is held sideways (styles/android.css). Tapping outside it,
 * or the phone's Back, closes it. Used by the bottom bar's Tools and More,
 * and the player's "…" in phone fullscreen.
 *
 * `overVideo`: the sheet is there to change what is playing, so it leaves
 * the video undimmed, and held sideways it is one narrow column with the
 * video showing beside it.
 */
defineProps<{ label: string, overVideo?: boolean }>()
const open = defineModel<boolean>('open', { required: true })
useAndroidBack(() => open.value, () => (open.value = false))
</script>

<template>
  <Teleport to="body">
    <Transition name="t-sheet">
      <div
        v-if="open"
        class="mobile-sheet-backdrop inset-0 fixed z-[640]"
        :class="overVideo ? '' : 'bg-black/40'"
        @pointerdown.self="open = false"
      >
        <div
          class="mobile-sheet px-3 pb-3 pt-2 scroll-y border-t border-edge bg-surface-900 shadow-[var(--shadow-pop)] absolute"
          :class="overVideo ? 'is-over-video' : ''"
          role="dialog"
          :aria-label="label"
        >
          <div class="mobile-sheet-handle mx-auto mb-2 rounded-full bg-fg/20 h-1 w-10" />
          <slot />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
