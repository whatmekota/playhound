import type { Directive } from 'vue'

/** Pictures that have been on screen once already, by URL. */
const shown = new Set<string>()

/**
 * A thumbnail fades in the first time it arrives, and never again: the lists
 * are windowed, so scrolling makes the same `<img>` over and over, and fading
 * each one in again read as flicker. On an `<img>` whose `class` is static
 * (Vue then leaves the class this adds alone).
 */
export const vThumbFade: Directive<HTMLImageElement> = {
  mounted(el) {
    const src = el.getAttribute('src')
    if (!src || shown.has(src))
      return
    shown.add(src)
    if (!el.complete)
      el.classList.add('animate-fade-in')
  },
}
