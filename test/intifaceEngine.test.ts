// @vitest-environment node
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assetSuffix, cleanOptions, engineArgs, install, internals, parseVersion, pickRelease, readable, setBinDir, start, status, stop } from '../server/intiface.mjs'

const BIN = process.platform === 'win32' ? 'intiface-engine.exe' : 'intiface-engine'
const real = { ...internals }
const suffix = assetSuffix()

/** A zip with stored entries, as the engine's releases are read here. */
function zipOf(files: [string, string][]) {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, content] of files) {
    const data = Buffer.from(content)
    const nameBuf = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034B50, 0)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014B50, 0)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(data.length, 24)
    c.writeUInt16LE(nameBuf.length, 28)
    c.writeUInt32LE(offset, 42)
    central.push(c, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054B50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}

const asset = (version: string, sfx: string, extra: object = {}) => ({ name: `intiface-engine-v${version}-${sfx}.zip`, size: 10, browser_download_url: `https://github.com/buttplugio/buttplug/releases/download/intiface-engine-${version}/${sfx}.zip`, ...extra })

/** A port nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => resolve(p))
    })
  })
}

describe('intiface engine helpers', () => {
  it('names the build for each system, x64 for Windows on ARM, and none where there is no build', () => {
    expect(assetSuffix('win32', 'x64')).toBe('win-x64')
    expect(assetSuffix('win32', 'arm64')).toBe('win-x64')
    expect(assetSuffix('darwin', 'arm64')).toBe('macos-arm64')
    expect(assetSuffix('darwin', 'x64')).toBeNull()
    expect(assetSuffix('linux', 'x64')).toBe('linux-x64')
    expect(assetSuffix('linux', 'arm64')).toBe('linux-arm64')
    expect(assetSuffix('linux', 'ia32')).toBeNull()
  })

  it('picks the newest engine release among the library releases, skipping prereleases and engines too old for the client', () => {
    const releases = [
      { tag_name: 'buttplug-11.0.1', assets: [{ name: 'buttplug.zip' }] },
      { tag_name: 'intiface-engine-6.0.0', prerelease: true, assets: [asset('6.0.0', 'win-x64')] },
      { tag_name: 'intiface-engine-5.0.2', assets: [asset('5.0.2', 'win-x64')] },
      { tag_name: 'intiface-engine-5.0.10', assets: [asset('5.0.10', 'win-x64'), asset('5.0.10', 'linux-x64')] },
      { tag_name: 'intiface-engine-4.0.2', assets: [asset('4.0.2', 'win-x64')] },
      { tag_name: 'intiface-engine-3.9.9', assets: [asset('3.9.9', 'macos-arm64')] },
    ]
    expect(pickRelease(releases, 'win-x64')).toMatchObject({ version: '5.0.10', asset: { name: 'intiface-engine-v5.0.10-win-x64.zip' } })
    expect(pickRelease(releases, 'linux-x64')?.version).toBe('5.0.10')
    expect(pickRelease(releases, 'macos-arm64')).toBeNull()
    expect(pickRelease(null, 'win-x64')).toBeNull()
  })

  it('reads the version from either way of asking', () => {
    expect(parseVersion('5.0.4\n')).toBe('5.0.4')
    expect(parseVersion('Intiface CLI (Rust Edition) Version 5.0.4, Commit abc, Built 2026')).toBe('5.0.4')
    expect(parseVersion('nothing')).toBeNull()
  })

  it('turns the engine\'s log into one readable line', () => {
    const log = '\x1B[2m2026-12-26T17:00:00.123456Z\x1B[0m  INFO intiface_engine::engine: Starting\n2026-12-26T17:00:00.2Z ERROR intiface_engine::engine: Websocket server could not bind: Address in use\n'
    expect(readable(log)).toBe('Websocket server could not bind: Address in use')
  })

  it('asks the engine for the kinds of toys chosen, on 127.0.0.1 unless other devices may connect', () => {
    expect(cleanOptions({})).toEqual({ port: 12345, allInterfaces: false, bluetooth: true, serial: true, dongle: true, lovenseConnect: false, gamepad: false })
    expect(cleanOptions({ port: 80 }).port).toBe(12345)
    expect(engineArgs({}, 12345)).toEqual(['--websocket-port', '12345', '--server-name', 'playhound', '--use-bluetooth-le', '--use-serial', '--use-lovense-dongle-serial', '--use-lovense-dongle-hid'])
    expect(engineArgs({ bluetooth: false, serial: false, dongle: false, lovenseConnect: true, gamepad: true, allInterfaces: true }, 4000))
      .toEqual(['--websocket-port', '4000', '--server-name', 'playhound', '--websocket-use-all-interfaces', '--use-lovense-connect', '--use-sdl-gamepad'])
  })
})

describe('getting the engine', () => {
  let dir: string
  let bin: string

  function github(bytes: Uint8Array, digest: string | null = `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`) {
    const asked: string[] = []
    internals.fetch = (async (url: string) => {
      asked.push(url)
      if (url.includes('api.github.com')) {
        return new Response(JSON.stringify([
          { tag_name: 'buttplug-11.0.1', assets: [] },
          { tag_name: 'intiface-engine-5.0.4', assets: [asset('5.0.4', suffix ?? 'win-x64', { size: bytes.length, ...(digest ? { digest } : {}) })] },
        ]))
      }
      return new Response(bytes)
    }) as any
    return asked
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-intiface-install-'))
    bin = path.join(dir, 'bin')
    setBinDir(bin)
    internals.execFile = ((_bin: string, args: string[], _opts: unknown, done: (err: any, out: string, errOut: string) => void) =>
      setImmediate(() => args[0] === '--server-version' && _bin !== 'intiface-engine' ? done(null, '5.0.4\n', '') : done(new Error('no'), '', ''))) as any
  })

  afterEach(() => {
    Object.assign(internals, real)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  afterAll(() => setBinDir(path.join(os.homedir(), '.playhound', 'bin')))

  it.skipIf(!suffix)('downloads the newest engine for this system, checks GitHub\'s SHA-256, and keeps only the program', async () => {
    const asked = github(zipOf([['README.md', 'R'], [BIN, 'PROGRAM'], ['CHANGELOG.md', 'C']]))
    expect(await install()).toEqual({ version: '5.0.4' })
    expect(asked[0]).toContain('api.github.com/repos/buttplugio/buttplug/releases')
    expect(asked[1]).toBe(`https://github.com/buttplugio/buttplug/releases/download/intiface-engine-5.0.4/${suffix}.zip`)
    expect(fs.readFileSync(path.join(bin, 'intiface', BIN), 'utf8')).toBe('PROGRAM')
    expect(fs.readdirSync(path.join(bin, 'intiface'))).toEqual([BIN])
    expect(await status()).toMatchObject({ installed: true, installing: false, version: '5.0.4', running: false })
  })

  it.skipIf(!suffix)('refuses a download that does not match its checksum, or has none, and installs nothing', async () => {
    github(zipOf([[BIN, 'PROGRAM']]), `sha256:${'0'.repeat(64)}`)
    await expect(install()).rejects.toThrow('does not match the checksum')
    github(zipOf([[BIN, 'PROGRAM']]), null)
    await expect(install()).rejects.toThrow('no checksum')
    expect(fs.existsSync(path.join(bin, 'intiface', BIN))).toBe(false)
  })
})

describe('running the engine', () => {
  let dir: string
  let bin: string
  let started: string[][]
  let listeningOn: Set<number>
  let dieWith: string | null
  let killed: number[]

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-intiface-run-'))
    bin = path.join(dir, 'bin')
    setBinDir(bin)
    fs.mkdirSync(path.join(bin, 'intiface'), { recursive: true })
    fs.writeFileSync(path.join(bin, 'intiface', BIN), 'PROGRAM')
    started = []
    listeningOn = new Set()
    dieWith = null
    killed = []
    internals.execFile = ((file: string, args: string[], _opts: unknown, done: (err: any, out: string, errOut: string) => void) => setImmediate(() => {
      if (args[0] === '--server-version' && file !== 'intiface-engine')
        return done(null, '5.0.4', '')
      if (file === 'tasklist')
        return done(null, `"${BIN}","4242","Console","1","20,000 K"\n`, '')
      if (file === 'ps')
        return done(null, 'intiface-engine\n', '')
      done(new Error('no'), '', '')
    })) as any
    internals.spawn = ((_bin: string, args: string[]) => {
      started.push(args)
      const port = Number(args[args.indexOf('--websocket-port') + 1])
      const child = new EventEmitter() as any
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.exitCode = null
      child.signalCode = null
      child.pid = 9000 + started.length
      child.kill = () => {
        child.exitCode = 0
        listeningOn.delete(port)
        setImmediate(() => {
          child.emit('exit', 0)
          child.emit('close', 0)
        })
      }
      setImmediate(() => {
        if (dieWith) {
          child.stdout.write(dieWith)
          child.exitCode = 1
          setImmediate(() => {
            child.emit('exit', 1)
            child.emit('close', 1)
          })
        }
        else {
          listeningOn.add(port)
        }
      })
      return child
    }) as any
    internals.reachable = async (_host: string, port: number) => listeningOn.has(port)
    internals.kill = (pid: number) => {
      killed.push(pid)
      return true
    }
  })

  afterEach(async () => {
    await stop()
    Object.assign(internals, real)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  afterAll(() => setBinDir(path.join(os.homedir(), '.playhound', 'bin')))

  it('starts on the port asked for, says where, and only restarts when what it looks for changes', async () => {
    const port = await freePort()
    const st = await start({ port })
    expect(st).toMatchObject({ running: true, port, url: `ws://127.0.0.1:${port}`, portTaken: false, error: null })
    expect(started).toHaveLength(1)
    expect(started[0].slice(0, 2)).toEqual(['--websocket-port', String(port)])
    expect(fs.readFileSync(path.join(dir, 'intiface-engine.pid'), 'utf8')).toBe('9001')

    await start({ port })
    expect(started).toHaveLength(1)
    await start({ port, gamepad: true })
    expect(started).toHaveLength(2)
    expect(started[1]).toContain('--use-sdl-gamepad')

    await stop()
    expect((await status()).running).toBe(false)
    expect(fs.existsSync(path.join(dir, 'intiface-engine.pid'))).toBe(false)
  })

  it('moves to the next port when something already answers on the usual one (Intiface Central)', async () => {
    const port = await freePort()
    listeningOn.add(port)
    const st = await start({ port })
    expect(st.port).not.toBe(port)
    expect(st.portTaken).toBe(true)
  })

  it('says so when it is not downloaded, and downloads it first only when asked', async () => {
    fs.rmSync(path.join(bin, 'intiface'), { recursive: true, force: true })
    await expect(start({})).rejects.toMatchObject({ code: 'needs-engine' })
    expect(started).toHaveLength(0)
  })

  it('reports why the engine stopped at once, in words', async () => {
    dieWith = '2026-12-26T17:00:00Z ERROR intiface_engine: Bluetooth adapter failed to start\n'
    await expect(start({ port: await freePort() })).rejects.toMatchObject({ code: 'engine-start', message: 'Intiface Engine did not start: Bluetooth adapter failed to start' })
    expect((await status()).running).toBe(false)
  })

  it('stops an engine an earlier run left behind before starting its own', async () => {
    fs.writeFileSync(path.join(dir, 'intiface-engine.pid'), '4242')
    await start({ port: await freePort() })
    expect(killed).toEqual([4242])
  })
})
