import type { ComputedRef } from 'vue'
import { useActiveElement, useMediaQuery, useWindowSize } from '@vueuse/core'
import { computed, effectScope, shallowRef, watch, watchEffect } from 'vue'
import { devPhoneLayout } from '~/lib/android/detect'
import { desktop } from '~/lib/browserApi'
import { isAndroidApp } from '~/lib/platform'

/**
 * The phone layout: the Android app on a narrow screen, or a short one (a
 * phone held sideways). The nav moves to a bar along the bottom, the tool
 * panels open full screen, and small buttons get a bigger touch area
 * (styles/android.css, keyed off `ph-compact` on <html>).
 *
 * Held sideways (or any phone-layout screen wider than it is tall), the bar
 * becomes a rail down the left side instead, so the player keeps the full
 * height (`ph-rail` on <html>). It follows rotation live.
 *
 * A phone is told by its screen, not the window: the shorter side under
 * 600 px (Android's own line between phones and tablets). The window alone
 * would flip the layout when fullscreen takes the status bar's room back on
 * a ~576 px-tall phone held sideways. A narrow or short window on a bigger
 * screen (split screen) still gets it too.
 *
 * The on-screen keyboard takes its room out of the window, so on a tablet
 * the window goes under 500 px tall and on a phone it can turn wider than
 * tall. Either would switch the layout under the field being typed into,
 * and the field, gone, would take the keyboard down with it. So while a text
 * field has focus, a window that only got shorter keeps the layout it had.
 *
 * In the Android app, and in a browser whose window is under 640 px wide (a
 * phone's browser, or a desktop one pulled very narrow): the desktop shell
 * does not fit there at all. The desktop app keeps the desktop layout at any
 * size, and the Android app's own rules above are untouched by this.
 * (In development, `?phone` in the address lays a desktop browser out the
 * same way, for styling and screenshots; see android/detect.ts.)
 */
interface Layout {
  compact: ComputedRef<boolean>
  rail: ComputedRef<boolean>
}

let layout: Layout | null = null

const phoneLayoutHere = isAndroidApp || devPhoneLayout
/** A plain browser (not the Android app, not the desktop app) takes the phone layout below this width. */
export const WEB_PHONE_WIDTH = 640
const narrowWebHere = !isAndroidApp && !desktop
/** Below this shorter side (CSS px) a screen is a phone's. */
export const PHONE_SHORT_SIDE = 600

/**
 * Whether the phone layout is on. `app`: the Android app (or the development
 * `?phone`), by its own rules: a phone's screen, a narrow window or a short
 * one. `web`: a plain browser, only by a window narrower than WEB_PHONE_WIDTH.
 * The desktop app is neither, and never gets it.
 */
export function wantsPhoneLayout(
  where: { app: boolean, web: boolean },
  s: { phoneScreen: boolean, narrow: boolean, short: boolean, narrowWeb: boolean },
): boolean {
  return (where.app && (s.phoneScreen || s.narrow || s.short)) || (where.web && s.narrowWeb)
}

/** Inputs that never bring up the keyboard. */
const NOT_TYPED = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])

/** Whether focus is somewhere the on-screen keyboard comes up for. */
export function typesText(el: Element | null | undefined): boolean {
  if (!el)
    return false
  if (el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable)
    return true
  return el.tagName === 'INPUT' && !NOT_TYPED.has((el as HTMLInputElement).type)
}

function make(): Layout {
  // Its own scope: shared by every component, owned by none of them.
  return effectScope(true).run(() => {
    const narrow = useMediaQuery('(max-width: 767px)')
    const short = useMediaQuery('(max-height: 500px)')
    const landscape = useMediaQuery('(orientation: landscape)')
    // Read again on every resize: a foldable opening is a new screen.
    const win = useWindowSize()
    const phoneScreen = computed(() => {
      void win.width.value
      void win.height.value
      return typeof screen !== 'undefined' && Math.min(screen.width, screen.height) < PHONE_SHORT_SIDE
    })
    // The window as it was when typing started. A new width (turned, split,
    // unfolded) is a real change and lets go; the keyboard only takes height.
    const active = useActiveElement()
    const held = shallowRef<{ width: number, short: boolean, landscape: boolean } | null>(null)
    watch(() => typesText(active.value), (typing) => {
      held.value = typing ? { width: win.width.value, short: short.value, landscape: landscape.value } : null
    }, { flush: 'sync' })
    const hold = computed(() => held.value?.width === win.width.value ? held.value : null)
    const narrowWeb = useMediaQuery(`(max-width: ${WEB_PHONE_WIDTH - 1}px)`)
    const compact = computed(() => wantsPhoneLayout(
      { app: phoneLayoutHere, web: narrowWebHere },
      { phoneScreen: phoneScreen.value, narrow: narrow.value, short: hold.value?.short ?? short.value, narrowWeb: narrowWeb.value },
    ))
    const rail = computed(() => compact.value && (hold.value?.landscape ?? landscape.value))
    if ((phoneLayoutHere || narrowWebHere) && typeof document !== 'undefined') {
      watchEffect(() => {
        document.documentElement.classList.toggle('ph-compact', compact.value)
        document.documentElement.classList.toggle('ph-rail', rail.value)
      })
    }
    return { compact, rail }
  })!
}

export function useCompactLayout(): ComputedRef<boolean> {
  layout ??= make()
  return layout.compact
}

/** The phone layout held sideways: the nav is a rail on the left, the player uses the full height. */
export function useRailLayout(): ComputedRef<boolean> {
  layout ??= make()
  return layout.rail
}
