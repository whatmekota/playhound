// @vitest-environment node
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply, assetName, buildConfig, install, internals, parseVersion, readable, setBinDir, status, stop, xrayDns } from '../server/xray.mjs'

const BIN = process.platform === 'win32' ? 'xray.exe' : 'xray'
const real = { ...internals }

/** A zip with stored entries, as Xray's releases are read here. */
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

const vless = { protocol: 'vless', settings: { address: '203.0.113.7', port: 443, id: 'x', encryption: 'none' }, streamSettings: { network: 'xhttp', security: 'tls' } }

describe('xray helpers', () => {
  it('names the release asset for each system, and none for one Xray has no build for', () => {
    expect(assetName('win32', 'x64')).toBe('Xray-windows-64.zip')
    expect(assetName('win32', 'arm64')).toBe('Xray-windows-arm64-v8a.zip')
    expect(assetName('darwin', 'arm64')).toBe('Xray-macos-arm64-v8a.zip')
    expect(assetName('linux', 'x64')).toBe('Xray-linux-64.zip')
    expect(assetName('linux', 'ppc64')).toBeNull()
    expect(assetName('aix', 'x64')).toBeNull()
  })

  it('reads its version and its complaints', () => {
    expect(parseVersion('Xray 25.10.15 (Xray, Penetrates Everything.) 0f5b5ee (go1.25.3 windows/amd64)')).toBe('25.10.15')
    expect(parseVersion('nope')).toBeNull()
    const dir = path.join(os.tmpdir(), 'playhound-xray-abc')
    expect(readable(`Xray 25.10.15\n2026/12/26 01:00:00 [Warning] core: Xray 25.10.15 started\nFailed to start: main: failed to load config files: [${dir}${path.sep}config.json] > infra/conf: unknown transport protocol: quantum`, dir))
      .toBe(`Failed to start: main: failed to load config files: [the config folder${path.sep}config.json] > infra/conf: unknown transport protocol: quantum`)
  })

  it('builds a config: an HTTP port per profile, routed to its outbound, direct first, DoH sent straight out', () => {
    const config = buildConfig({ profiles: [{ id: 'proxy2', outbound: vless }], ports: { proxy2: 20808 }, dns: 'https://1.1.1.1/dns-query' })
    expect(config).toEqual({
      log: { loglevel: 'warning' },
      inbounds: [{ tag: 'in:proxy2', listen: '127.0.0.1', port: 20808, protocol: 'http', settings: {} }],
      outbounds: [{ protocol: 'freedom', tag: 'direct' }, { ...vless, tag: 'proxy2' }],
      routing: { domainStrategy: 'AsIs', rules: [{ type: 'field', inboundTag: ['in:proxy2'], outboundTag: 'proxy2' }] },
      dns: { servers: ['https+local://1.1.1.1/dns-query', 'localhost'], queryStrategy: 'UseIPv4' },
    })
    expect(xrayDns('local')).toBeUndefined()
  })
})

