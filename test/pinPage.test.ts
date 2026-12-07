import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pinPage } from '../src/lib/android/pinPage'

// jsdom has no layout: where the page and the boxes are scrolled is set by hand.
function scrolled(el: Element, top: number) {
  Object.defineProperty(el, 'scrollTop', { value: top, writable: true, configurable: true })
  Object.defineProperty(el, 'scrollLeft', { value: 0, writable: true, configurable: true })
}

let stop: () => void
let vv: EventTarget & { width: number, offsetTop: number, offsetLeft: number }
let scrollTo: ReturnType<typeof vi.fn>

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><div class="ph-shell"><main><input id="field"></main><nav></nav></div></div>'
  // What shows of the page: as wide as it, at its top.
  vv = Object.assign(new EventTarget(), { width: 0, offsetTop: 0, offsetLeft: 0 })
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
  Object.defineProperty(window, 'scrollY', { value: 0, writable: true, configurable: true })
  scrollTo = vi.fn(() => {
    ;(window as { scrollY: number }).scrollY = 0
    vv.offsetTop = 0
  })
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo
  stop = pinPage(window)
})
afterEach(() => stop())

describe('the Android app\'s page as a whole', () => {
  it('goes straight back when moved: by the browser, by a swipe on what shows of it, or inside a box round the app', () => {
    ;(window as { scrollY: number }).scrollY = 48
    document.dispatchEvent(new Event('scroll'))
    expect(scrollTo).toHaveBeenCalledTimes(1)

    // What shows shorter than the page, panned down to its bottom.
    vv.offsetTop = 48
    vv.dispatchEvent(new Event('scroll'))
    expect(scrollTo).toHaveBeenCalledTimes(2)
    expect(vv.offsetTop).toBe(0)
    vv.dispatchEvent(new Event('resize'))
    expect(scrollTo).toHaveBeenCalledTimes(2)

    // The shell scrolled by focus or scrollIntoView: back. A panel inside it scrolls as it likes.
    const shell = document.querySelector('.ph-shell')!
    scrolled(shell, 48)
    shell.dispatchEvent(new Event('scroll'))
    expect(shell.scrollTop).toBe(0)
    const main = document.querySelector('main')!
    scrolled(main, 300)
    main.dispatchEvent(new Event('scroll'))
    expect(main.scrollTop).toBe(300)
  })

  it('is left where it is while zoomed in, and while typing until the field lets go', () => {
    vi.useFakeTimers()
    vv.width = 206 // zoomed in two times on a 412-wide page
    Object.defineProperty(document.documentElement, 'clientWidth', { value: 412, configurable: true })
    vv.offsetTop = 300
    vv.dispatchEvent(new Event('scroll'))
    expect(scrollTo).not.toHaveBeenCalled()

    vv.width = 412
    const field = document.querySelector<HTMLInputElement>('#field')!
    field.focus()
    const shell = document.querySelector('.ph-shell')!
    scrolled(shell, 120)
    shell.dispatchEvent(new Event('scroll'))
    vv.dispatchEvent(new Event('resize'))
    expect(shell.scrollTop).toBe(120)
    expect(scrollTo).not.toHaveBeenCalled()

    field.blur()
    vi.runAllTimers()
    expect(shell.scrollTop).toBe(0)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})
