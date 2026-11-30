import type { SavedView, ViewMode, ViewResult } from '~/lib/savedViews'
import type { TopicFilters } from '~/lib/topicFilters'
import { useLocalStorage } from '@vueuse/core'
import { computed, ref } from 'vue'
import { KEYS } from '~/lib/persist'
import { addView, parseViews, removeView, renameView } from '~/lib/savedViews'

/**
 * Named filter + list-mode presets for the EroScripts view. Nothing here makes a request: applying
 * a view sets the same state the panel and the sort controls already use, so the list reloads the
 * way it does when you pick those by hand.
 */
const stored = useLocalStorage<unknown>(KEYS.esViews.key, [])
/** Read through parseViews every time: a backup from another version may hold anything. */
const views = computed(() => parseViews(stored.value))
/** Why the last save or rename was refused, for the name field. */
const error = ref('')

function commit(r: ViewResult) {
  error.value = r.error ?? ''
  if (r.views)
    stored.value = r.views
  return !r.error
}

export function useSavedViews() {
  return {
    views,
    error,
    clearError: () => { error.value = '' },
    save: (name: string, filters: TopicFilters, mode: ViewMode) => commit(addView(views.value, crypto.randomUUID(), name, filters, mode)),
    rename: (id: string, name: string) => commit(renameView(views.value, id, name)),
    remove: (id: string) => { error.value = ''; stored.value = removeView(views.value, id) },
    apply: (v: SavedView, setFilters: (f: TopicFilters) => void, setMode: (m: ViewMode) => void) => {
      setFilters(v.filters)
      setMode(v.mode)
    },
  }
}
