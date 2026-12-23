import type { Directive } from 'vue'

/**
 * v-tip — a real tooltip in place of `title`.
 *
 *   v-tip="'Shuffle'"
 *   v-tip="{ text: 'Next', kbd: 'N', placement: 'bottom' }"
 *
 * One shared element per document (the main window, and the pop-out player's
 * when the video is popped out), shown after a short delay and then instantly
 * while the pointer moves between tipped elements (the "warm" window), the
 * way native toolbars behave.
 *
 * A press hides it, and it stays away until the pointer leaves: the menu or
 * popover the press opened must not be covered. It also stays away while its
 * element says `aria-expanded="true"`. In fullscreen it lives inside the
 * fullscreen element, or it would not be painted at all.
 */

export interface TipOptions {
  text?: string
  kbd?: string
  placement?: 'top' | 'bottom' | 'left' | 'right'
}

type TipValue = string | TipOptions | undefined | null

const SHOW_DELAY = 450
const WARM_MS = 600

const tipEls = new WeakMap<Document, HTMLDivElement>()
/** The document whose tip is showing. */
let shownIn: Document | null = null
let showTimer: ReturnType<typeof setTimeout> | null = null
let warmUntil = 0
let current: HTMLElement | null = null
/** The element a delayed show is waiting for. */
let pending: HTMLElement | null = null

/** Pressed, so quiet until the pointer or the focus leaves it. */
let suppressed: HTMLElement | null = null

const store = new WeakMap<HTMLElement, TipOptions>()

const STYLE_ID = 'ph-tip-style'
const STYLE = `
.ph-tip{position:fixed;z-index:2000;pointer-events:none;display:flex;align-items:center;gap:8px;
  padding:5px 8px;border-radius:var(--radius-sm,6px);font:500 12px/1.35 Geist,Inter,system-ui,sans-serif;
  color:var(--text);background:var(--bg-700);box-shadow:var(--shadow-pop);
  opacity:0;transform:translateY(2px) scale(.98);
  transition:opacity var(--dur-exit,100ms) var(--ease-in,ease-in),transform var(--dur-exit,100ms) var(--ease-in,ease-in);
  width:max-content;max-width:min(300px,calc(100vw - 8px));text-wrap:pretty;overflow-wrap:break-word}
.ph-tip.on{opacity:1;transform:none;transition:opacity var(--dur-fast,120ms) var(--ease-out),transform var(--dur-fast,120ms) var(--ease-out)}
.ph-tip span{min-width:0}
.ph-tip kbd{flex-shrink:0;white-space:nowrap;font:500 10.5px 'Geist Mono',ui-monospace,monospace;color:var(--text-muted);
  padding:1px 5px;border-radius:var(--radius-xs,4px);background:color-mix(in srgb,var(--text) 8%,transparent)}`

/**
 * Where the tip must live to be painted: the fullscreen element when there is
 * one (only it and its children are drawn), the body otherwise. A fullscreen
 * `<video>` or frame cannot hold it, so those fall back to the body.
 */
export function tipHost(doc: Document): HTMLElement {
  const fs = doc.fullscreenElement
  if (fs instanceof (doc.defaultView?.HTMLElement ?? HTMLElement) && !/^(?:VIDEO|IFRAME|IMG|CANVAS)$/.test(fs.tagName))
    return fs
  return doc.body
}

function ensureEl(doc: Document) {
  let tipEl = tipEls.get(doc)
  if (!tipEl) {
    tipEl = doc.createElement('div')
    tipEl.setAttribute('role', 'tooltip')
    tipEl.className = 'ph-tip'
    tipEls.set(doc, tipEl)
  }
  const host = tipHost(doc)
  if (tipEl.parentNode !== host)
    host.appendChild(tipEl)
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style')
    style.id = STYLE_ID
    style.textContent = STYLE
    doc.head.appendChild(style)
  }
  return tipEl
}

/** A tip keeps away from an element whose menu or popover is open. */
export function tipBlocked(el: HTMLElement): boolean {
  return el.getAttribute('aria-expanded') === 'true'
}

function normalise(v: TipValue): TipOptions {
  if (!v)
    return {}
  return typeof v === 'string' ? { text: v } : v
}

