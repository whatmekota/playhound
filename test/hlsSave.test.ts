import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// No ffmpeg runs: spawn hands back a stand-in the test drives. The proxy itself is real, on localhost.
const ff = vi.hoisted(() => ({ there: true, runs: [] as any[], playlist: '', body: '' }))
vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const execFile = (_bin: string, _args: string[], _opts: unknown, done: (err: Error | null, out: string, errOut: string) => void) =>
    done(ff.there ? null : new Error('ENOENT'), 'ffmpeg version 7.0 libx264', '')
  const spawn = (bin: string, args: string[]) => {
    const proc: any = Object.assign(new EventEmitter(), { bin, args, out: args.at(-1), stdout: new PassThrough(), stderr: new PassThrough(), killed: false })
    proc.kill = () => {
      proc.killed = true
      setImmediate(() => proc.emit('close', null))
    }
    ff.runs.push(proc)
    return proc
  }
  return { execFile, spawn, default: { execFile, spawn } }
})
vi.mock('../server/hosts.mjs', () => ({
  resolve: async () => ({
    host: 'x',
    label: 'X',
    items: [{ title: 't', size: null, sources: [
      { label: '720p', height: 720, kind: 'hls', target: { type: 'hls', url: ff.playlist, headers: {}, name: 'x.mp4' } },
      { label: '360p', height: 360, kind: 'file', target: { type: 'http', url: ff.playlist, headers: {}, name: 'x.mp4' } },
    ] }],
  }),
}))

let host: http.Server
let proxy: http.Server
let base = ''
const origin = { Origin: 'http://localhost:6969' }
const listen = (s: http.Server) => new Promise<number>(resolve => s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)))
const settle = () => new Promise(resolve => setTimeout(resolve, 30))
const app = () => import('../desktop/ffmpeg.mjs' as string)

beforeEach(async () => {
  vi.resetModules()
  ff.there = true
  ff.runs.length = 0
  ff.body = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg-1.ts?sig=a.b\n#EXT-X-ENDLIST'
  // No copy of the app's own, whatever this PC has.
  ;(await app()).setBinDir('no-such-folder')
  host = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
    res.end(ff.body)
  })
  ff.playlist = `http://127.0.0.1:${await listen(host)}/v/index.m3u8`
  const { handleProxy } = await import('../es-proxy.mjs' as string)
  proxy = http.createServer(handleProxy)
  base = `http://127.0.0.1:${await listen(proxy)}`
})
afterEach(() => {
  host.close()
  proxy.close()
})

async function sources(): Promise<any[]> {
  const res = await fetch(`${base}/resolve?url=https://example.invalid/`, { headers: origin })
  return (await res.json()).items[0].sources
}
/** The proxy names itself by its usual port; the test's listens elsewhere. */
const here = (url: string) => url.replace('http://localhost:7071', base)
const status = async (save: string) => (await fetch(save, { headers: origin })).json()

