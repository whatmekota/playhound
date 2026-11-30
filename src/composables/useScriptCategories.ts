import type { CategoryChoice } from '~/lib/scriptCategories'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { KEYS } from '~/lib/persist'
import { categoryListBase, DEFAULT_CATEGORIES, parseCategories, toggleCategory } from '~/lib/scriptCategories'

/**
 * Free / Paid script categories for the EroScripts view. The choice is kept (UI state); changing
 * it changes `base`, which the view watches to reload the list. Nothing here makes a request.
 */
const stored = useLocalStorage<unknown>(KEYS.esCategories.key, DEFAULT_CATEGORIES)
const choice = computed(() => parseCategories(stored.value))

export function useScriptCategories() {
  return {
    choice,
    /** The list path for the choice. */
    base: computed(() => categoryListBase(choice.value)),
    toggle: (k: keyof CategoryChoice) => { stored.value = toggleCategory(choice.value, k) },
    /** Take a whole choice (a saved view); parts it cannot read are dropped. */
    set: (c: unknown) => { stored.value = parseCategories(c) },
  }
}
