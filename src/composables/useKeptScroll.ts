import type { Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { onActivated } from 'vue'

/**
 * Keeps a scroller's position while its view sits in KeepAlive, out of the page.
 *
 * The position is read as it scrolls: by the time onDeactivated runs the
 * element is already detached and reports 0. Call `reset()` when the element
 * starts showing something else (another post, another list).
 */
export function useKeptScroll(el: Ref<HTMLElement | null | undefined>) {
  let top = 0
  useEventListener(el, 'scroll', () => {
    top = el.value?.scrollTop ?? 0
  }, { passive: true })
  onActivated(() => {
    const e = el.value
    if (e && top && e.scrollTop !== top)
      e.scrollTop = top
  })
  return {
    reset: () => {
      top = 0
    },
    /** The last position seen, for callers that restore by hand. */
    top: () => top,
  }
}