describe('saving an HLS source', () => {
  it('is offered for an HLS source only where ffmpeg is', async () => {
    ff.there = false
    expect((await sources()).map(s => s.save)).toEqual([undefined, undefined])
    ff.there = true
    ;(await app()).setBinDir('no-such-folder')
    const [hls, file] = await sources()
    expect(hls.save).toBe(`${hls.url}/save`)
    expect(file.save).toBeUndefined()
  })

  it('an HLS source can be saved', async () => {
    const [hls] = await sources()
    const save = here(hls.save)
    expect(await status(save)).toMatchObject({ state: 'working', bytes: 0 })
    const [run] = ff.runs
    expect(run.args).toContain(here(hls.url).replace('localhost', '127.0.0.1'))
    expect(run.args.join(' ')).toContain('-c copy')
    run.stdout.write('total_size=10\nprogress=continue\n')
    expect(await status(save)).toMatchObject({ state: 'working', bytes: 10 })
    fs.writeFileSync(run.out, 'mp4 bytes')
    run.emit('close', 0)
    expect(await status(save)).toMatchObject({ state: 'ready' })
    expect(ff.runs).toHaveLength(1)
    const res = await fetch(`${save}/file`, { headers: origin })
    expect(res.headers.get('content-type')).toBe('video/mp4')
    expect(await res.text()).toBe('mp4 bytes')
    await settle()
    expect(fs.existsSync(run.out)).toBe(false)
  })

  it('ffmpeg is held to playlists and the protocols the proxy needs', async () => {
    await status(here((await sources())[0].save))
    const { args } = ff.runs[0]
    expect(args.slice(args.indexOf('-i') - 4, args.indexOf('-i'))).toEqual(['-protocol_whitelist', 'http,tcp,crypto,data', '-f', 'hls'])
  })

  it('the copy of ffmpeg the app fetched is the one used', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-bin-'))
    const own = path.join(dir, 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
    fs.mkdirSync(path.dirname(own))
    fs.writeFileSync(own, '')
    ;(await app()).setBinDir(dir)
    await status(here((await sources())[0].save))
    expect(ff.runs[0].bin).toBe(own)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('an error says neither where the temporary file is nor the stream\'s key', async () => {
    const [hls] = await sources()
    const save = here(hls.save)
    await status(save)
    const [run] = ff.runs
    run.stderr.write(`${run.out}: could not write ${run.args[run.args.indexOf('-i') + 1]}\n`)
    await settle()
    run.emit('close', 1)
    const { error } = await status(save)
    expect(error).toContain('could not write')
    expect(error).not.toContain(os.tmpdir())
    expect(error).not.toContain(hls.url.split('/media/')[1])
  })

  it('videos an earlier run left behind are removed, and nothing else', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-sweep-'))
    for (const name of ['playhound-save-abc_1-2.mp4', 'holiday.mp4'])
      fs.writeFileSync(path.join(dir, name), 'x')
    const { sweepSaved } = await import('../server/save.mjs' as string)
    sweepSaved(dir)
    expect(fs.readdirSync(dir)).toEqual(['holiday.mp4'])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('a playlist address written without quotes goes through the proxy too', async () => {
    ff.body = '#EXTM3U\r#EXT-X-KEY:METHOD=AES-128,URI=http://elsewhere.invalid/k,IV=0x1\n#EXTINF:4,\nseg-1.ts'
    const [hls] = await sources()
    const text = await (await fetch(here(hls.url))).text()
    expect(text).not.toContain('=http://elsewhere.invalid')
    expect(text).toMatch(/URI="\/media\/[\w-]+\/seg\?u=http%3A%2F%2Felsewhere\.invalid%2Fk",IV=0x1/)
  })

  it('cancel stops ffmpeg and removes the file', async () => {
    const save = here((await sources())[0].save)
    await status(save)
    const [run] = ff.runs
    fs.writeFileSync(run.out, 'half')
    expect((await fetch(save, { method: 'DELETE', headers: origin })).status).toBe(204)
    await settle()
    expect(run.killed).toBe(true)
    expect(fs.existsSync(run.out)).toBe(false)
  })

  it('a failed save says ffmpeg\'s last line and leaves nothing behind', async () => {
    const save = here((await sources())[0].save)
    await status(save)
    const [run] = ff.runs
    fs.writeFileSync(run.out, 'half')
    run.stderr.write('first line\nServer returned 403 Forbidden\n')
    await settle()
    run.emit('close', 1)
    expect(await status(save)).toMatchObject({ state: 'error', error: 'Server returned 403 Forbidden' })
    await settle()
    expect(fs.existsSync(run.out)).toBe(false)
  })

  it('the playlist\'s addresses keep their extension, which ffmpeg insists on', async () => {
    const [hls] = await sources()
    const lines = (await (await fetch(here(hls.url))).text()).split('\n')
    const segment = lines.find(l => l.startsWith('/media/'))!
    expect(segment).toMatch(/\/seg\/s\.ts\?u=.*&x=\.ts$/)
    expect(new URL(segment, base).searchParams.get('u')).toBe(ff.playlist.replace('index.m3u8', 'seg-1.ts?sig=a.b'))
    expect(lines.find(l => l.includes('URI='))).toContain('/seg?u=')
  })
})
