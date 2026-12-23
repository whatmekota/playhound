import type { ThemeId } from '~/lib/appearance'
import type { LogoId } from '~/lib/logos'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { normaliseTheme } from '~/lib/appearance'
import { DEFAULT_LOGO, isLogoId, logoUrl } from '~/lib/logos'
import { KEYS } from '~/lib/persist'
import { announceAppearance, useAppearanceStore } from './appearanceStore'

export type { ThemeId }

export interface Theme {
  id: ThemeId
  label: string
}

export const THEMES: Theme[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'catppuccin', label: 'Catppuccin' },
  { id: 'dracula', label: 'Dracula' },
]

export const useThemeStore = defineStore('theme', () => {
  // A name this build does not know (a newer build's theme, an edited import) is the dark theme.
  const current = ref<ThemeId>(normaliseTheme(localStorage.getItem(KEYS.theme.key)))

  function apply(raw: ThemeId) {
    const id = normaliseTheme(raw)
    current.value = id
    document.documentElement.setAttribute('data-theme', id)
    localStorage.setItem(KEYS.theme.key, id)
    // Keep the browser chrome (title bar on installed apps, mobile toolbar) and
    // the pre-paint background from index.html in step with the theme.
    try {
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-base').trim()
      if (bg) {
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg)
        document.documentElement.style.backgroundColor = bg
      }
    }
    catch {}
    announceAppearance()
  }

  // Apply on init
  apply(current.value)
  // Accent, corners, animation and glass ride along: on the page from the start,
  // whether or not anything else asks for that store.
  useAppearanceStore()

  watch(current, apply)

  // ── Logo ────────────────────────────────────────────────────────────────
  // Stored raw (not JSON) so index.html can read it before first paint and
  // point the favicon at the right file without a flash of the default.
  const stored = localStorage.getItem(KEYS.logo.key)
  const logo = ref<LogoId>(isLogoId(stored) ? stored : DEFAULT_LOGO)
  const logoTongue = ref(localStorage.getItem(KEYS.logoTongue.key) === '1')

  function syncFavicon() {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (link)
      link.href = logoUrl(logo.value, logoTongue.value)
  }

  function setLogo(id: LogoId) {
    logo.value = id
    localStorage.setItem(KEYS.logo.key, id)
    syncFavicon()
  }

  function setLogoTongue(on: boolean) {
    logoTongue.value = on
    localStorage.setItem(KEYS.logoTongue.key, on ? '1' : '0')
    syncFavicon()
  }
  syncFavicon()

  return { current, apply, THEMES, logo, setLogo, logoTongue, setLogoTongue }
})