describe('getting Xray', () => {
  let dir: string
  const name = assetName()
  const archive = () => zipOf([['LICENSE', 'L'], [BIN, 'PROGRAM'], ['geoip.dat', 'G']])

  function github(bytes: Uint8Array, dgst?: string) {
    const asked: string[] = []
    internals.fetch = (async (url: string) => {
      asked.push(url)
      if (url.includes('api.github.com')) {
        return new Response(JSON.stringify({
          tag_name: 'v25.10.15',
          assets: [
            { name: `${name}`, size: bytes.length, browser_download_url: 'https://github.com/XTLS/Xray-core/releases/download/v25.10.15/zip' },
            { name: `${name}.dgst`, size: 1, browser_download_url: 'https://github.com/XTLS/Xray-core/releases/download/v25.10.15/dgst' },
          ],
        }))
      }
      if (url.endsWith('/dgst'))
        return new Response(dgst ?? `MD5= 00\nSHA1= 00\nSHA2-256= ${crypto.createHash('sha256').update(bytes).digest('hex')}\nSHA2-512= 00\n`)
      return new Response(bytes)
    }) as any
    return asked
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-xray-install-'))
    setBinDir(dir)
    internals.execFile = ((_bin: string, args: string[], _opts: unknown, done: (err: any, out: string, errOut: string) => void) =>
      setImmediate(() => args[0] === 'version' ? done(null, 'Xray 25.10.15 (Xray, Penetrates Everything.)', '') : done(new Error('no'), '', ''))) as any
  })

  afterEach(() => {
    Object.assign(internals, real)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  afterAll(() => setBinDir(path.join(os.homedir(), '.playhound', 'bin')))

  it.skipIf(!name)('downloads the build for this system, checks it against the release\'s .dgst, and keeps only the program', async () => {
    const asked = github(archive())
    expect(await install()).toEqual({ version: '25.10.15' })
    expect(asked).toEqual([
      'https://api.github.com/repos/XTLS/Xray-core/releases/latest',
      'https://github.com/XTLS/Xray-core/releases/download/v25.10.15/zip',
      'https://github.com/XTLS/Xray-core/releases/download/v25.10.15/dgst',
    ])
    expect(fs.readFileSync(path.join(dir, 'xray', BIN), 'utf8')).toBe('PROGRAM')
    expect(fs.readdirSync(path.join(dir, 'xray'))).toEqual([BIN])
    expect((await status()).installed).toBe(true)
  })

  it.skipIf(!name)('refuses a download that does not match its checksum, and installs nothing', async () => {
    github(archive(), `SHA2-256= ${'0'.repeat(64)}\n`)
    await expect(install()).rejects.toMatchObject({ message: 'The Xray download does not match the checksum its release gives; try again' })
    expect(fs.existsSync(path.join(dir, 'xray', BIN))).toBe(false)
  })

  it('says so when GitHub does not answer', async () => {
    internals.fetch = (async () => new Response('rate limited', { status: 403 })) as any
    await expect(install()).rejects.toMatchObject({ message: name ? 'GitHub answered 403 when asked for the latest Xray' : `Xray has no build for this system (${process.platform} ${process.arch})` })
  })
})

describe('running Xray', () => {
  let dir: string
  let started: string[][]
  let refuse: string | null

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-xray-run-'))
    setBinDir(dir)
    fs.mkdirSync(path.join(dir, 'xray'))
    fs.writeFileSync(path.join(dir, 'xray', BIN), 'PROGRAM')
    started = []
    refuse = null
    internals.execFile = ((_bin: string, args: string[], _opts: unknown, done: (err: any, out: string, errOut: string) => void) => setImmediate(() => {
      if (args[0] === 'version')
        return done(null, 'Xray 25.10.15', '')
      if (args.includes('-test'))
        return refuse ? done(new Error('exit 23'), `Failed to start: ${refuse}`, '') : done(null, 'Configuration OK.', '')
      done(new Error('no'), '', '')
    })) as any
    internals.spawn = ((_bin: string, args: string[]) => {
      started.push(args)
      const child = new EventEmitter() as any
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.exitCode = null
      child.signalCode = null
      child.kill = () => {
        child.exitCode = 0
        setImmediate(() => {
          child.emit('exit', 0)
          child.emit('close', 0)
        })
      }
      return child
    }) as any
    internals.reachable = async () => true
  })

  afterEach(async () => {
    await stop()
    Object.assign(internals, real)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  afterAll(() => setBinDir(path.join(os.homedir(), '.playhound', 'bin')))

  it('runs every profile behind a local HTTP proxy, and only restarts when they change', async () => {
    const urls = await apply([{ id: 'proxy2', outbound: vless }])
    expect(Object.keys(urls)).toEqual(['proxy2'])
    expect(urls.proxy2).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(started).toHaveLength(1)
    expect(started[0].slice(0, 2)).toEqual(['run', '-c'])
    expect(await apply([{ id: 'proxy2', outbound: vless }])).toEqual(urls)
    expect(started).toHaveLength(1)
    expect((await status()).running).toBe(true)
    expect(await apply([])).toEqual({})
    expect((await status()).running).toBe(false)
  })

  it('says why when Xray refuses a profile, and starts nothing', async () => {
    refuse = 'infra/conf: unknown transport protocol: quantum'
    await expect(apply([{ id: 'p', outbound: vless }])).rejects.toMatchObject({ code: 'xray-config', message: 'Xray refused the profiles: Failed to start: infra/conf: unknown transport protocol: quantum' })
    expect(started).toEqual([])
  })

  it('refuses a profile that is not an Xray outbound', async () => {
    await expect(apply([{ id: 'p', outbound: { type: 'vless' } }])).rejects.toThrow(/no Xray outbound/)
  })
})
