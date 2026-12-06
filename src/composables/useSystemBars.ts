import type { Ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { watch } from 'vue'
import { PhApp } from '~/lib/android/app'
import { KEYS } from '~/lib/persist'
import { isAndroidApp } from '~/lib/platform'
import { useThemeStore } from '~/stores/themeStore'

/**
 * Android's status and navigation bars (app/AppPlugin.kt): in the theme's
 * own background colour, with icons that show on it, instead of the grey
 * Android gives an app by default. Or hidden, for the whole screen: a
 * swipe in from the edge shows them for a moment. The player's fullscreen
 * hides them too, and leaves them as set here when it ends.
 */

export interface BarStyle {
  /** #rrggbb */
  color: string
  /** A light colour: the bars' icons go dark. */
  light: boolean
}

function parseRgb(css: string): [number, number, number] | null {
  const s = css.trim()
  let m = /^#([\da-f])([\da-f])([\da-f])$/i.exec(s)
  if (m)
    return [m[1], m[2], m[3]].map(h => Number.parseInt(h + h, 16)) as [number, number, number]
  m = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(s)
  if (m)
    return [m[1], m[2], m[3]].map(h => Number.parseInt(h, 16)) as [number, number, number]
  m = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/i.exec(s)
  if (m)
    return [m[1], m[2], m[3]].map(v => Math.min(255, Math.round(Number(v)))) as [number, number, number]
  return null
}

/** The bars for a CSS colour (#rgb, #rrggbb or rgb()), or null when it is none of those. */
export function barStyle(css: string): BarStyle | null {
  const rgb = parseRgb(css)
  if (!rgb)
    return null
  const color = `#${rgb.map(c => c.toString(16).padStart(2, '0')).join('')}`
  // Relative luminance (WCAG): dark icons where they stand out more than light ones would.
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
  return { color, light: l > 0.179 }
}

let hidden: Ref<boolean> | null = null

/** The "Hide the status and navigation bars" switch (Settings → Appearance, Android app). */
export function useHideSystemBars(): Ref<boolean> {
  hidden ??= useLocalStorage<boolean>(KEYS.hideSystemBars.key, false)
  return hidden
}

/** Give the bars the theme's colour and the switch's choice, now and on every change. Once, from the shell. */
export function startSystemBars() {
  if (!isAndroidApp)
    return
  const theme = useThemeStore()
  // 'post': after the store has put the theme on the page, so its colour is the one read.
  watch(() => theme.current, () => {
    const style = barStyle(getComputedStyle(document.documentElement).getPropertyValue('--bg-base'))
    if (style)
      void PhApp.setBarColors(style).catch(() => {})
  }, { immediate: true, flush: 'post' })
  watch(useHideSystemBars(), on => void PhApp.setBarsHidden({ hidden: on }).catch(() => {}), { immediate: true })
}
