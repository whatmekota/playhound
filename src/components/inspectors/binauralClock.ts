import { ref, watch } from 'vue'
import { useAudioStore } from '~/stores/audio'

/**
 * When the binaural session and its current phase began.
 *
 * Kept here, outside the panel, and set the moment the store changes: the panel used to hold both
 * as its own refs, so opening it ten minutes into a session (or reopening the drawer) read
 * "session 0:00" and filled the phase bar from nothing.
 */
const { sessionActive, phase } = useAudioStore()

export const sessionStartedAt = ref(Date.now())
export const phaseStartedAt = ref(Date.now())

watch(sessionActive, (on) => {
  if (on)
    sessionStartedAt.value = Date.now()
}, { flush: 'sync' })

watch(phase, () => {
  phaseStartedAt.value = Date.now()
}, { flush: 'sync' })
