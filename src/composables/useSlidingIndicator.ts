import type { CSSProperties, MaybeRefOrGetter, Ref } from 'vue'
import { nextTick, onBeforeUnmount, onMounted, ref, toValue, watch } from 'vue'

/**
 * The bar or pill that slides to the selected item of a row (tabs, a
 * segmented control) or a column (the nav).
 *
 *   const root = ref<HTMLElement | null>(null)
 *   const { style } = useSlidingIndicator(root, '[aria-selected="true"]', 'x')
 *   <div ref="root" class="relative"> <span class="absolute left-0 …" :style="style" /> …items… </div>
 *
 * The indicator is an absolutely placed child of `root` at left 0 / top 0.
 * It is moved with a transform and sized along the axis; on first paint (and
 * while nothing is selected) there is no transition, so it does not grow
 * from the corner. It follows on its own when the selected item changes
 * (the attributes under `root` are watched) and when the row is resized.
 */
export function useSlidingIndicator(
  root: MaybeRefOrGetter<HTMLElement | null | undefined>,
  selector: string,
  axis: 'x' | 'y' = 'x',
): { style: Readonly<Ref<CSSProperties>>, update: () => void } {
  const style = ref<CSSProperties>({ opacity: 0 })
  let placed = false
  let ro: ResizeObserver | null = null
  let mo: MutationObserver | null = null

  function update() {
    const box = toValue(root)
    const item = box?.querySelector<HTMLElement>(selector)
    if (!box || !item) {
      placed = false
      style.value = { opacity: 0 }
      return
    }
    const pos = axis === 'x' ? item.offsetLeft : item.offsetTop
    const size = axis === 'x' ? item.offsetWidth : item.offsetHeight
    const next: CSSProperties = {
      transform: axis === 'x' ? `translate3d(${pos}px,0,0)` : `translate3d(0,${pos}px,0)`,
      [axis === 'x' ? 'width' : 'height']: `${size}px`,
      transition: placed
        ? `transform var(--dur) var(--ease-out), ${axis === 'x' ? 'width' : 'height'} var(--dur) var(--ease-out)`
        : 'none',
    }
    // Hidden (a kept-alive view, a closed panel) measures as nothing: wait for a real size.
    placed = size > 0
    const prev = style.value
    if (prev.transform !== next.transform || prev.width !== next.width || prev.height !== next.height || prev.transition !== next.transition)
      style.value = next
  }

  function observe(box: HTMLElement | null | undefined) {
    ro?.disconnect()
    mo?.disconnect()
    if (!box)
      return
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update)
      ro.observe(box)
    }
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(update)
      mo.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-selected', 'aria-checked', 'aria-current', 'aria-pressed', 'data-active'] })
    }
  }

  onMounted(() => {
    observe(toValue(root))
    update()
  })
  watch(() => toValue(root), async (box) => {
    observe(box)
    await nextTick()
    update()
  })
  onBeforeUnmount(() => {
    ro?.disconnect()
    mo?.disconnect()
  })

  return { style, update }
}
