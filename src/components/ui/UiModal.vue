<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useAndroidBack } from '~/lib/android/back'
import { useOccluder } from '~/lib/occluders'
import { escapeIsForPicker, isTopOverlay, popOverlay, pushOverlay } from '~/lib/overlayStack'

/**
 * Dialog. Teleported, backdrop-blurred, closes on Escape and backdrop click
 * (unless `persistent`). Header/footer are optional slots.
 *
 * On open the focus moves into it (to an `[autofocus]` element inside, or to
 * the card itself, unless something inside already took it); on close it goes
 * back to where it was.
 */
const props = withDefaults(defineProps<{
  title?: string
  subtitle?: string
  icon?: string
  /** Card width; any CSS length. */
  width?: string
  persistent?: boolean
  /** Escape closes it and carries on to the app, where it means panic. */
  passEscape?: boolean
  /** No body padding (for full-bleed content). */
  flush?: boolean
  /** The card's greatest height; any CSS length. */
  maxHeight?: string
  /**
   * The card is always its greatest height and the body does not scroll: the
   * content fills it (flex-1 min-h-0) and scrolls its own panes. For dialogs
   * with a side menu, such as Settings.
   */
  fill?: boolean
}>(), { width: '480px', maxHeight: 'min(86vh, 900px)' })

const open = defineModel<boolean>('open', { default: false })

function close() {
  if (!props.persistent)
    open.value = false
}

/** Its place in the stack of open layers, while open. */
let layer: symbol | null = null

function onKey(e: KeyboardEvent) {
  // Escape belongs to the layer in front: one press closes one thing.
  if (e.key === 'Escape' && !isTopOverlay(layer))
    return
  // An open select picker takes this press for itself.
  if (e.key === 'Escape' && escapeIsForPicker(e)) {
    e.stopPropagation()
    return
  }
  if (e.key === 'Escape') {
    if (!props.passEscape) {
      e.stopPropagation()
      e.preventDefault()
    }
    close()
  }
}

const titleId = useId()
const card = ref<HTMLElement | null>(null)
/** What had the focus when the dialog opened. */
let cameFrom: HTMLElement | null = null

async function focusIn() {
  const before = document.activeElement
  cameFrom = before instanceof HTMLElement && before !== document.body ? before : null
  await nextTick()
  const box = card.value
  // Something inside may have taken the focus itself (a search field on mount).
  if (!box || !open.value || box.contains(document.activeElement))
    return
  const first = box.querySelector<HTMLElement>('[autofocus]')
  ;(first ?? box).focus({ preventScroll: true })
}

function focusBack() {
  const to = cameFrom
  cameFrom = null
  // Only when the focus is still the dialog's to give: not when the user has
  // already moved on to something else.
  const now = document.activeElement
  const ours = !now || now === document.body || !now.isConnected || !!card.value?.contains(now)
  if (to?.isConnected && ours)
    to.focus({ preventScroll: true })
}

watch(open, (v) => {
  if (v) {
    layer ??= pushOverlay('modal')
    document.addEventListener('keydown', onKey, true)
    void focusIn()
  }
  else {
    popOverlay(layer)
    layer = null
    document.removeEventListener('keydown', onKey, true)
    focusBack()
  }
}, { immediate: true })

onBeforeUnmount(() => {
  popOverlay(layer)
  layer = null
  document.removeEventListener('keydown', onKey, true)
})

// Its backdrop covers the window, plugins' web pages included.
useOccluder(() => open.value)

// The phone's Back closes it, like Escape. A persistent one stays, but Back
// still belongs to it: it would otherwise leave the app mid-way.
useAndroidBack(() => open.value, close)
</script>

<template>
  <Teleport to="body">
    <Transition name="t-modal">
      <div
        v-if="open"
        class="ui-backdrop ui-modal-backdrop p-4 flex items-center inset-0 justify-center fixed z-[900] backdrop-blur-sm"
        @pointerdown.self="close"
      >
        <div
          ref="card"
          class="ui-modal-card outline-none rounded-[var(--radius-xl)] bg-surface-850 flex flex-col max-w-full shadow-[var(--shadow-pop)] overflow-hidden"
          :style="{ width, maxHeight, height: fill ? maxHeight : undefined }"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="title && !$slots.header ? titleId : undefined"
          :aria-label="title && $slots.header ? title : undefined"
          tabindex="-1"
        >
          <header v-if="title || $slots.header" class="px-5 pb-3 pt-4 flex shrink-0 gap-3 items-start">
            <div v-if="icon" class="text-accent-300 rounded-[var(--radius-md)] bg-accent-soft center shrink-0 h-9 w-9">
              <span :class="icon" class="text-[18px]" />
            </div>
            <div class="flex-1 min-w-0">
              <slot name="header">
                <h2 :id="titleId" class="text-[16px] text-fg tracking-[-0.01em] font-semibold">
                  {{ title }}
                </h2>
                <p v-if="subtitle" class="text-[12.5px] text-fg-muted mt-0.5">
                  {{ subtitle }}
                </p>
              </slot>
            </div>
            <button
              v-if="!persistent"
              type="button"
              class="ui-modal-close text-fg-faint rounded-[var(--radius-sm)] center shrink-0 h-7 w-7 hover:text-fg hover:bg-fg/8"
              aria-label="Close"
              @click="open = false"
            >
              <span class="i-carbon-close text-[16px]" />
            </button>
          </header>
          <div class="flex-1 min-h-0" :class="[fill ? 'flex flex-col overflow-hidden' : 'scroll-y', flush ? '' : 'px-5 pb-5']">
            <slot />
          </div>
          <footer v-if="$slots.footer" class="px-5 py-3 border-t border-edge bg-surface-900/50 flex shrink-0 gap-2 items-center justify-end">
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* One tint for every backdrop, from the theme. */
.ui-modal-backdrop {
  background: var(--scrim, rgba(0, 0, 0, 0.55));
}
</style>
