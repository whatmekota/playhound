import type { WritableComputedRef } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { KEYS } from '~/lib/persist'

/**
 * Which panel sections are open, remembered: one object for every panel, under one key,
 * instead of a key per section.
 *
 *   const axesOpen = useSectionOpen('device', 'axes', true)
 *   <UiSection v-model:open="axesOpen" collapsible …>
 *
 * Only a section the user has opened or closed is written down; the rest follow `fallback`,
 * so a default can change in a later version (or depend on what is connected) without old
 * choices being read as new ones.
 *
 * `legacyKey` is for a section that had a key of its own before this: its value is read until
 * the user toggles the section here, so nothing anyone set is lost and the old key is left as
 * it is.
 */
const sections = useLocalStorage<Record<string, boolean>>(KEYS.sectionsOpen.key, {}, { mergeDefaults: false })

function readLegacy(key: string): boolean | undefined {
  try {
    const raw = localStorage.getItem(key)
    return raw === 'true' ? true : raw === 'false' ? false : undefined
  }
  catch {
    return undefined
  }
}

export function useSectionOpen(panel: string, id: string, fallback: boolean | (() => boolean) = true, legacyKey?: string): WritableComputedRef<boolean> {
  const name = `${panel}.${id}`
  const legacy = legacyKey ? readLegacy(legacyKey) : undefined
  return computed({
    get: () => {
      const saved = sections.value?.[name]
      if (typeof saved === 'boolean')
        return saved
      return legacy ?? (typeof fallback === 'function' ? fallback() : fallback)
    },
    set: (open) => {
      sections.value = { ...(sections.value ?? {}), [name]: open }
    },
  })
}
