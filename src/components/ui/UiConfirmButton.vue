<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import UiButton from './UiButton.vue'

/**
 * A button that asks once more before it acts: the first press turns it into
 * its question (`confirmLabel`, in the danger colour), a second press within
 * `timeout` ms emits `confirm`. Left alone, or when the focus moves away, it
 * goes back. Its width fits the longer of the two labels, so nothing beside
 * it moves when it changes.
 *
 *   <UiConfirmButton icon="i-carbon-trash-can" confirm-label="Delete all?" @confirm="wipe">
 *     Delete all
 *   </UiConfirmButton>
 */
const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'ghost' | 'subtle' | 'danger'
  size?: 'xs' | 'sm' | 'md' | 'lg'
  icon?: string
  iconRight?: string
  loading?: boolean
  disabled?: boolean
  /** Fill the width of the parent. */
  block?: boolean
  /** What the button says while it waits for the second press. */
  confirmLabel?: string
  /** ms it waits for the second press. */
  timeout?: number
}>(), {
  variant: 'secondary',
  size: 'sm',
  confirmLabel: 'Sure?',
  timeout: 4000,
})

const emit = defineEmits<{ confirm: [] }>()

const armed = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null

function disarm() {
  if (timer)
    clearTimeout(timer)
  timer = null
  armed.value = false
}

function press() {
  if (armed.value) {
    disarm()
    emit('confirm')
    return
  }
  armed.value = true
  timer = setTimeout(disarm, props.timeout)
}

onBeforeUnmount(disarm)
</script>

<template>
  <UiButton
    :variant="armed ? 'danger' : variant"
    :size="size"
    :icon="icon"
    :icon-right="iconRight"
    :loading="loading"
    :disabled="disabled"
    :block="block"
    @click="press"
    @blur="disarm"
    @keydown.esc="disarm"
  >
    <!-- Both labels share one cell: the button is as wide as the longer one. -->
    <span class="grid justify-items-center">
      <span class="col-start-1 row-start-1" :class="armed ? 'invisible' : ''"><slot /></span>
      <span class="col-start-1 row-start-1" :class="armed ? '' : 'invisible'" :aria-hidden="!armed">{{ confirmLabel }}</span>
    </span>
    <span class="sr-only" aria-live="polite">{{ armed ? 'Press again to confirm' : '' }}</span>
  </UiButton>
</template>
