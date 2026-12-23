import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipBlocked, tipHost, vTip } from '~/directives/tip'

function tipped(text = 'Sound') {
  const el = document.createElement('button')
  document.body.appendChild(el)
  ;(vTip as any).mounted(el, { value: text })
  return el
}
const tipEl = () => document.querySelector('.ph-tip') as HTMLElement | null
const shown = () => !!tipEl()?.classList.contains('on')
function over(el: HTMLElement) {
  el.dispatchEvent(new Event('pointerenter'))
  vi.advanceTimersByTime(1000)
}

describe('v-tip', () => {
  let el: HTMLElement
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    ;(vTip as any).beforeUnmount(el)
    el.remove()
    vi.useRealTimers()
  })

  it('shows after the pointer rests on the element', () => {
    el = tipped()
    over(el)
    expect(shown()).toBe(true)
    expect(tipEl()!.textContent).toBe('Sound')
  })

  it('keeps away while the element has its menu open', () => {
    el = tipped()
    el.setAttribute('aria-expanded', 'true')
    expect(tipBlocked(el)).toBe(true)
    over(el)
    expect(shown()).toBe(false)
    el.setAttribute('aria-expanded', 'false')
    el.dispatchEvent(new Event('pointerleave'))
    over(el)
    expect(shown()).toBe(true)
  })

  it('a press hides it, and the focus the press gives does not bring it back', () => {
    el = tipped()
    over(el)
    el.dispatchEvent(new Event('pointerdown'))
    expect(shown()).toBe(false)
    el.dispatchEvent(new Event('focus'))
    el.dispatchEvent(new Event('click'))
    vi.advanceTimersByTime(1000)
    expect(shown()).toBe(false)
    // Out and back in is a new visit.
    el.dispatchEvent(new Event('pointerleave'))
    over(el)
    expect(shown()).toBe(true)
  })

  it('lives in the fullscreen element while there is one', () => {
    el = tipped()
    const stage = document.createElement('div')
    document.body.appendChild(stage)
    let fsEl: Element | null = stage
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl })
    expect(tipHost(document)).toBe(stage)
    over(el)
    expect(tipEl()!.parentNode).toBe(stage)
    // A fullscreen <video> cannot hold it.
    fsEl = document.createElement('video')
    expect(tipHost(document)).toBe(document.body)
    fsEl = null
    el.dispatchEvent(new Event('pointerleave'))
    over(el)
    expect(tipEl()!.parentNode).toBe(document.body)
    delete (document as any).fullscreenElement
    stage.remove()
  })
})
