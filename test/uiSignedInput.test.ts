import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import UiSignedInput from '../src/components/ui/UiSignedInput.vue'

/** Mounted with a v-model, so what it emits comes back in as the parent would pass it. */
function setup(start: number, props: Record<string, unknown> = {}) {
  const value = ref(start)
  const w = mount(UiSignedInput, {
    props: { 'modelValue': value.value, 'onUpdate:modelValue': (v: number) => {
      value.value = v
      void w.setProps({ modelValue: v })
    }, ...props },
    global: { directives: { tip: {} } },
  })
  return { w, value, input: w.find('input'), sign: w.find('button') }
}

describe('signed number field', () => {
  it('shows the size, with the sign on its button', () => {
    const { input, sign } = setup(-20)
    expect((input.element as HTMLInputElement).value).toBe('20')
    expect(sign.text()).toBe('−')
  })

  it('flips the sign with a tap, the way a pad with no minus key needs', async () => {
    const { value, sign } = setup(10)
    await sign.trigger('click')
    expect(value.value).toBe(-10)
    await sign.trigger('click')
    expect(value.value).toBe(10)
  })

  it('can be made negative before there is a number, and typing keeps the sign', async () => {
    const { value, input, sign } = setup(0)
    await sign.trigger('click')
    expect(value.value).toBe(0)
    await input.setValue('15')
    expect(value.value).toBe(-15)
  })

  it('takes a typed minus where the keyboard has one', async () => {
    const { value, input, sign } = setup(5)
    await input.setValue('-30')
    await nextTick()
    expect(value.value).toBe(-30)
    expect(sign.text()).toBe('−')
    expect((input.element as HTMLInputElement).value).toBe('30')
  })

  it('lazy: typing counts on change, not on every key', async () => {
    const { value, input } = setup(5, { lazy: true })
    const el = input.element as HTMLInputElement
    el.value = '40'
    await input.trigger('input')
    expect(value.value).toBe(5)
    await input.trigger('change')
    expect(value.value).toBe(40)
  })
})
