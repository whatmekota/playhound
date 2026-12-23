import type { SelectOption, SettingField } from '~/plugins/types'
import type { PluginInfo } from '~/stores/pluginStore'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import PluginSettingsForm from '~/components/plugins/PluginSettingsForm.vue'
import { readManifest } from '~/plugins/manifest'
import { headingKeys, typedNumber } from '~/plugins/settingsForm'
import { usePluginStore } from '~/stores/pluginStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

describe('what a number field keeps from what was typed', () => {
  it('holds the number inside min and max', () => {
    expect(typedNumber('500', { min: 0, max: 100 })).toBe(100)
    expect(typedNumber('-3', { min: 0, max: 100 })).toBe(0)
    expect(typedNumber('42.5', { min: 0, max: 100 })).toBe(42.5)
    expect(typedNumber(-80, { min: -50 })).toBe(-50)
    expect(typedNumber('7', {})).toBe(7)
  })
  it('keeps nothing that is not a number', () => {
    expect(typedNumber('', { min: 1, max: 9 })).toBeNull()
    expect(typedNumber('  ', {})).toBeNull()
    expect(typedNumber('abc', {})).toBeNull()
    expect(typedNumber(Number.NaN, {})).toBeNull()
    expect(typedNumber(Infinity, { max: 9 })).toBeNull()
  })
  it('does not clamp when the plugin gave min above max', () => {
    expect(typedNumber('5', { min: 10, max: 1 })).toBe(5)
  })
})

describe('section keys', () => {
  it('differ for two headings with the same label, and do not move when one is hidden', () => {
    const a: SettingField = { type: 'heading', label: 'Voice' }
    const b: SettingField = { type: 'heading', label: 'Voice' }
    const c: SettingField = { type: 'heading', label: 'Other' }
    const all = headingKeys([a, { type: 'text', key: 'x', label: 'X' }, b, c])
    expect(all.get(a)).not.toBe(all.get(b))
    expect(all.get(c)).toBe('2:Other')
  })
})

describe('the form', () => {
  const mounted: { unmount: () => void }[] = []
  let setValue: ReturnType<typeof vi.fn>

  function form(fields: SettingField[], values: Record<string, unknown> = {}) {
    const plugin = reactive({
      manifest: readManifest({ id: 'demo', name: 'Demo', version: '1.0.0', api: 9 }),
      installedAt: 0,
      size: 0,
      source: null,
      enabled: true,
      status: 'on',
      error: null,
      fields,
      panel: null,
      page: null,
      overlay: null,
      commands: [],
      values,
      dev: null,
    }) as PluginInfo
    const w = mount(PluginSettingsForm, { props: { plugin }, attachTo: document.body, global: { directives: { tip: {} } } })
    mounted.push(w)
    return { w, plugin }
  }

  beforeEach(() => {
    document.body.innerHTML = ''
    setActivePinia(createPinia())
    setValue = vi.fn(async () => {})
    usePluginStore().setValue = setValue as never
  })
  afterEach(() => mounted.splice(0).forEach(w => w.unmount()))

  const numberInput = (w: ReturnType<typeof form>['w']) => w.find<HTMLInputElement>('input[type="number"]')

  it('shows a stored number outside the range as it is, and stores nothing by itself', async () => {
    const { w } = form([{ type: 'number', key: 'n', label: 'N', min: 0, max: 10 }], { n: 250 })
    await nextTick()
    expect(numberInput(w).element.value).toBe('250')
    expect(setValue).not.toHaveBeenCalled()
  })

  it('clamps what is typed, and shows what it kept', async () => {
    const { w } = form([{ type: 'number', key: 'n', label: 'N', min: 0, max: 10, default: 5 }])
    const input = numberInput(w)
    input.element.value = '99'
    await input.trigger('change')
    expect(setValue).toHaveBeenCalledWith('demo', 'n', 10)
    expect(input.element.value).toBe('10')
  })

  it('ignores an emptied field and puts the value back', async () => {
    const { w } = form([{ type: 'number', key: 'n', label: 'N', min: 0, max: 10 }], { n: 4 })
    const input = numberInput(w)
    input.element.value = ''
    await input.trigger('change')
    expect(setValue).not.toHaveBeenCalled()
    expect(input.element.value).toBe('4')
  })

  it('clamps a field that goes below zero too', async () => {
    const { w } = form([{ type: 'number', key: 'n', label: 'N', min: -5, max: 5 }], { n: 1 })
    const input = numberInput(w)
    input.element.value = '40'
    await input.trigger('change')
    expect(setValue).toHaveBeenCalledWith('demo', 'n', 5)
  })

  it('resets a slider to its default on a double click', async () => {
    const { w } = form([{ type: 'slider', key: 's', label: 'S', min: 0, max: 100, default: 30 }], { s: 80 })
    await w.find('input[type="range"]').trigger('dblclick')
    expect(setValue).toHaveBeenCalledWith('demo', 's', 30)
  })

  it('opens two sections with the same label one at a time', async () => {
    const { w } = form([
      { type: 'heading', label: 'Voice' },
      { type: 'text', key: 'a', label: 'First box' },
      { type: 'heading', label: 'Voice' },
      { type: 'text', key: 'b', label: 'Second box' },
    ])
    expect(w.text()).toContain('First box')
    expect(w.text()).not.toContain('Second box')
    await w.findAll('button[aria-expanded]')[1].trigger('click')
    expect(w.text()).toContain('First box')
    expect(w.text()).toContain('Second box')
  })

  it('runs a button that asks first only on the second click', async () => {
    const run = vi.fn()
    const { w } = form([{ type: 'button', key: 'wipe', label: 'Remove all', tone: 'danger', confirm: 'Remove them all?', run }])
    const button = w.find('button')
    expect(button.text()).toContain('Remove all')
    expect(button.text()).toContain('Remove them all?')
    await button.trigger('click')
    expect(run).not.toHaveBeenCalled()
    await button.trigger('click')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('runs a plain button at once', async () => {
    const run = vi.fn()
    const { w } = form([{ type: 'button', key: 'go', label: 'Test', run }])
    await w.find('button').trigger('click')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('keeps the colour picked from a colour field', async () => {
    const { w } = form([{ type: 'color', key: 'c', label: 'Colour', swatches: ['#ff0000', '#00ff00'], default: '#ff0000' }])
    const swatches = w.findAll('[role="radio"]')
    expect(swatches).toHaveLength(2)
    expect(swatches[0].attributes('aria-checked')).toBe('true')
    await swatches[1].trigger('click')
    expect(setValue).toHaveBeenCalledWith('demo', 'c', '#00ff00')
  })

  it('fetches the list of a select the plugin adds later, and not again one it has', async () => {
    const first = vi.fn(async (): Promise<SelectOption[]> => [{ value: 'a', label: 'Alpha' }])
    const second = vi.fn(async (): Promise<SelectOption[]> => [{ value: 'b', label: 'Beta' }])
    const { plugin } = form([{ type: 'select', key: 'one', label: 'One', options: first }])
    await nextTick()
    expect(first).toHaveBeenCalledTimes(1)
    plugin.fields = [
      { type: 'select', key: 'one', label: 'One', options: first },
      { type: 'select', key: 'two', label: 'Two', options: second },
    ]
    await nextTick()
    await nextTick()
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
  })
})
