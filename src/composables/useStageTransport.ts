import type { StageTransport } from '~/plugins/types'
import { computed, shallowRef } from 'vue'
import { useUiStore } from '~/stores/uiStore'

// A visible plugin page may supply transport controls without claiming the
// media clock. In particular, browser music must keep its live beat source.
const current = shallowRef<{ owner: string, controls: StageTransport } | null>(null)

export function bindStageTransport(owner: string, controls: StageTransport) {
  const entry = { owner, controls }
  current.value = entry
  return {
    refresh() {
      if (current.value?.controls === controls)
        current.value = { owner, controls }
    },
    release() {
      if (current.value?.controls === controls)
        current.value = null
    },
  }
}

export function useStageTransport() {
  const ui = useUiStore()
  return computed(() => {
    const stage = current.value
    return stage && ui.view === 'plugin' && ui.pluginView === stage.owner ? { ...stage.controls } : null
  })
}