function place(target: HTMLElement, opts: TipOptions) {
  const doc = target.ownerDocument
  const view = doc.defaultView ?? window
  if (shownIn && shownIn !== doc)
    tipEls.get(shownIn)?.classList.remove('on')
  shownIn = doc
  const el = ensureEl(doc)
  el.innerHTML = ''
  const span = doc.createElement('span')
  span.textContent = opts.text ?? ''
  el.appendChild(span)
  if (opts.kbd) {
    const k = doc.createElement('kbd')
    k.textContent = opts.kbd
    el.appendChild(k)
  }
  const r = target.getBoundingClientRect()
  const w = el.offsetWidth
  const h = el.offsetHeight
  const gap = 8
  let placement = opts.placement ?? 'top'
  if (placement === 'top' && r.top - h - gap < 4)
    placement = 'bottom'
  if (placement === 'left' && r.left - w - gap < 4)
    placement = 'right'
  if (placement === 'right' && r.right + w + gap > view.innerWidth - 4)
    placement = 'left'
  let x: number
  let y: number
  if (placement === 'top' || placement === 'bottom') {
    x = r.left + r.width / 2 - w / 2
    y = placement === 'top' ? r.top - h - gap : r.bottom + gap
  }
  else {
    x = placement === 'left' ? r.left - w - gap : r.right + gap
    y = r.top + r.height / 2 - h / 2
  }
  x = Math.max(4, Math.min(view.innerWidth - w - 4, x))
  y = Math.max(4, Math.min(view.innerHeight - h - 4, y))
  el.style.left = `${x}px`
  el.style.top = `${y}px`
}

function show(target: HTMLElement) {
  const opts = store.get(target)
  // The element may have gone between scheduling and showing (a dialog
  // closed under the pointer); a detached rect would pin the tip at 0,0.
  if (!opts?.text || !target.isConnected || tipBlocked(target))
    return
  current = target
  place(target, opts)
  ensureEl(target.ownerDocument).classList.add('on')
}

function hide() {
  if (showTimer)
    clearTimeout(showTimer)
  showTimer = null
  pending = null
  if (current)
    warmUntil = Date.now() + WARM_MS
  current = null
  if (shownIn)
    tipEls.get(shownIn)?.classList.remove('on')
}

/**
 * In the Android app a finger has no hover: a tap would focus the button and
 * leave its tip up until something else took the focus. Tips there come
 * from a mouse or a keyboard only.
 */
let lastTouchAt = 0
function touchOnly(e: Event): boolean {
  const doc = (e.currentTarget as HTMLElement).ownerDocument
  if (!doc.documentElement.classList.contains('ph-android'))
    return false
  if (e instanceof PointerEvent)
    return e.pointerType === 'touch'
  // A focus that follows a touch.
  return Date.now() - lastTouchAt < 800
}
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch')
      lastTouchAt = Date.now()
  }, { capture: true, passive: true })
}

function onEnter(e: Event) {
  if (touchOnly(e))
    return
  const el = e.currentTarget as HTMLElement
  if (e.type === 'focus') {
    // A click focuses a button too: only a focus from the keyboard shows the tip.
    if (suppressed === el || !focusVisible(el))
      return
  }
  else if (suppressed === el) {
    // The pointer coming back in is a fresh visit.
    suppressed = null
  }
  if (showTimer)
    clearTimeout(showTimer)
  pending = el
  const delay = Date.now() < warmUntil ? 0 : SHOW_DELAY
  showTimer = setTimeout(() => show(el), delay)
}

function focusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(':focus-visible')
  }
  catch {
    return true
  }
}

/** A press (pointer or key): the tip goes, and stays away until the pointer or the focus leaves. */
function onPress(e: Event) {
  if (e instanceof KeyboardEvent && e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Escape')
    return
  suppressed = e.currentTarget as HTMLElement
  hide()
}

function onLeave(e: Event) {
  if (suppressed === e.currentTarget)
    suppressed = null
  hide()
}

function bind(el: HTMLElement, value: TipValue) {
  store.set(el, normalise(value))
  if (current === el) {
    const o = store.get(el)!
    if (o.text && !tipBlocked(el))
      place(el, o)
    else
      hide()
  }
}

export const vTip: Directive<HTMLElement, TipValue> = {
  mounted(el, { value }) {
    bind(el, value)
    el.addEventListener('pointerenter', onEnter)
    el.addEventListener('pointerleave', onLeave)
    el.addEventListener('pointerdown', onPress)
    el.addEventListener('click', onPress)
    el.addEventListener('keydown', onPress)
    el.addEventListener('focus', onEnter)
    el.addEventListener('blur', onLeave)
  },
  updated(el, { value }) {
    bind(el, value)
  },
  beforeUnmount(el) {
    // Also cancel a show still waiting on its delay for this element.
    if (current === el || pending === el)
      hide()
    if (suppressed === el)
      suppressed = null
    el.removeEventListener('pointerenter', onEnter)
    el.removeEventListener('pointerleave', onLeave)
    el.removeEventListener('pointerdown', onPress)
    el.removeEventListener('click', onPress)
    el.removeEventListener('keydown', onPress)
    el.removeEventListener('focus', onEnter)
    el.removeEventListener('blur', onLeave)
  },
}
