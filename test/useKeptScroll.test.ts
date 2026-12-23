import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { useKeptScroll } from '../src/composables/useKeptScroll'

function harness() {
  let kept!: ReturnType<typeof useKeptScroll>
  const Scroller = defineComponent({
    name: 'Scroller',
    setup() {
      const el = ref<HTMLElement | null>(null)
      kept = useKeptScroll(el)
      return () => h('div', { ref: el, class: 'scroller' })
    },
  })
  const Other = defineComponent({ name: 'Other', render: () => h('p') })
  const show = ref(true)
  const wrapper = mount(defineComponent({
    setup: () => () => h(KeepAlive, null, () => show.value ? h(Scroller) : h(Other)),
  }), { attachTo: document.body })
  return { wrapper, show, kept: () => kept }
}

describe('useKeptScroll', () => {
  it('puts the position back when the view returns', async () => {
    const { wrapper, show } = harness()
    await nextTick()
    const el = wrapper.find('.scroller').element as HTMLElement
    el.scrollTop = 420
    el.dispatchEvent(new Event('scroll'))
    show.value = false
    await nextTick()
    // Detached, the browser drops the offset.
    el.scrollTop = 0
    show.value = true
    await nextTick()
    expect(el.scrollTop).toBe(420)
    wrapper.unmount()
  })

  it('starts from the top again after reset', async () => {
    const { wrapper, show, kept } = harness()
    await nextTick()
    const el = wrapper.find('.scroller').element as HTMLElement
    el.scrollTop = 300
    el.dispatchEvent(new Event('scroll'))
    kept().reset()
    show.value = false
    await nextTick()
    el.scrollTop = 0
    show.value = true
    await nextTick()
    expect(el.scrollTop).toBe(0)
    wrapper.unmount()
  })
})
