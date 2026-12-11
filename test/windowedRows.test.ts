import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { useWindowedRows } from '../src/components/library/useWindowedRows'

// A ResizeObserver the test drives: report(el, w, h) as the browser would.
const observers = new Set<{ cb: ResizeObserverCallback, els: Set<Element> }>()
class FakeRO {
  o: { cb: ResizeObserverCallback, els: Set<Element> }
  constructor(cb: ResizeObserverCallback) {
    this.o = { cb, els: new Set() }
    observers.add(this.o)
  }

  observe(el: Element) { this.o.els.add(el) }
  unobserve(el: Element) { this.o.els.delete(el) }
  disconnect() { observers.delete(this.o) }
}
function report(el: Element, w: number, hh: number) {
  for (const o of observers) {
    if (o.els.has(el))
      o.cb([{ target: el, contentRect: { width: w, height: hh }, contentBoxSize: [{ inlineSize: w, blockSize: hh }] } as unknown as ResizeObserverEntry], o as unknown as ResizeObserver)
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  observers.clear()
  document.body.innerHTML = ''
})

describe('windowed rows', () => {
  it('keeps its size while a KeepAlive has it out of the page', async () => {
    vi.stubGlobal('ResizeObserver', FakeRO)
    let win!: ReturnType<typeof useWindowedRows<number>>
    const scroller = ref<HTMLElement | null>(null)
    const List = defineComponent({
      name: 'List',
      setup() {
        win = useWindowedRows({ scroller, items: () => Array.from({ length: 100 }, (_, i) => i), cols: w => Math.max(1, Math.floor(w / 200)), rowH: 100 })
        return () => h('div', { ref: scroller })
      },
    })
    const Other = defineComponent({ name: 'Other', setup: () => () => h('p', 'other') })
    const show = ref<'list' | 'other'>('list')
    mount(defineComponent({ setup: () => () => h(KeepAlive, null, [show.value === 'list' ? h(List) : h(Other)]) }), { attachTo: document.body })
    await nextTick()
    report(scroller.value!, 1000, 600)
    expect(win.cols.value).toBe(5)

    show.value = 'other'
    await nextTick()
    expect(scroller.value!.isConnected).toBe(false)
    report(scroller.value!, 0, 0)
    expect(win.cols.value).toBe(5)

    show.value = 'list'
    await nextTick()
    report(scroller.value!, 800, 600)
    expect(win.cols.value).toBe(4)
  })
})
