// Disposable Electron profile. No requests reach YouTube.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, session } from 'electron'
import { BROWSING_PARTITION, setupWebviews } from '../../desktop/webview.mjs'

async function verify() {
  const handlers = new Map()
  const register = (key, fn) => handlers.set(key, fn)
  const win = new BrowserWindow({ show: true })
  await win.loadURL('about:blank')
  const views = setupWebviews({ app, window: () => win, allowed: () => true, ipcMain: { handle: register, on: register }, background: () => '#111111' })
  const { id } = await handlers.get('ph:web:create')()
  const ses = session.fromPartition(BROWSING_PARTITION)
  const tab = win.contentView.children[0].webContents
  const layout = rect => handlers.get('ph:web:layout')({}, id, rect)
  const rect = { x: 0, y: 0, width: 640, height: 360 }
  const player = { playerAds: [{}], adPlacements: [{}], adSlots: [{}], streamingData: { formats: [1] } }
  ses.protocol.handle('https', (request) => {
    if (new URL(request.url).pathname === '/youtubei/v1/player')
      return Response.json(player)
    return new Response(`<body><script>var ytInitialPlayerResponse = ${JSON.stringify(player)}; window.initial = JSON.stringify(ytInitialPlayerResponse)</script><ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer></body>`, { headers: { 'content-type': 'text/html' } })
  })
  try {
    layout(rect)
    await tab.loadURL('https://www.youtube.com/watch?v=test')
    await delay(350)
    assert.equal(await tab.executeJavaScript('navigator.userAgent'), app.userAgentFallback)
    const result = await tab.executeJavaScript(`(async () => {
      const url = '/youtubei/v1/player?key=test'
      const xhr = new XMLHttpRequest()
      xhr.open('GET',url)
      const text = await new Promise(resolve=>{xhr.onload=()=>resolve(xhr.responseText); xhr.send()})
      return [JSON.parse(initial), await (await fetch(url)).json(), JSON.parse(text), getComputedStyle(document.querySelector('ytd-ad-slot-renderer')).display]
    })()`)
    // The stream must receive its original player data. Editing these
    // responses broke playback once the first minute of media ran out.
    assert.deepEqual(result, [player, player, player, 'none'])
    assert.equal(await tab.executeJavaScript('initial'), JSON.stringify(player))
    assert.ok(await tab.executeJavaScript(`[JSON.parse, Response.prototype.json, Response.prototype.text,
      Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'response').get,
      Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText').get
    ].every(f => Function.prototype.toString.call(f).includes('[native code]'))`))

    const breaks = await tab.executeJavaScript(`(async () => {
      const root = document.createElement('div')
      root.id = 'movie_player'
      root.innerHTML = '<video class="html5-main-video"></video><button class="ytp-skip-ad-button">Skip</button>'
      document.body.append(root)
      const video = root.querySelector('video')
      const skip = root.querySelector('button')
      const actions = []
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
      let duration = 10, time = 0, state = 1
      root.getAdState = () => state
      root.getPlayerResponse = () => ({videoDetails:{lengthSeconds:'3600'}})
      Object.defineProperties(video, {
        duration: {get: () => duration},
        currentTime: {get: () => time, set: value => {time=value; actions.push(value)}},
        paused: {get: () => false},
      })
      skip.onclick = () => {actions.push('skip');skip.remove();time=0;duration=15}
      document.dispatchEvent(new Event('yt-navigate-finish'))
      root.classList.add('ad-showing')
      await wait(50)
      for (const seconds of [15,30,3600]) {
        duration=seconds
        time=0
        video.dispatchEvent(new Event('playing'))
        await wait(30)
      }
      state=-1
      const overlay=root.appendChild(document.createElement('div'))
      overlay.className='ytp-ad-player-overlay-layout__skip-or-preview-container'
      duration=11
      video.dispatchEvent(new Event('playing'))
      overlay.remove()
      time=0
      duration=120
      video.dispatchEvent(new Event('playing'))
      root.classList.remove('ad-showing')
      state=1
      video.dispatchEvent(new Event('playing'))
      await wait(300)
      return [actions,time,video.playbackRate,video.muted]
    })()`)
    assert.deepEqual(breaks, [['skip', 15, 30, 11], 0, 1, false])
    const delayed = await tab.executeJavaScript(`(async () => {
      const root = document.getElementById('movie_player')
      const video = root.querySelector('video')
      const skip = root.appendChild(document.createElement('button'))
      skip.className = 'ytp-skip-ad-button'
      let attempts = 0
      skip.onclick = () => {
        if (++attempts === 2) root.classList.remove('ad-showing')
      }
      root.classList.add('ad-showing')
      await new Promise(resolve => setTimeout(resolve, 80))
      const silenced = video.muted
      await new Promise(resolve => setTimeout(resolve, 550))
      return [attempts, silenced, video.muted, video.playbackRate]
    })()`)
    assert.deepEqual(delayed, [2, true, false, 1])
    await tab.loadURL('https://example.org/')
    assert.equal(await tab.executeJavaScript('navigator.userAgent'), ses.getUserAgent())
    await tab.loadURL('https://music.youtube.com/watch?v=test')
    assert.equal(await tab.executeJavaScript('navigator.userAgent'), app.userAgentFallback)
    console.warn('Verified consecutive ads, unknown ad state and normal playback after the break')
  }
  finally {
    views.destroyAll()
    ses.protocol.unhandle('https')
  }
}
app.whenReady().then(verify).then(() => app.exit(0)).catch((err) => {
  console.error(err)
  app.exit(1)
})
