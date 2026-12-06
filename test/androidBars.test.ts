import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// The Android app, with the app plugin faked.
const { setBarColors, setBarsHidden } = vi.hoisted(() => ({
  setBarColors: vi.fn(async (_o: { color: string, light: boolean }) => {}),
  setBarsHidden: vi.fn(async (_o: { hidden: boolean }) => {}),
}))
vi.mock('~/lib/android/detect', () => ({ isAndroidApp: true, devPhoneLayout: false }))
vi.mock('~/lib/android/app', () => ({ PhApp: { setBarColors, setBarsHidden } }))

const { barStyle, startSystemBars, useHideSystemBars } = await import('../src/composables/useSystemBars')
const { useThemeStore } = await import('../src/stores/themeStore')

describe('the phone\'s bars', () => {
  it('take each theme\'s background, with dark icons only on the light one', () => {
    expect(barStyle('#08080a')).toEqual({ color: '#08080a', light: false })
    expect(barStyle(' #f3f3f6 ')).toEqual({ color: '#f3f3f6', light: true })
    expect(barStyle('#181825')).toEqual({ color: '#181825', light: false })
    expect(barStyle('#1F2029')).toEqual({ color: '#1f2029', light: false })
    expect(barStyle('#fff')).toEqual({ color: '#ffffff', light: true })
    expect(barStyle('rgb(31, 32, 41)')).toEqual({ color: '#1f2029', light: false })
    expect(barStyle('')).toBeNull()
    expect(barStyle('var(--bg-base)')).toBeNull()
  })

  it('are sent the theme on start and on every change, and the hide switch as it goes', async () => {
    // jsdom has no stylesheet: the theme's --bg-base as main.css gives it.
    const BG: Record<string, string> = { dark: '#08080a', light: '#f3f3f6' }
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({
      getPropertyValue: (name: string) => (name === '--bg-base' ? BG[document.documentElement.dataset.theme ?? ''] ?? '' : ''),
    }) as CSSStyleDeclaration)
    localStorage.clear()
    setActivePinia(createPinia())
    startSystemBars()
    expect(setBarColors).toHaveBeenLastCalledWith({ color: '#08080a', light: false })
    expect(setBarsHidden).toHaveBeenLastCalledWith({ hidden: false })

    useThemeStore().apply('light')
    await nextTick()
    expect(setBarColors).toHaveBeenLastCalledWith({ color: '#f3f3f6', light: true })

    useHideSystemBars().value = true
    await nextTick()
    expect(setBarsHidden).toHaveBeenLastCalledWith({ hidden: true })
  })
})
