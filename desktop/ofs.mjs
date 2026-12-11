// The OpenFunscripter WebSocket API, served for device players such as
// RustyFunPlayer or MultiFunPlayer (src/composables/useOfsServer.ts).
//
// A page cannot listen on a socket, so the main process runs the server
// (the funlink library: github.com/FapLandPartyDev/funlink). It announces
// itself over Funlink, so a device player on this computer offers to connect
// without anyone typing an address. With `extended` it speaks ofs-ws-extended:
// players report their devices, which go to the page, and the page may move
// their travel ranges. Without it, plain OFS only.
//
// The page says what plays (`ph:ofs:send`); the server keeps it and replays it
// to every player that connects. Players' commands and state go back to the
// window that started the server.

import { serveOfs } from 'funlink'

const FUNLINK_ID = 'playhound'
const NAME = /^[^/\\\0]{1,200}$/

/**
 * @param {Electron.IpcMain} ipcMain
 * @param {(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean} allowed  only the main window
 * @param {string} version  the app's, for the players' hello
 */
export function setupOfsServer(ipcMain, allowed, version) {
  /** @type {import('funlink').OfsServer | null} */
  let server = null
  let extended = true
  let error = ''
  /** @type {Electron.WebContents | null} */
  let sender = null
  /** @type {Map<string, import('funlink').LiveScript>} */
  const live = new Map()
  /** Starts and stops in order: a quick off-on must not leave two servers. */
  let queue = Promise.resolve()

  const state = () => ({
    on: !!server,
    extended,
    endpoint: server?.endpoint ?? '',
    error,
    players: server ? server.players : [],
  })
  function tell(channel, payload) {
    if (sender && !sender.isDestroyed())
      sender.send(channel, payload)
  }

  async function stop() {
    const s = server
    server = null
    live.clear()
    if (s)
      await s.close().catch(() => {})
  }

  ipcMain.handle('ph:ofs:start', (event, on, ext) => {
    if (!allowed(event))
      return state()
    sender = event.sender
    queue = queue.then(async () => {
      if (server && (!on || extended !== !!ext))
        await stop()
      extended = !!ext
      error = ''
      if (on && !server) {
        try {
          server = await serveOfs({
            id: FUNLINK_ID,
            name: 'playhound',
            version,
            extended,
            onEvent: (e) => {
              if (e.type === 'command')
                tell('ph:ofs:command', { player: e.player.application ?? e.player.id, name: e.name, data: e.data })
              tell('ph:ofs:state', state())
            },
          })
        }
        catch (err) {
          error = String(err?.message || err)
        }
      }
      tell('ph:ofs:state', state())
    })
    return queue.then(state)
  })

  ipcMain.on('ph:ofs:send', (event, msg) => {
    const s = server
    if (!s || !allowed(event) || !msg || typeof msg !== 'object')
      return
    const num = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
    try {
      switch (msg.op) {
        case 'media':
          s.setMedia(typeof msg.path === 'string' && msg.path ? msg.path : null)
          break
        case 'duration':
          if (num(msg.value) !== null)
            s.setDuration(msg.value)
          break
        case 'playing':
          s.setPlaying(!!msg.value)
          break
        case 'time':
          if (num(msg.value) !== null)
            s.setTime(msg.value)
          break
        case 'speed':
          if (num(msg.value))
            s.setSpeed(msg.value)
          break
        case 'script':
          if (NAME.test(msg.name) && Array.isArray(msg.actions)) {
            live.delete(msg.name)
            s.setScript(msg.name, { version: '1.0', inverted: false, range: 100, actions: msg.actions })
          }
          break
        case 'remove':
          if (NAME.test(msg.name)) {
            live.delete(msg.name)
            s.removeScript(msg.name)
          }
          break
        case 'clear':
          live.clear()
          s.clearScripts()
          break
        case 'live': {
          // A script that grows as the motion is made: players that take
          // funscript_append get only the new actions.
          if (!NAME.test(msg.name) || !Array.isArray(msg.actions))
            break
          let script = live.get(msg.name)
          if (!script?.active) {
            script = s.liveScript(msg.name)
            live.set(msg.name, script)
          }
          script.pushAll(msg.actions)
          break
        }
        case 'range':
          s.setRange(undefined, String(msg.output), String(msg.axis), Number(msg.minimum), Number(msg.maximum))
          break
      }
    }
    catch (err) {
      // An invalid value (an action out of order, a bad range) is dropped, not fatal.
      console.warn('[ofs]', msg.op, err?.message ?? err)
    }
  })

  return { close: () => (queue = queue.then(stop)) }
}
