import { useProgrammeBanStore } from '~/stores/programmeBanStore'
import { useProgrammeStore } from '~/stores/programmeStore'
import { useUiStore } from '~/stores/uiStore'
import { toast } from './useToast'

/**
 * "Never use" for the inputs outside the Programme panel: the keys, the
 * palette and the phone's button. One place, so they all do and say the same.
 */
export function useProgrammeBans() {
  const prog = useProgrammeStore()
  const bans = useProgrammeBanStore()
  const ui = useUiStore()

  /** Open the Programme panel at the never-use list. */
  function openList() {
    ui.openInspector('programme')
    if (bans.empty) {
      toast('Nothing is on the never-use list', { detail: 'While a programme plays, “Never use this clip” puts what is playing on it.', icon: 'i-carbon-view-off', key: 'programme-ban', wrap: true })
      return
    }
    bans.listOpen = true
    // The list is the panel's last but one section: bring it into sight once the panel is open.
    setTimeout(() => document.getElementById('programme-never-used')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 400)
  }

  return {
    /** What can be banned right now: `{ clip, video }` (stores/programmeStore). */
    canBan: () => prog.canBan,
    /** The clip or the video playing in the running programme. Does nothing without one. */
    banCurrent: (what: 'clip' | 'video') => prog.banCurrent(what),
    /** Any video, programme or not (the palette). */
    banVideo: (name: string) => prog.banVideo(name),
    isBanned: (name: string) => bans.isBanned(name),
    openList,
  }
}
