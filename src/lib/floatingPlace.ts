import type { Ref } from 'vue'
import type { Area, Corner } from './emuPlacement'
import { useLocalStorage } from '@vueuse/core'
import { effectScope, shallowRef } from 'vue'
import { cornerPosition, PHONE_EMU_MARGIN } from './emuPlacement'
import { KEYS } from './persist'

/**
 * Where a floating window sits and how big it is (FloatingPanel.vue: Kerfus,
 * plugins' own windows). The emulator keeps its own (OsrEmulator.vue); this
 * is the same behaviour, written once for any window.
 *
 * Sizes are of what the window shows, under its title bar, so hiding the bar
 * (the streamer-cam look) takes the bar away without squashing the picture,
 * and a window that keeps an aspect keeps it for its content.
 *
 * On a desktop it goes anywhere on the screen and is kept on it when the
 * window shrinks. On a phone it sits in a corner of the stage, as the
 * emulator does floating there: dragged anywhere, it snaps to the nearest
 * corner when let go (emuPlacement's `nearestCorner`).
 */

export interface FloatingPlace {
  /** Desktop: the window's top-left, CSS px; below 0 until it is first placed. */
  x: number
  y: number
  /** Desktop: the size of what it shows, CSS px. */
  w: number
  h: number
  /** No title bar until the pointer is over it (a tap shows it on a phone). */
  bare: boolean
  /** On a phone: the stage corner it sits in. */
  corner: Corner
  /** On a phone: the width of what it shows. */
  pw: number
  /**
   * How see-through the window is while nothing is being done with it:
   * FLOATING_OPACITY_MIN to 1. Left out, it is solid.
   */
  opacity?: number
}

export interface FloatingSpec {
  /** What it shows when first opened, CSS px. */
  size: { w: number, h: number }
  /** Width ÷ height kept while resizing (16 / 9…); free without. */
  aspect?: number
  /** Smallest content on a desktop. */
  min?: { w: number, h: number }
}

/** Gap kept between a window and the edge of the screen. */
export const FLOATING_EDGE = 8
/** Gap from the stage's edges where a window first opens. */
export const FLOATING_INSET = 12
/** Gap from the stage's top where a window first opens in a top corner: the player's title strip is there. */
export const FLOATING_TOP_CLEAR = 52
/** Title bar heights: a desktop's, and a phone's (a finger holds it). */
export const FLOATING_BAR = 36
export const FLOATING_BAR_PHONE = 44
export const FLOATING_MIN = { w: 160, h: 90 }
export const FLOATING_PHONE_MIN_W = 120
export const FLOATING_PHONE_MAX_W = 420

/** The most see-through a window gets: any fainter and it could not be found again. */
export const FLOATING_OPACITY_MIN = 0.4

/** A stored opacity as one to draw with: kept within the limits, solid when absent or nonsense. */
export function floatingOpacity(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v))
    return 1
  return Math.max(FLOATING_OPACITY_MIN, Math.min(1, v))
}

/** A spec's size, made sane: positive, at least the minimum, and the aspect kept if it has one. */
export function specSize(spec: FloatingSpec): { w: number, h: number } {
  const min = spec.min ?? FLOATING_MIN
  const w = Math.max(min.w, finite(spec.size.w, 280))
  const h = spec.aspect ? w / spec.aspect : Math.max(min.h, finite(spec.size.h, 200))
  return { w: Math.round(w), h: Math.round(h) }
}

/** Height over width of the content, for a phone's window (which keeps it while pinched). */
export function contentRatio(spec: FloatingSpec): number {
  const s = specSize(spec)
  return spec.aspect ? 1 / spec.aspect : s.h / s.w
}

function finite(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback
}

/**
 * The desktop box kept on a `vw`×`vh` screen: content no smaller than the
 * minimum and no bigger than the screen allows, the aspect kept, the window
 * moved back inside. `bar` is the title bar's height (0 when hidden).
 */
export function clampDesktop(p: Pick<FloatingPlace, 'x' | 'y' | 'w' | 'h'>, spec: FloatingSpec, vw: number, vh: number, bar: number): { x: number, y: number, w: number, h: number } {
  const min = spec.min ?? FLOATING_MIN
  const maxW = Math.max(min.w, vw - FLOATING_EDGE * 2)
  const maxH = Math.max(min.h, vh - FLOATING_EDGE * 2 - bar)
  let w = Math.max(min.w, Math.min(finite(p.w, min.w), maxW))
  let h: number
  if (spec.aspect) {
    h = w / spec.aspect
    if (h > maxH) {
      h = maxH
      w = h * spec.aspect
    }
  }
  else {
    h = Math.max(min.h, Math.min(finite(p.h, min.h), maxH))
  }
  w = Math.round(w)
  h = Math.round(h)
  const x = Math.round(Math.max(FLOATING_EDGE, Math.min(p.x, vw - w - FLOATING_EDGE)))
  const y = Math.round(Math.max(FLOATING_EDGE, Math.min(p.y, vh - h - bar - FLOATING_EDGE)))
  return { x, y, w, h }
}

