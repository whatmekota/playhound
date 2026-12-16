// Run with Electron after prepareUblock(), using a disposable user-data-dir.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, session } from 'electron'
import { BROWSING_PARTITION, setupWebviews } from '../../desktop/webview.mjs'

async function verify() {
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html')
      res.end('<script src="/good.js"></script><script src="/adserver.js"></script>')
      return
    }
    res.setHeader('content-type', 'text/javascript')
    res.end('window.runs = (window.runs || 0) + 1')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/`
  const win = new BrowserWindow({ show: true })
  await win.loadURL('about:blank')
  const handlers = new Map()
  const register = (key, fn) => handlers.set(key, fn)
  const views = setupWebviews({ app, window: () => win, allowed: () => true, ipcMain: { handle: register, on: register }, background: () => '#111111' })
  try {
    const [a, b] = await Promise.all([handlers.get('ph:web:create')(), handlers.get('ph:web:create')()])
    assert.ok(a.ublock && a.ublock === b.ublock)
    assert.equal(session.fromPartition(BROWSING_PARTITION).extensions.getAllExtensions().length, 1)
    assert.equal(session.defaultSession.extensions.getAllExtensions().length, 0)
    const tab = win.contentView.children[0].webContents
    await tab.loadURL(url)
    assert.ok(requests.includes('/good.js'))
    assert.ok(!requests.includes('/adserver.js'))
    assert.equal(await tab.executeJavaScript('window.runs'), 1)
    await win.webContents.loadURL(url)
    assert.ok(requests.includes('/adserver.js'))
    assert.equal(await win.webContents.executeJavaScript('window.runs'), 2)
    handlers.get('ph:web:layout')({}, a.id, { x: 0, y: 0, width: 360, height: 240 })
    await tab.executeJavaScript('window.ctx = new AudioContext(); window.tone = ctx.createOscillator(); const gain = ctx.createGain(); gain.gain.value=0.001; tone.connect(gain); gain.connect(ctx.destination); tone.start(); ctx.resume()', true)
    await tab.executeJavaScript(`
      const stream=ctx.createMediaStreamDestination()
      gain.connect(stream)
      const canvas=document.createElement('canvas')
      const painter=canvas.getContext('2d')
      setInterval(()=>painter.fillRect(0,0,10,10),40)
      const video=document.body.appendChild(document.createElement('video'))
      video.srcObject=new MediaStream([...canvas.captureStream(25).getTracks(),...stream.stream.getTracks()])
      window.visibility=[document.visibilityState]
      document.addEventListener('visibilitychange',()=>{
        visibility.push(document.visibilityState)
        if(document.hidden)video.pause()
      })
      video.play()
    `, true)
    await delay(400)
    handlers.get('ph:web:layout')({}, a.id, null)
    const view = win.contentView.children[0]
    assert.ok(view.getVisible())
    assert.ok(view.getBounds().x + view.getBounds().width <= 0)
    const t = await tab.executeJavaScript('video.currentTime')
    await delay(800)
    assert.ok(await tab.executeJavaScript('video.currentTime') > t + 0.4)
    assert.deepEqual(await tab.executeJavaScript('[visibility,video.paused]'), [['visible'], false])
    handlers.get('ph:web:layout')({}, a.id, { x: 10, y: 10, width: 360, height: 240 })
    assert.equal(view.getBounds().x, 10)
    handlers.get('ph:web:layout')({}, a.id, null)
    handlers.get('ph:web:panic')({}, true)
    await delay(120)
    assert.equal(view.getVisible(), false)
    assert.equal(tab.isAudioMuted(), true)
    assert.equal(await tab.executeJavaScript('video.paused'), true)
    console.warn('Verified uBlock Origin', a.ublock, 'in two tabs, session isolation and background audio')
  }
  finally {
    views.destroyAll()
    server.close()
  }
}
app.whenReady().then(verify).then(() => app.exit(0)).catch((err) => {
  console.error(err)
  app.exit(1)
})
