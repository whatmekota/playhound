import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import UiContextMenu from '~/components/ui/UiContextMenu.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import { overlayDepth } from '~/lib/overlayStack'

/**
 * Escape with nothing open is the panic key. These pin down that a dialog,
 * popover or menu takes Escape only while it is open and in front, and that
 * with none open the key reaches the shell untouched.
 */

/** Stands in for the shell's handler: a plain listener further along than the layers' capture ones. */
const shell = vi.fn((_e: KeyboardEvent) => {})
const wrappers: { unmount: () => void }[] = []

function esc(): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  document.body.dispatchEvent(e)
  return e
}

function modal(props: Record<string, unknown> = {}) {
  const w = mount(UiModal, {
    props: { 'open': true, 'title': 'A dialog', ...props, 'onUpdate:open': (v: boolean) => w.setProps({ open: v }) },
    attachTo: document.body,
    global: { directives: { tip: {} } },
  })
  wrappers.push(w)
  return w
}
const closes = (w: ReturnType<typeof modal>) => (w.emitted('update:open') ?? []).filter(a => a[0] === false).length

beforeEach(() => {
  shell.mockClear()
  window.addEventListener('keydown', shell)
})
afterEach(() => {
  window.removeEventListener('keydown', shell)
  for (const w of wrappers.splice(0))
    w.unmount()
  document.body.innerHTML = ''
})

describe('escape and the open layers', () => {
  it('with nothing open, Escape reaches the shell untouched', async () => {
    // Mounted but closed: they must not be listening at all.
    modal({ open: false })
    wrappers.push(mount(UiPopover, { attachTo: document.body, slots: { trigger: '<button>t</button>', default: 'x' } }))
    wrappers.push(mount(UiContextMenu, { props: { modelValue: null }, attachTo: document.body, global: { directives: { tip: {} } } }))
    await nextTick()
    expect(overlayDepth()).toBe(0)
    const e = esc()
    expect(shell).toHaveBeenCalledTimes(1)
    expect(e.defaultPrevented).toBe(false)
  })

  it('one dialog open: one Escape closes it once and the shell does not hear it', async () => {
    const m = modal()
    await nextTick()
    expect(overlayDepth()).toBe(1)
    esc()
    expect(closes(m)).toBe(1)
    expect(shell).not.toHaveBeenCalled()
    await nextTick()
    await nextTick()
    expect(overlayDepth()).toBe(0)
    // Closed now: the next Escape is the shell's again.
    esc()
    expect(closes(m)).toBe(1)
    expect(shell).toHaveBeenCalledTimes(1)
  })

  it('two layers: only the one in front closes, one per press', async () => {
    const under = modal()
    await nextTick()
    const over = modal()
    await nextTick()
    expect(overlayDepth()).toBe(2)
    esc()
    expect(closes(over)).toBe(1)
    expect(closes(under)).toBe(0)
    expect(shell).not.toHaveBeenCalled()
    await nextTick()
    await nextTick()
    esc()
    expect(closes(under)).toBe(1)
    expect(shell).not.toHaveBeenCalled()
    await nextTick()
    await nextTick()
    esc()
    expect(shell).toHaveBeenCalledTimes(1)
  })

  it('a menu over a dialog closes first', async () => {
    const m = modal()
    await nextTick()
    const menu = mount(UiContextMenu, {
      props: { 'modelValue': null as { x: number, y: number, items: { label: string }[] } | null, 'onUpdate:modelValue': (v: unknown) => menu.setProps({ modelValue: v as null }) },
      attachTo: document.body,
      global: { directives: { tip: {} } },
    })
    wrappers.push(menu)
    await menu.setProps({ modelValue: { x: 10, y: 10, items: [{ label: 'One' }] } })
    await nextTick()
    expect(overlayDepth()).toBe(2)
    esc()
    expect(menu.emitted('update:modelValue')?.at(-1)).toEqual([null])
    expect(closes(m)).toBe(0)
    expect(shell).not.toHaveBeenCalled()
  })

  it('a dialog that passes Escape on closes and lets the shell hear it (panic)', async () => {
    const m = modal({ passEscape: true })
    await nextTick()
    esc()
    expect(closes(m)).toBe(1)
    expect(shell).toHaveBeenCalledTimes(1)
  })

  it('a persistent dialog in front keeps Escape from the one under it', async () => {
    const under = modal()
    await nextTick()
    const over = modal({ persistent: true })
    await nextTick()
    esc()
    expect(closes(over)).toBe(0)
    expect(closes(under)).toBe(0)
    expect(shell).not.toHaveBeenCalled()
  })

  it('a layer taken away while open leaves the stack', async () => {
    const m = modal()
    await nextTick()
    expect(overlayDepth()).toBe(1)
    m.unmount()
    wrappers.splice(wrappers.indexOf(m), 1)
    expect(overlayDepth()).toBe(0)
    esc()
    expect(shell).toHaveBeenCalledTimes(1)
  })
})

describe('escape inside a native select picker', () => {
  it('is left to the picker', async () => {
    const { escapeIsForPicker } = await import('../src/lib/overlayStack')
    const select = document.createElement('select')
    const option = document.createElement('option')
    select.append(option)
    document.body.append(select)
    const from = (target: EventTarget) => {
      const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      Object.defineProperty(e, 'target', { value: target })
      return e
    }
    expect(escapeIsForPicker(from(option))).toBe(true)
    // A closed select is an ordinary field: Escape closes the dialog around it.
    expect(escapeIsForPicker(from(select))).toBe(false)
    expect(escapeIsForPicker(from(document.body))).toBe(false)
    select.remove()
  })
})
