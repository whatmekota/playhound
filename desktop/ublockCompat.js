// Runs only in the extension background page, after vapi.js selects the API.
// Electron has no Chrome toolbar, context menus, window or privacy settings.
// Leave the real webRequest, storage, alarms and messaging APIs intact.
(() => {
  const api = globalThis.chrome
  function unsupported(...args) {
    const done = args.at(-1)
    if (typeof done === 'function')
      done()
  }
  const event = { addListener() {}, removeListener() {}, hasListener: () => false }
  const setting = { get: unsupported, set: unsupported, clear: unsupported }
  api.browserAction ??= { onClicked: event, setBadgeBackgroundColor: unsupported, setBadgeText: unsupported, setIcon: unsupported, setTitle: unsupported }
  api.contextMenus ??= { create: unsupported, remove: unsupported, removeAll: unsupported, onClicked: event }
  api.windows ??= { get: unsupported, create: unsupported, update: unsupported, onFocusChanged: event }
  api.privacy ??= { network: { networkPredictionEnabled: setting, webRTCIPHandlingPolicy: setting }, websites: { hyperlinkAuditingEnabled: setting } }
  api.webNavigation ??= { getFrame: unsupported, getAllFrames: unsupported, onCreatedNavigationTarget: event, onCommitted: event, onBeforeNavigate: event }

  // Electron exposes executeScript but lacks the two CSS methods. Pass CSS as
  // a string literal and scope styles to the extension's isolated world.
  function cssMethod(remove) {
    return (tabId, details, done) => {
      if (!details.code)
        return done?.()
      const code = `(() => {
        const css = ${JSON.stringify(details.code)}
        const styles = globalThis.playhoundStyles ??= new Map()
        styles.get(css)?.remove()
        styles.delete(css)
        if (${remove}) return
        const style = document.createElement('style')
        style.textContent = css
        document.documentElement.append(style)
        styles.set(css, style)
      })()`
      api.tabs.executeScript(tabId, { code, frameId: details.frameId ?? 0, runAt: details.runAt ?? 'document_start' }, done)
    }
  }
  api.tabs.insertCSS ??= cssMethod(false)
  api.tabs.removeCSS ??= cssMethod(true)
})()
