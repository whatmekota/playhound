import path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { webContents } from 'electron'

/** One unpacked extension per browsing partition, shared by every tab. */
export async function loadUblock(ses, app) {
  const folder = app.isPackaged
    ? path.join(process.resourcesPath, 'ublock')
    : fileURLToPath(new URL('../.desktop/ublock/', import.meta.url))
  const extension = await ses.extensions.loadExtension(folder)
  const url = `chrome-extension://${extension.id}/background.html`
  // Loading the manifest alone doesn't mean the lists have been compiled.
  // Wait for the pinned version's request listener, including its initial
  // background-page restart, before releasing the first navigation.
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const page = webContents.getAllWebContents().find(w =>
      w.session === ses && w.getType() === 'backgroundPage' && w.getURL() === url,
    )
    if (page) {
      const ready = await Promise.race([
        page.executeJavaScript('typeof globalThis.vAPI?.net?.suspendableListener === "function"').catch(() => false),
        delay(500, false),
      ])
      if (ready)
        return extension.version
    }
    await delay(100)
  }
  ses.extensions.removeExtension(extension.id)
  throw new Error('uBlock Origin did not start filtering')
}
