import type { VideoEntry } from '../src/stores/libraryStore'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import LibraryPickerModal from '../src/components/views/LibraryPickerModal.vue'
import { useLibraryStore } from '../src/stores/libraryStore'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
})

function video(i: number): VideoEntry {
  const name = `clip ${String(i).padStart(3, '0')}.mp4`
  return { name, basename: name.replace('.mp4', ''), path: name, kind: 'video', file: new File(['x'], name) } as unknown as VideoEntry
}

const buttons = () => [...document.body.querySelectorAll('button')]
const button = (text: RegExp) => buttons().find(b => text.test(b.textContent ?? ''))

describe('library picker', () => {
  it('picks every match, not only the first page drawn, and draws more on request', async () => {
    useLibraryStore().videos = Array.from({ length: 300 }, (_, i) => video(i)) as any
    const w = mount(LibraryPickerModal, { props: { target: 'the slideshow', open: false }, attachTo: document.body, global: { directives: { tip: {} } } })
    await w.setProps({ open: true })
    await nextTick()
    expect(document.body.textContent).toContain('Showing 120 of 300')
    button(/Show 120 more/)!.click()
    await nextTick()
    expect(document.body.textContent).toContain('Showing 240 of 300')
    button(/Pick all 300/)!.click()
    await nextTick()
    button(/Add 300/)!.click()
    await nextTick()
    const picked = w.emitted('pick')![0][0] as VideoEntry[]
    expect(picked).toHaveLength(300)
    expect(picked[299].name).toBe('clip 299.mp4')
    w.unmount()
  })

  it('warns when the wall gets more than it can play at once', async () => {
    useLibraryStore().videos = Array.from({ length: 30 }, (_, i) => video(i)) as any
    const w = mount(LibraryPickerModal, { props: { target: 'the wall', warnAbove: 24, open: false }, attachTo: document.body, global: { directives: { tip: {} } } })
    await w.setProps({ open: true })
    await nextTick()
    expect(document.body.textContent).not.toContain('may slow it down')
    button(/Pick all shown/)!.click()
    await nextTick()
    expect(document.body.textContent).toContain('may slow it down')
    w.unmount()
  })
})
