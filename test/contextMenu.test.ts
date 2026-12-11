import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import UiContextMenu from '../src/components/ui/UiContextMenu.vue'

const proto = HTMLElement.prototype
const keep = {
  h: Object.getOwnPropertyDescriptor(proto, 'offsetHeight'),
  w: Object.getOwnPropertyDescriptor(proto, 'offsetWidth'),
  rect: proto.getBoundingClientRect,
}

afterEach(() => {
  Object.defineProperty(proto, 'offsetHeight', keep.h!)
  Object.defineProperty(proto, 'offsetWidth', keep.w!)
  proto.getBoundingClientRect = keep.rect
  document.body.innerHTML = ''
})

describe('context menu', () => {
  it('stays inside the window by its real size, not the 96% it opens at', async () => {
    // A tall menu: 500 × 200 laid out, 480 × 192 on screen mid-animation.
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get() { return this.hasAttribute('data-ui-popover') ? 500 : 0 } })
    Object.defineProperty(proto, 'offsetWidth', { configurable: true, get() { return this.hasAttribute('data-ui-popover') ? 200 : 0 } })
    proto.getBoundingClientRect = function () {
      return { x: 0, y: 0, top: 0, left: 0, right: 192, bottom: 480, width: 192, height: 480, toJSON: () => ({}) } as DOMRect
    }
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 })
    const w = mount(UiContextMenu, { props: { modelValue: null }, attachTo: document.body })
    await w.setProps({ modelValue: { x: 350, y: 700, items: [{ label: 'One', run: () => {} }] } })
    await nextTick()
    await nextTick()
    const menu = document.body.querySelector<HTMLElement>('[data-ui-popover]')!
    expect(menu.style.top).toBe('292px') // 800 - 500 - 8
    expect(menu.style.left).toBe('192px') // 400 - 200 - 8
    w.unmount()
  })
})
