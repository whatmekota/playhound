import type { Appearance } from '~/lib/appearance'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { motionLevel } from '~/composables/useMotionLevel'
import { APPEARANCE_EVENT, DEFAULT_APPEARANCE, normaliseAppearance, rootAttrs } from '~/lib/appearance'
import { KEYS } from '~/lib/persist'

/** Tell whoever reads colours or sizes in JavaScript (canvases) that the look changed. */
export function announceAppearance() {
  try {
    window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT))
  }
  catch {}
}

/** Put an Appearance on <html> (index.html does the same before the first paint). */
export function applyAppearance(a: Appearance, root: HTMLElement = document.documentElement) {
  const { attrs, vars } = rootAttrs(a)
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null)
      root.removeAttribute(name)
    else
      root.setAttribute(name, value)
  }
  for (const [name, value] of Object.entries(vars)) {
    if (value === null)
      root.style.removeProperty(name)
    else
      root.style.setProperty(name, value)
  }
}

/**
 * Accent colour, corners, animation level and frosted glass (lib/appearance.ts).
 * The theme itself stays in the theme store.
 */
export const useAppearanceStore = defineStore('appearance', () => {
  function read(): Appearance {
    try {
      return normaliseAppearance(localStorage.getItem(KEYS.appearance.key))
    }
    catch {
      return { ...DEFAULT_APPEARANCE }
    }
  }

  const state = ref<Appearance>(read())

  function apply() {
    applyAppearance(state.value)
    motionLevel.value = state.value.motion
    announceAppearance()
  }

  /** Change some of it: stored, applied and announced at once. */
  function set(patch: Partial<Appearance>) {
    state.value = normaliseAppearance({ ...state.value, ...patch })
    try {
      localStorage.setItem(KEYS.appearance.key, JSON.stringify(state.value))
    }
    catch {}
    apply()
  }

  /** Back to the theme's own accent, default corners, the system's animation choice, glass on. */
  function reset() {
    set({ ...DEFAULT_APPEARANCE })
  }

  apply()

  return { state, set, reset }
})
