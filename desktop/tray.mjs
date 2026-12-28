import process from 'node:process'
import { Menu, nativeImage, Tray } from 'electron'

/**
 * playhound's icon in the tray (the notification area on Windows and Linux,
 * the menu bar on macOS): the way back to a window closed to the tray, with
 * Show, the Downloads page and Quit in its menu, and how downloads are going
 * in its tooltip.
 *
 * `icon` is a PNG path; `show()` brings the window back; `openView(id)` shows
 * it on one of its pages; `quit()` quits for real.
 */
export function createTray({ icon, show, openView, quit }) {
  let tray = null
  let status = ''

  /** The app's icon at the sizes the tray asks for (16 px, and 32 px for a 200% screen). */
  function image() {
    const src = icon ? nativeImage.createFromPath(icon) : nativeImage.createEmpty()
    if (src.isEmpty())
      return src
    const out = nativeImage.createEmpty()
    for (const scaleFactor of [1, 2]) {
      const px = 16 * scaleFactor
      out.addRepresentation({ scaleFactor, width: px, height: px, buffer: src.resize({ width: px, height: px, quality: 'best' }).toPNG() })
    }
    return out
  }

  function menu() {
    return Menu.buildFromTemplate([
      { label: 'Show playhound', click: show },
      { label: status ? `Downloads: ${status}` : 'Downloads', click: () => openView('downloads') },
      { type: 'separator' },
      { label: 'Quit playhound', click: quit },
    ])
  }

  function refresh() {
    if (!tray)
      return
    tray.setToolTip(status ? `playhound · ${status}` : 'playhound')
    tray.setContextMenu(menu())
  }

  return {
    /** Put the icon in the tray (once). */
    show() {
      if (tray)
        return
      tray = new Tray(image())
      // Windows and Linux: a click brings the window back, the right-click menu has the rest.
      // macOS opens the menu on a click by itself.
      if (process.platform !== 'darwin') {
        tray.on('click', show)
        tray.on('double-click', show)
      }
      refresh()
    },
    /** Take the icon away. */
    hide() {
      tray?.destroy()
      tray = null
    },
    get shown() {
      return !!tray
    },
    /** How downloads are going ('2 downloading, 1 waiting'), or '' for nothing to say. */
    setStatus(text) {
      const next = String(text ?? '').slice(0, 100)
      if (next === status)
        return
      status = next
      refresh()
    },
    /** A one-off notice from the icon (Windows' balloon); nothing elsewhere. */
    notify(title, content) {
      if (tray && process.platform === 'win32')
        tray.displayBalloon({ title, content, iconType: 'info' })
    },
  }
}
