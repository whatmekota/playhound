// The Handy over the local network, for the page (src/lib/handyLan.ts).
//
// A Handy that was pointed at this computer (over Bluetooth, once) dials in
// here with a WebSocket, as it otherwise does to Handy's own server, and
// speaks the same messages as over Bluetooth. A page cannot listen, so the
// main process does, and passes each binary frame on as it is.
//
// The path the Handy was given ends in a random token, the only thing that
// lets anyone in: the firmware knows no other sign-in for a custom server.
// The server listens on the one address the Handy was given, and only while
// the page wants the Handy.
//
// Written after Handy Local's description of the link (MIT, Archon-Dev,
// gitlab.com/Archon-Dev/handy-local).

import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { isIPv4 } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'

const PATH = /^\/handy\/[a-f0-9]{24}$/
const MAX_FRAME = 64 * 1024
const HEARTBEAT_MS = 5000

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** Why the server could not start, in words; `moved`: this computer no longer has that address. */
function listenError(err, host, port) {
  if (err?.code === 'EADDRNOTAVAIL')
    return { error: `This computer is no longer at ${host}`, moved: true }
  if (err?.code === 'EADDRINUSE')
    return { error: `Port ${port} is taken by another program (Handy Local, or another playhound?). Close it and try again` }
  return { error: String(err?.message || err) }
}

/**
 * Listen for one Handy.
 * @param {{ host: string, port: number, path: string, heartbeatMs?: number, onOpen: () => void, onMessage: (data: Uint8Array) => void, onClose: () => void }} o
 * @returns {Promise<{ port: number, send: (data: Uint8Array) => boolean, close: () => void } | { error: string, moved?: boolean }>} The server, or why it could not start.
 */
export async function serveHandyLan({ host, port, path, heartbeatMs = HEARTBEAT_MS, onOpen, onMessage, onClose }) {
  if (!isIPv4(host) || host === '0.0.0.0' || !Number.isInteger(port) || port < 0 || port > 65535 || !PATH.test(path))
    return { error: 'That is not an address the Handy can be given' }
  const server = createServer((_req, res) => res.writeHead(404).end())
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false })
  /** @type {WebSocket | null} */
  let peer = null
  let alive = true

  function drop(ws) {
    if (peer !== ws)
      return
    peer = null
    onClose()
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {})
    if (!same(String(req.url).split('?')[0], path)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // It dialled again: the link before is gone, whether or not that was noticed.
      const before = peer
      if (before) {
        drop(before)
        before.terminate()
      }
      peer = ws
      alive = true
      ws.on('pong', () => {
        if (peer === ws)
          alive = true
      })
      ws.on('message', (data, binary) => {
        if (binary && peer === ws)
          onMessage(new Uint8Array(data))
      })
      ws.on('error', () => ws.terminate())
      ws.once('close', () => drop(ws))
      onOpen()
    })
  })

  // A Handy switched off sends no goodbye: one that misses a ping is gone.
  const beat = setInterval(() => {
    const ws = peer
    if (!ws)
      return
    if (!alive) {
      drop(ws)
      ws.terminate()
      return
    }
    alive = false
    ws.ping()
  }, heartbeatMs)
  beat.unref?.()

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, resolve)
    })
  }
  catch (err) {
    clearInterval(beat)
    wss.close()
    return listenError(err, host, port)
  }
  server.on('error', () => {})

  return {
    port: server.address().port,
    send(data) {
      if (peer?.readyState !== WebSocket.OPEN)
        return false
      peer.send(data, { binary: true })
      return true
    },
    close() {
      clearInterval(beat)
      const ws = peer
      peer = null
      ws?.terminate()
      wss.close()
      server.close()
    },
  }
}

/**
 * @param {Electron.IpcMain} ipcMain
 * @param {(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean} allowed  only the main window
 * @param {() => { name: string, address: string }[]} addresses  this computer's, likeliest first
 */
export function setupHandyLan(ipcMain, allowed, addresses) {
  let current = null
  /** Starts and stops in order: a quick off-on must not leave two servers. */
  let queue = Promise.resolve()

  function close() {
    current?.close()
    current = null
  }

  ipcMain.handle('ph:handy:lan:addresses', event => (allowed(event) ? addresses().map(a => a.address) : []))

  ipcMain.handle('ph:handy:lan:open', (event, req) => {
    if (!allowed(event))
      return { error: 'not allowed' }
    const sender = event.sender
    const tell = (channel, ...args) => {
      if (!sender.isDestroyed())
        sender.send(channel, ...args)
    }
    const started = queue.then(async () => {
      close()
      const s = await serveHandyLan({
        host: String(req?.host ?? ''),
        port: Number(req?.port),
        path: String(req?.path ?? ''),
        onOpen: () => tell('ph:handy:lan:up', true),
        onMessage: data => tell('ph:handy:lan:message', data),
        onClose: () => tell('ph:handy:lan:up', false),
      })
      if ('error' in s)
        return s
      current = s
      return {}
    })
    queue = started.catch(() => {})
    return started
  })

  ipcMain.on('ph:handy:lan:send', (event, data) => {
    if (allowed(event) && data instanceof Uint8Array && data.length <= MAX_FRAME)
      current?.send(data)
  })
  ipcMain.on('ph:handy:lan:close', (event) => {
    if (allowed(event))
      queue = queue.then(close)
  })

  return { close }
}
