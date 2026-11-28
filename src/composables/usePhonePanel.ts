import type { ComputedRef } from 'vue'
import { computed } from 'vue'
import { playerChrome } from '~/composables/playerChrome'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { panelsBeside } from '~/lib/phonePanel'
import { usePlayerStore } from '~/stores/playerStore'
import { useScriptEditStore } from '~/stores/scriptEditStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * Where a phone's panels open (lib/phonePanel.ts), for the shell, the panel
 * drawer and the player bar alike.
 */
export function usePhonePanel(): {
  /** Panels and the player's controls open beside the video, not over the page. */
  beside: ComputedRef<boolean>
  /** One of them is open there: the video has made room for it. */
  open: ComputedRef<boolean>
} {
  const compact = useCompactLayout()
  const ui = useUiStore()
  const player = usePlayerStore()
  const scriptEdit = useScriptEditStore()
  const beside = computed(() => panelsBeside({
    compact: compact.value,
    onPlayer: ui.onPlayer,
    loaded: !!player.videoUrl,
    fullscreen: player.isFullscreen,
    editor: scriptEdit.open,
  }))
  const open = computed(() => beside.value && (ui.drawerOpen || playerChrome.controls))
  return { beside, open }
}
