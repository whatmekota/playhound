<script setup lang="ts">
/**
 * Square icon-only button. `label` is required: it becomes the aria-label and
 * the tooltip, so an icon is never a mystery.
 *
 * `active` makes it a toggle (it then carries aria-pressed); leave it out for
 * a plain action. `loading` swaps the icon for a ring and takes no presses.
 */
withDefaults(defineProps<{
  icon: string
  label: string
  /** Shortcut shown in the tooltip. */
  kbd?: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  /** `glass` is for controls drawn over video. */
  variant?: 'ghost' | 'solid' | 'glass'
  active?: boolean
  disabled?: boolean
  loading?: boolean
  /** Tooltip placement. */
  tip?: 'top' | 'bottom' | 'left' | 'right'
}>(), {
  size: 'sm',
  variant: 'ghost',
  tip: 'top',
  // Not false: a button that is no toggle must not say "not pressed".
  active: undefined,
})

const SIZE = {
  xs: 'h-6 w-6 text-[13px] rounded-[var(--radius-sm)]',
  sm: 'h-7 w-7 text-[15px] rounded-[var(--radius-sm)]',
  md: 'h-8 w-8 text-[16px] rounded-[var(--radius-md)]',
  lg: 'h-10 w-10 text-[19px] rounded-[var(--radius-md)]',
}

const VARIANT = {
  ghost: 'text-fg-muted hover:text-fg hover:bg-fg/8',
  solid: 'bg-surface-800 border border-edge-strong text-fg hover:bg-surface-700',
  glass: 'text-white/85 hover:text-white hover:bg-white/14',
}

// Lit. Over video the theme's accent is no use (dark magenta on a dark scrim
// in the light theme): white on a lighter patch, the same in every theme.
const ACTIVE = {
  ghost: '!text-accent-300 bg-accent-soft',
  solid: '!text-accent-300 bg-accent-soft',
  glass: 'ui-on-video bg-white/22',
}
</script>

<template>
  <button
    v-tip="{ text: label, kbd, placement: tip }"
    type="button"
    :aria-label="label"
    :aria-pressed="active"
    :aria-busy="loading || undefined"
    :disabled="disabled || loading"
    class="focusable inline-flex shrink-0 pressable items-center justify-center relative disabled:opacity-35 disabled:pointer-events-none"
    :class="[SIZE[size], active ? ACTIVE[variant] : VARIANT[variant], loading ? 'is-loading' : '']"
  >
    <span v-if="loading" class="keep-motion border-2 border-current border-r-transparent rounded-full h-[0.9em] w-[0.9em] [animation:ph-spin_.7s_linear_infinite]" />
    <span v-else :class="icon" />
    <slot />
  </button>
</template>

<style scoped>
.ui-on-video {
  color: var(--on-video, #fff);
}
/* Waiting is not "unavailable": keep it readable while the ring turns. */
.is-loading:disabled {
  opacity: 0.75;
}
</style>
