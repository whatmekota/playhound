import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { useSectionOpen } from '../src/composables/useSectionOpen'
import { KEYS } from '../src/lib/persist'

const saved = () => JSON.parse(localStorage.getItem(KEYS.sectionsOpen.key) ?? '{}')

describe('remembered panel sections', () => {
  beforeEach(() => {
    useSectionOpen('t', 'reset').value = true
  })

  it('follows the default until toggled, then keeps the choice in the one object', async () => {
    const a = useSectionOpen('test', 'a', false)
    const b = useSectionOpen('test', 'b', true)
    expect(a.value).toBe(false)
    expect(b.value).toBe(true)
    expect(saved()['test.a']).toBeUndefined()
    a.value = true
    await nextTick()
    expect(a.value).toBe(true)
    expect(saved()['test.a']).toBe(true)
    // Another holder of the same section sees it; the other section is untouched.
    expect(useSectionOpen('test', 'a', false).value).toBe(true)
    expect(saved()['test.b']).toBeUndefined()
  })

  it('a default that depends on something is asked each time', () => {
    let connected = false
    const heart = useSectionOpen('test', 'heart', () => connected)
    expect(heart.value).toBe(false)
    connected = true
    expect(useSectionOpen('test', 'heart', () => connected).value).toBe(true)
  })

  it('a section that had its own key is still read from it, and the old key is left alone', async () => {
    const OLD = KEYS.sectionsOpen.key.replace('sections', 'test.oldOpen')
    localStorage.setItem(OLD, 'true')
    const s = useSectionOpen('test', 'old', false, OLD)
    expect(s.value).toBe(true)
    s.value = false
    await nextTick()
    expect(s.value).toBe(false)
    expect(localStorage.getItem(OLD)).toBe('true')
    expect(saved()['test.old']).toBe(false)
  })
})
