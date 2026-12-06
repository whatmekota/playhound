import { ref } from 'vue'
import { isAndroidApp } from '~/lib/android/detect'
import { desktop } from '~/lib/browserApi'
import { topicOfUrl } from '~/lib/eroscripts'
import { useUiStore } from '~/stores/uiStore'

/** Whether playhound's own EroScripts browser works here: it needs the desktop or the Android app. */
export const eroScriptsBrowserHere = !!desktop || isAndroidApp

/**
 * A post something outside the EroScripts view wants opened there (a video's
 * source link). The view picks it up and clears it, whether it was open
 * already or is about to be.
 */
export const eroScriptsTopicRequest = ref<{ id: number, slug: string } | null>(null)

/** Open an EroScripts post link in playhound's own browser; false when it isn't one, or that can't be done here. */
export function openInEroScripts(url: string): boolean {
  const topic = topicOfUrl(url)
  if (!topic || !eroScriptsBrowserHere)
    return false
  eroScriptsTopicRequest.value = topic
  useUiStore().openView('eroscripts')
  return true
}
