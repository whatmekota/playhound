// Start Vite, then run node test/perf/scroll.mjs http://127.0.0.1:5173.
// Uses Node 22+ and a temporary Chromium profile. Never contacts the forum.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as wait } from 'node:timers/promises'

async function main() {
  const base = new URL(process.argv[2] || 'http://127.0.0.1:5173')
  if (!['127.0.0.1', 'localhost'].includes(base.hostname))
    throw new Error('Use a local Vite server')
  const profile = await mkdtemp(join(tmpdir(), 'es-scroll-'))
  const browser = spawn(process.env.CHROMIUM || 'chromium', [
    '--headless=new',
    '--disable-extensions',
    '--remote-debugging-port=0',
    '--window-size=1280,800',
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore' })
  const timeout = setTimeout(() => browser.kill(), 120000)
  try {
    let port
    while (!port && browser.exitCode === null) {
      await wait(100)
      port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]
    }
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = reject
    })
    let id = 0
    const pending = new Map()
    let events = []
    let finish
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.id) {
        pending.get(m.id)(m)
        pending.delete(m.id)
      }
      if (m.method === 'Tracing.dataCollected')
        events.push(...m.params.value.filter(x => ['DrawFrame', 'DroppedFrame', 'PipelineReporter'].includes(x.name)))
      if (m.method === 'Tracing.tracingComplete')
        finish()
    }
    const cmd = (method, params = {}) => new Promise((resolve, reject) => {
      pending.set(++id, m => m.error ? reject(new Error(m.error.message)) : resolve(m.result))
      ws.send(JSON.stringify({ id, method, params }))
    })
    const evaluate = async (expression) => {
      const response = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (response.exceptionDetails)
        throw new Error(response.result.description)
      return response.result.value
    }
    const results = []
    for (const mode of ['grid', 'list']) {
      await cmd('Page.navigate', { url: new URL(`/test/perf/scroll.html?mode=${mode}`, base).href })
      await wait(300)
      while (!await evaluate(`location.search === '?mode=${mode}' && document.querySelectorAll('[data-topic-id]').length === 600`))
        await wait(100)
      await wait(2000)
      events = []
      const finished = new Promise((resolve) => { finish = resolve })
      await cmd('Tracing.start', { categories: 'benchmark,disabled-by-default-devtools.timeline.frame', transferMode: 'ReportEvents' })
      const run = await evaluate('runScroll()')
      await wait(150)
      await cmd('Tracing.end')
      await finished
      const frames = events.filter(e => e.name === 'DrawFrame').map(e => e.args.frameSeqId)
      const drops = events.filter(e => e.name === 'DroppedFrame')
      const reports = events.map(e => e.args.frame_reporter).filter(Boolean)
      const states = {}
      for (const report of reports)
        states[report.state] = (states[report.state] ?? 0) + 1
      const passed = run.mode === mode && run.visibility === 'visible' && run.distance === 2880
        && run.period < 17 && !run.missed && !drops.length && frames.length >= 360
        && frames.every((n, i) => !i || n === frames[i - 1] + 1)
        && states.STATE_PRESENTED_ALL >= 360 && !states.STATE_DROPPED && !states.STATE_PRESENTED_PARTIAL
        && !reports.some(r => r.has_missing_content)
      console.warn(mode, { passed, missed: run.missed, dropped: drops.length, states })
      if (!passed)
        process.exitCode = 1
      results.push({ passed, ...run, frames, drops, states, reports })
    }
    await writeFile('scroll-results.json', JSON.stringify(results, null, 2))
    ws.close()
  }
  finally {
    clearTimeout(timeout)
    browser.kill()
    if (browser.exitCode === null && browser.signalCode === null)
      await new Promise(resolve => browser.once('exit', resolve))
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