/**
 * The content size after dragging the resize corner by dx, dy from `start`.
 * With an aspect, the bigger pull wins and the other side follows.
 */
export function resizeBy(start: { w: number, h: number }, dx: number, dy: number, spec: FloatingSpec): { w: number, h: number } {
  const min = spec.min ?? FLOATING_MIN
  if (!spec.aspect)
    return { w: Math.max(min.w, start.w + dx), h: Math.max(min.h, start.h + dy) }
  const byX = start.w + dx
  const byY = (start.h + dy) * spec.aspect
  const w = Math.max(min.w, Math.abs(byX - start.w) >= Math.abs(byY - start.w) ? byX : byY)
  return { w, h: w / spec.aspect }
}

/**
 * Where a desktop window first opens: in `corner` of the stage, clear of its
 * edges. In a top corner it opens below the strip along the top of the
 * player (the title, the axis badges, the row of buttons) rather than over
 * it, when the stage is tall enough for that.
 */
export function firstPlace(corner: Corner, w: number, h: number, stage: Area): { x: number, y: number } {
  const at = cornerPosition(corner, w, h, stage, FLOATING_INSET)
  if (corner[0] === 't' && FLOATING_TOP_CLEAR + h + FLOATING_INSET <= stage.height)
    at.y = stage.top + FLOATING_TOP_CLEAR
  return at
}

interface Box { x: number, y: number, w: number, h: number }

const meets = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * A first place moved clear of windows already open there: below the one it
 * would cover if there is room, else beside it, else where it was. Two
 * windows opened for the first time don't land on top of each other.
 */
export function clearOf(box: Box, others: Box[], vh: number): { x: number, y: number } {
  let at = { x: box.x, y: box.y }
  for (let i = 0; i < others.length; i++) {
    const hit = others.find(o => meets({ ...box, ...at }, o))
    if (!hit)
      break
    const below = hit.y + hit.h + FLOATING_INSET
    if (below + box.h <= vh - FLOATING_EDGE)
      at = { x: at.x, y: below }
    else
      at = { x: Math.max(FLOATING_EDGE, hit.x - box.w - FLOATING_INSET), y: at.y }
  }
  return at
}

/**
 * A phone window's size for a content width of `pw`: kept between the
 * phone limits and what fits the stage, the content's own shape kept. `bar`
 * is the title bar's height (0 when hidden). Returns the window's size.
 */
export function phoneSize(pw: number, area: Area, ratio: number, bar: number): { w: number, h: number } {
  const m = PHONE_EMU_MARGIN
  const maxW = Math.min(FLOATING_PHONE_MAX_W, area.width - m * 2, (area.height - m * 2 - bar) / ratio)
  const w = Math.round(Math.max(FLOATING_PHONE_MIN_W, Math.min(finite(pw, FLOATING_PHONE_MIN_W), maxW)))
  return { w, h: Math.round(w * ratio) + bar }
}

type Places = Record<string, Partial<FloatingPlace>>

/**
 * What was stored, as places: anything that is not a window's record is
 * dropped, and an opacity is kept within its limits (a solid one is not
 * written down at all). Places saved before windows had an opacity load as
 * they are. The position and size are left to clampDesktop and phoneSize,
 * which need the screen to judge them.
 */
export function normalisePlaces(raw: unknown): Places {
  const out: Places = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return out
  for (const [id, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object' || Array.isArray(v))
      continue
    const { opacity, ...rest } = v as Partial<FloatingPlace>
    const o = floatingOpacity(opacity)
    out[id] = o < 1 ? { ...rest, opacity: o } : rest
  }
  return out
}

let places: Ref<Places> | null = null

/** Every floating window's place, by its id (FloatingId), remembered. */
export function floatingPlaces(): Ref<Places> {
  places ??= effectScope(true).run(() =>
    useLocalStorage<Places>(KEYS.floatingWindows.key, {}, {
      serializer: {
        read: (text) => {
          try {
            return normalisePlaces(JSON.parse(text))
          }
          catch {
            return {}
          }
        },
        write: JSON.stringify,
      },
    }))!
  return places
}

/** Set how see-through a window is (0.4 to 1; 1 is solid), wherever it is and whether or not it is open. */
export function setFloatingOpacity(id: string, value: number) {
  const all = floatingPlaces()
  const { opacity: _was, ...rest } = all.value[id] ?? {}
  const o = floatingOpacity(value)
  all.value = { ...all.value, [id]: o < 1 ? { ...rest, opacity: o } : rest }
}

/**
 * The window whose opacity is being set right now (its id): it shows its
 * opacity even with its own button focused, so the slider can be seen working.
 */
export const opacityPeek = shallowRef<string | null>(null)

/** The window touched last, drawn over the others. */
export const frontWindow = shallowRef<string | null>(null)
