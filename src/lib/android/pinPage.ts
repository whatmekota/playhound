import { typesText } from '~/composables/useCompactLayout'

/**
 * In the Android app the page as a whole never scrolls: html, body, #app and
 * the shell are all the window's height, and only panels inside it scroll.
 * A browser still moves the whole page when told to show something past an
 * edge (focus, scrollIntoView), overflow: hidden or not, and a WebView pans
 * what shows of the page while that is shorter than the page, as it can be
 * for a moment while the system bars come and go. A tester with the bars
 * hidden had the whole app jumping up and down by the navigation bar's
 * height as he swiped on the bottom bar. Whenever the page, or a box round
 * the whole app (body, #app, the shell), has moved, this puts it straight
 * back.
 *
 * Left alone: a page zoomed in with two fingers (moving round it is the
 * point), and typing, where the keyboard may need the page moved to show
 * the field; it goes back when the field lets go.
 */
export function pinPage(win: Window = window): () => void {
  const doc = win.document
  const vv = win.visualViewport

  /** body, #app, the shell or html: a box with the whole app in it. */
  const holdsApp = (el: Element) => el.contains(doc.querySelector('.ph-shell'))

  const back = (moved?: EventTarget | null) => {
    if (typesText(doc.activeElement))
      return
    const el = moved as Element | null | undefined
    if (el?.nodeType === 1 && el !== doc.documentElement) {
      if ((el.scrollTop || el.scrollLeft) && holdsApp(el))
        el.scrollTop = el.scrollLeft = 0
      return
    }
    // The page itself. Zoomed in, the visible part is narrower than it.
    if (vv && vv.width < doc.documentElement.clientWidth - 1)
      return
    if (win.scrollX || win.scrollY || vv?.offsetTop || vv?.offsetLeft)
      win.scrollTo(0, 0)
  }
  const onScroll = (e: Event) => back(e.target)
  const onViewport = () => back()
  // Focus has not moved on yet while focusout runs.
  const afterFocus = () => setTimeout(() => {
    back()
    for (const el of [doc.body, doc.getElementById('app'), doc.querySelector('.ph-shell')]) {
      if (el)
        back(el)
    }
  }, 0)

  // Scroll events don't bubble: caught on the way down, a box's as well as the page's.
  win.addEventListener('scroll', onScroll, { capture: true, passive: true })
  win.addEventListener('focusout', afterFocus)
  vv?.addEventListener('scroll', onViewport)
  vv?.addEventListener('resize', onViewport)
  return () => {
    win.removeEventListener('scroll', onScroll, { capture: true })
    win.removeEventListener('focusout', afterFocus)
    vv?.removeEventListener('scroll', onViewport)
    vv?.removeEventListener('resize', onViewport)
  }
}
