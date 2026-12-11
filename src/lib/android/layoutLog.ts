/**
 * Where the page sits in the Android app, one line per change, for the
 * report (Settings → Android app → Copy report): the window's size, the
 * visible part of the page, how far the page and the boxes round the app
 * have scrolled, and where the shell is. With the native side's inset log
 * (AppPlugin.insetsLog) it says what moved when a tester's page shifts on a
 * phone we don't have: the WebView (the window's size changes), or the page
 * inside it (the shell's top moves with the window the same).
 *
 * A touch checks too, and says so: a shifted page that snapped back on a
 * touch shows as the touch's line.
 */

export const LAYOUT_LINES = 60

let lines: string[] = []
let last = ''

const px = (n: number) => String(Math.round(n * 10) / 10)

/** The page's layout now, as one line (without the time). */
export function layoutLine(win: Window = window): string {
  const doc = win.document
  const vv = win.visualViewport
  const shell = doc.querySelector('.ph-shell')?.getBoundingClientRect()
  const scrolled = [doc.body, doc.getElementById('app'), doc.querySelector('.ph-shell')]
    .map(el => (el && (el.scrollTop || el.scrollLeft) ? `${el.id || el.className.toString().split(' ')[0] || el.tagName.toLowerCase()} ${el.scrollLeft},${el.scrollTop}` : ''))
    .filter(Boolean)
  return [
    `window ${win.innerWidth}x${win.innerHeight}`,
    vv ? `visible ${px(vv.width)}x${px(vv.height)} at ${px(vv.offsetLeft)},${px(vv.offsetTop)}${vv.scale !== 1 ? ` x${px(vv.scale)}` : ''}` : '',
    win.scrollX || win.scrollY ? `page scrolled ${px(win.scrollX)},${px(win.scrollY)}` : '',
    shell ? `shell top ${px(shell.top)} height ${px(shell.height)}` : '',
    scrolled.length ? `scrolled ${scrolled.join(', ')}` : '',
  ].filter(Boolean).join(' | ')
}

/** Log the layout if it changed since the last line; `why` is what prompted the look. */
export function noteLayout(why: string, win: Window = window, now = new Date()) {
  const line = layoutLine(win)
  if (line === last)
    return
  last = line
  const time = now.toTimeString().slice(0, 8) + now.toISOString().slice(19, 23)
  lines.push(`${time} ${why}: ${line}`)
  if (lines.length > LAYOUT_LINES)
    lines = lines.slice(-LAYOUT_LINES)
}

export function layoutLog(): string {
  return lines.join('\n')
}

/** Watch for changes from now on; returns a stop. */
export function startLayoutLog(win: Window = window): () => void {
  const vv = win.visualViewport
  const onResize = () => noteLayout('window resized', win)
  const onViewport = () => noteLayout('visible part changed', win)
  const onScroll = () => noteLayout('scrolled', win)
  // After the touch has had its effect, too.
  const onTouch = () => {
    noteLayout('touch', win)
    setTimeout(() => noteLayout('after a touch', win), 300)
  }
  noteLayout('start', win)
  win.addEventListener('resize', onResize)
  win.addEventListener('scroll', onScroll, { capture: true, passive: true })
  win.addEventListener('pointerdown', onTouch, { capture: true, passive: true })
  vv?.addEventListener('resize', onViewport)
  vv?.addEventListener('scroll', onViewport)
  return () => {
    win.removeEventListener('resize', onResize)
    win.removeEventListener('scroll', onScroll, { capture: true })
    win.removeEventListener('pointerdown', onTouch, { capture: true })
    vv?.removeEventListener('resize', onViewport)
    vv?.removeEventListener('scroll', onViewport)
  }
}

/** For tests. */
export function resetLayoutLog() {
  lines = []
  last = ''
}
