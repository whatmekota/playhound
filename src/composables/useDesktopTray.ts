import type { ViewId } from '~/lib/views'
import { watchThrottled } from '@vueuse/core'
import { downloads } from '~/composables/usePostDownload'
import { desktop } from '~/lib/browserApi'
import { downloadsSummary, formatSpeed } from '~/lib/downloadJobs'
import { isViewId } from '~/lib/views'
import { useUiStore } from '~/stores/uiStore'

let started = false

/** How downloads are going, for the tray icon: "2 downloading · 45% · 8.4 MB/s", or '' when none run or wait. */
export function trayStatus(s: ReturnType<typeof downloadsSummary>): string {
  const parts: string[] = []
  if (s.running) {
    parts.push(`${s.running} downloading`)
    if (s.progress !== null)
      parts.push(`${Math.floor(s.progress * 100)}%`)
    if (s.speed)
      parts.push(formatSpeed(s.speed))
  }
  if (s.queued)
    parts.push(`${s.queued} waiting`)
  if (s.failed)
    parts.push(`${s.failed} failed`)
  return parts.join(' · ')
}

/**
 * The desktop app's tray icon, from the page's side: its tooltip and menu
 * say how downloads are going, and its menu's Downloads opens that page.
 * Once, from the shell; nothing outside the desktop app.
 */
export function startDesktopTray() {
  const tray = desktop?.tray
  if (started || !tray)
    return
  started = true
  const ui = useUiStore()
  tray.onOpen((view) => {
    if (isViewId(view) && view !== 'plugin')
      ui.openView(view as ViewId)
  })
  watchThrottled(() => trayStatus(downloadsSummary(downloads.values())), text => tray.setStatus(text), { immediate: true, throttle: 1000 })
}
