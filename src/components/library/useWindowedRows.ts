import type { MaybeRefOrGetter, Ref } from 'vue'
import { useElementSize } from '@vueuse/core'
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, ref, toValue, watch } from 'vue'

export interface WindowRow<T> {
  index: number
  top: number
  cells: { item: T, index: number }[]
}

/**
 * Only the rows in view (plus a margin) are rendered, so ten thousand videos
 * cost the same as forty. Rows are absolutely placed inside a spacer of the
 * full height, which keeps the native scrollbar honest.
 *
 * `cols` and `rowH` are functions of the scroller's inner width, which this
 * measures, so a grid can fit as many columns as the space allows.
 */
export function useWindowedRows<T>(opts: {
  scroller: Ref<HTMLElement | null>
  items: MaybeRefOrGetter<readonly T[]>
  cols?: (width: number) => number
  rowH: number | ((width: number, cols: number) => number)
  overscan?: number
}) {
  // Its last size in the page. Taken out of it (the shell's KeepAlive, while
  // another view shows) the scroller measures 0 × 0, and the hidden view laid
  // itself out again as one narrow column, then came back like that for a
  // moment before measuring again: cards popped in (a tester, on a phone).
  const measured = useElementSize(opts.scroller)
  const width = ref(measured.width.value)
  const height = ref(measured.height.value)
  // Anything measured out of the page is that 0 (width and height arrive one
  // at a time, so not only a 0 × 0).
  watch([measured.width, measured.height], ([w, h]) => {
    if (opts.scroller.value && !opts.scroller.value.isConnected)
      return
    width.value = w
    height.value = h
  }, { flush: 'sync' })
  const scrollTop = ref(0)
  const overscan = opts.overscan ?? 2
  let raf = 0

  function onScroll() {
    if (raf)
      return
    raf = requestAnimationFrame(() => {
      raf = 0
      scrollTop.value = opts.scroller.value?.scrollTop ?? 0
    })
  }
  onBeforeUnmount(() => cancelAnimationFrame(raf))

  // The scroller is re-created when the body switches between states.
  watch(opts.scroller, el => (scrollTop.value = el?.scrollTop ?? 0))

  // Inside the shell's KeepAlive the view is taken out of the page while
  // another one shows, and the browser forgets the scroller's position. Put
  // it back on return, and read what the browser settled on: otherwise the
  // rows are drawn where the list used to be scrolled to while the scroller
  // sits at the top, and the view looks empty.
  let kept = 0
  onDeactivated(() => {
    kept = scrollTop.value
  })
  onActivated(() => {
    void nextTick(() => {
      const el = opts.scroller.value
      if (!el)
        return
      if (kept && el.scrollTop !== kept)
        el.scrollTop = kept
      scrollTop.value = el.scrollTop
    })
  })

  const cols = computed(() => Math.max(1, opts.cols?.(width.value) ?? 1))
  const rowH = computed(() => Math.max(1, typeof opts.rowH === 'number' ? opts.rowH : opts.rowH(width.value, cols.value)))
  const count = computed(() => toValue(opts.items).length)
  const rowCount = computed(() => Math.ceil(count.value / cols.value))
  const totalH = computed(() => rowCount.value * rowH.value)

  const rows = computed(() => {
    const h = rowH.value
    const c = cols.value
    const list = toValue(opts.items)
    const first = Math.max(0, Math.floor(scrollTop.value / h) - overscan)
    const last = Math.min(rowCount.value, Math.ceil((scrollTop.value + Math.max(height.value, 400)) / h) + overscan)
    const out: WindowRow<T>[] = []
    for (let r = first; r < last; r++) {
      const start = r * c
      out.push({
        index: r,
        top: r * h,
        cells: list.slice(start, start + c).map((item, j) => ({ item, index: start + j })),
      })
    }
    return out
  })

  const visible = computed(() => rows.value.flatMap(r => r.cells.map(c => c.item)))

  /** Bring item `i` to the middle of the view. */
  function scrollToIndex(i: number, behavior: ScrollBehavior = 'smooth') {
    const el = opts.scroller.value
    if (i < 0 || !el)
      return
    const row = Math.floor(i / cols.value)
    el.scrollTo({ top: Math.max(0, row * rowH.value - height.value / 2 + rowH.value / 2), behavior })
  }

  function scrollToTop() {
    opts.scroller.value?.scrollTo({ top: 0 })
  }

  return { width, height, scrollTop, onScroll, rows, visible, totalH, cols, rowH, scrollToIndex, scrollToTop }
}
