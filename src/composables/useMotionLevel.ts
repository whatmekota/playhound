import type { MotionLevel } from '~/lib/appearance'
import { computed, ref } from 'vue'
import { normaliseAppearance } from '~/lib/appearance'
import { KEYS } from '~/lib/persist'

/**
 * The animation level (Settings → Appearance), for motion that JavaScript
 * drives: a count-up, a view transition, a FLIP, a canvas "pop". CSS follows
 * <html data-motion> by itself (styles/main.css); anything animated from a
 * script has to look at `motionReduced` and skip to the end state.
 *
 * Module-level, so it can be read anywhere without a store. The appearance
 * store writes `motionLevel` when the setting changes.
 */

function stored(): MotionLevel {
  try {
    return normaliseAppearance(localStorage.getItem(KEYS.appearance.key)).motion
  }
  catch {
    return 'system'
  }
}

/** The chosen level: system (the OS decides), full, subtle or off. */
export const motionLevel = ref<MotionLevel>(stored())

const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null
const osReduced = ref(query?.matches ?? false)
query?.addEventListener?.('change', e => (osReduced.value = e.matches))

/** Nothing should move: the level is off, or it is left to an OS that asks for less motion. */
export const motionReduced = computed(() =>
  motionLevel.value === 'off' || (motionLevel.value === 'system' && osReduced.value),
)
