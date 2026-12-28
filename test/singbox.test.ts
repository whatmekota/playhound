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
import zlib from 'node:zlib'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply, assetPattern, buildConfig, chooseDns, dnsSection, extract, install, internals, parseVersion, setBinDir, status, stop, untar, unzip, versionAtLeast, wireguardOutbound } from '../server/singbox.mjs'

const BIN = process.platform === 'win32' ? 'sing-box.exe' : 'sing-box'
const real = { ...internals }

// ─── Archives built here, in the shapes GitHub's releases come in ────────────

function tarOf(files: [string, string | Uint8Array, string?][]) {
  const blocks: Buffer[] = []
  for (const [name, content, type = '0'] of files) {
    const data = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content)
    const h = Buffer.alloc(512)
    h.write(name.slice(0, 100), 0)
    h.write('0000755\0', 100)
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    h.write(type, 156)
    h.write('ustar\0', 257)
    h.write('00', 263)
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return new Uint8Array(Buffer.concat(blocks))
}

function zipOf(files: [string, string | Uint8Array][]) {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  files.forEach(([name, content], i) => {
    const raw = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content)
    // The first stored, the rest deflated: both kinds are read.
    const method = i === 0 ? 0 : 8
    const data = method === 8 ? zlib.deflateRawSync(raw) : raw
    const nameBuf = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034B50, 0)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014B50, 0)
    c.writeUInt16LE(method, 10)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(raw.length, 24)
    c.writeUInt16LE(nameBuf.length, 28)
    c.writeUInt32LE(offset, 42)
    central.push(c, nameBuf)
    offset += 30 + nameBuf.length + data.length
  })
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054B50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}

describe('archives', () => {
  it('reads a tar: plain names, ustar prefixes, GNU long names and PAX paths', () => {
    const long = `${'d'.repeat(120)}/sing-box`
    const files = untar(tarOf([
      ['sing-box-1.12.4-linux-amd64/sing-box', 'BIN'],
      ['sing-box-1.12.4-linux-amd64/', '', '5'],
      ['././@LongLink', long, 'L'],
      ['ignored-short-name', 'LONG'],
      ['PaxHeader', `${`path=pax/libcronet.so`.length + 4} path=pax/libcronet.so\n`, 'x'],
      ['short', 'LIB'],
    ]))
    expect([...files.keys()]).toEqual(['sing-box-1.12.4-linux-amd64/sing-box', long, 'pax/libcronet.so'])
    expect(Buffer.from(files.get(long)!).toString()).toBe('LONG')
  })

  it('reads a zip, stored and deflated, only what it is asked for', () => {
    const files = unzip(zipOf([['a/LICENSE', 'L'], ['a/sing-box.exe', 'X'.repeat(5000)]]), n => n.endsWith('.exe'))
    expect([...files.keys()]).toEqual(['a/sing-box.exe'])
    expect(files.get('a/sing-box.exe')!.length).toBe(5000)
    expect(() => unzip(new Uint8Array(100))).toThrow(/not a zip/)
  })

  it('keeps the program and its libraries, by file name, from either kind', () => {
    const fromZip = extract('sing-box-1.12.4-windows-amd64.zip', zipOf([[`sing-box-1.12.4/${BIN}`, 'P'], ['sing-box-1.12.4/libcronet.dll', 'D'], ['sing-box-1.12.4/LICENSE', 'L']]))
    expect([...fromZip.keys()].sort()).toEqual([BIN, 'libcronet.dll'].sort())
    const fromTar = extract('sing-box-1.12.4-linux-amd64.tar.gz', new Uint8Array(zlib.gzipSync(tarOf([[`sing-box-1.12.4/${BIN}`, 'P'], ['sing-box-1.12.4/README.md', 'R']]))))
    expect([...fromTar.keys()]).toEqual([BIN])
    expect(() => extract('x.zip', zipOf([['LICENSE', 'L']]))).toThrow(/no program/)
  })
})

describe('versions and builds', () => {
  it('finds the release asset for each system sing-box builds for, and none for the rest', () => {
    expect(assetPattern('win32', 'x64')!.test('sing-box-1.12.4-windows-amd64.zip')).toBe(true)
    expect(assetPattern('win32', 'x64')!.test('sing-box-1.12.4-windows-amd64-legacy-windows-7.zip')).toBe(false)
    expect(assetPattern('darwin', 'arm64')!.test('sing-box-1.12.4-darwin-arm64.tar.gz')).toBe(true)
    expect(assetPattern('linux', 'arm')!.test('sing-box-1.12.4-linux-armv7.tar.gz')).toBe(true)
    expect(assetPattern('linux', 'x64')!.test('sing-box-1.12.4-linux-amd64-glibc.tar.gz')).toBe(false)
    expect(assetPattern('aix', 'x64')).toBeNull()
    expect(assetPattern('linux', 'mips')).toBeNull()
  })

  it('reads the version it prints, and compares versions', () => {
    expect(parseVersion('sing-box version 1.12.4\n\nEnvironment: go1.24.5 windows/amd64')).toBe('1.12.4')
    expect(parseVersion('sing-box version 1.13.0-beta.2')).toBe('1.13.0-beta.2')
    expect(parseVersion('nonsense')).toBeNull()
    expect(versionAtLeast('1.12.0', 1, 12)).toBe(true)
    expect(versionAtLeast('1.11.9', 1, 12)).toBe(false)
    expect(versionAtLeast('2.0.0', 1, 12)).toBe(true)
    expect(versionAtLeast(null, 1, 12)).toBe(true)
  })
})

describe('the config', () => {
  const profiles = [
    { id: 'p1', outbound: { type: 'vless', server: 'v.example.com', server_port: 443, uuid: 'u' } },
    { id: 'p2', outbound: { type: 'wireguard', address: ['10.0.0.2/32'], private_key: 'K', peers: [{ address: 'wg.example.com', port: 51820, public_key: 'P', allowed_ips: ['0.0.0.0/0', '::/0'], reserved: [1, 2, 3] }] } },
  ]
  const ports = { p1: 20001, p2: 20002 }

  it('gives each profile a mixed port on 127.0.0.1 routed to its own outbound, and DoH in 1.12\'s form', () => {
    const c = buildConfig({ profiles, ports, version: '1.12.4', dns: 'https://1.1.1.1/dns-query' })
    expect(c.log).toEqual({ level: 'warn', timestamp: false })
    expect(c.inbounds).toEqual([
      { type: 'mixed', tag: 'in:p1', listen: '127.0.0.1', listen_port: 20001 },
      { type: 'mixed', tag: 'in:p2', listen: '127.0.0.1', listen_port: 20002 },
    ])
    expect(c.outbounds).toEqual([
      { type: 'vless', server: 'v.example.com', server_port: 443, uuid: 'u', tag: 'p1' },
      { type: 'direct', tag: 'direct' },
    ])
    expect(c.endpoints).toEqual([{ ...profiles[1].outbound, tag: 'p2' }])
    expect(c.route).toEqual({
      rules: [{ inbound: ['in:p1'], outbound: 'p1' }, { inbound: ['in:p2'], outbound: 'p2' }],
      final: 'direct',
      default_domain_resolver: 'dns-doh',
    })
    expect(c.dns).toEqual({ servers: [{ type: 'https', tag: 'dns-doh', server: '1.1.1.1' }], final: 'dns-doh', strategy: 'prefer_ipv4' })
    // Nothing that touches the system's networking.
    expect(JSON.stringify(c)).not.toMatch(/"tun"|auto_route|hijack/)
  })

  it('writes DNS and WireGuard the way an older sing-box reads them', () => {
    const c = buildConfig({ profiles, ports, version: '1.10.7', dns: 'https://8.8.8.8/dns-query' })
    expect(c.dns).toEqual({ servers: [{ tag: 'dns-doh', address: 'https://8.8.8.8/dns-query' }], final: 'dns-doh', strategy: 'prefer_ipv4' })
    expect(c.route.default_domain_resolver).toBeUndefined()
    expect(c.endpoints).toBeUndefined()
    expect(c.outbounds[1]).toEqual({
      type: 'wireguard',
      tag: 'p2',
      private_key: 'K',
      local_address: ['10.0.0.2/32'],
      server: 'wg.example.com',
      server_port: 51820,
      peer_public_key: 'P',
      reserved: [1, 2, 3],
    })
  })

  it('finds a DoH resolver known by name through the system\'s resolver first', () => {
    expect(dnsSection('https://dns.google:8443/resolve', '1.12.0').dns.servers).toEqual([
      { type: 'local', tag: 'dns-bootstrap' },
      { type: 'https', tag: 'dns-doh', server: 'dns.google', server_port: 8443, path: '/resolve', domain_resolver: 'dns-bootstrap' },
    ])
    expect(dnsSection('https://dns.google/dns-query', '1.11.0').dns.servers).toEqual([
      { tag: 'dns-bootstrap', address: 'local' },
      { tag: 'dns-doh', address: 'https://dns.google/dns-query', address_resolver: 'dns-bootstrap' },
    ])
  })

  it('falls back to the system\'s resolver when told to', () => {
    expect(dnsSection('local', '1.12.0')).toEqual({ dns: { servers: [{ type: 'local', tag: 'dns-local' }], final: 'dns-local' }, route: { default_domain_resolver: 'dns-local' } })
    expect(dnsSection('local', '1.10.0').dns.servers).toEqual([{ tag: 'dns-local', address: 'local' }])
  })

  it('turns a multi-peer endpoint into an outbound with peers', () => {
    const out = wireguardOutbound({ type: 'wireguard', address: ['10.0.0.2/32'], private_key: 'K', peers: [{ address: 'a', port: 1, public_key: 'A' }, { address: 'b', port: 2, public_key: 'B', allowed_ips: ['10.1.0.0/16'] }] })
    expect(out.peers).toEqual([{ server: 'a', server_port: 1, public_key: 'A' }, { server: 'b', server_port: 2, public_key: 'B', allowed_ips: ['10.1.0.0/16'] }])
  })
})

describe('chooseDns', () => {
  afterEach(() => Object.assign(internals, real))

  it('takes the first resolver this network reaches, else the system\'s', async () => {
    const asked: string[] = []
    internals.reachable = async (host: string) => {
      asked.push(host)
      return host !== '1.1.1.1'
    }
    expect(await chooseDns()).toBe('https://8.8.8.8/dns-query')
    expect(asked.sort()).toEqual(['1.1.1.1', '8.8.8.8', '9.9.9.9'])
    internals.reachable = async () => false
    expect(await chooseDns()).toBe('local')
  })
})

// ─── Running it, with a stand-in sing-box ─────────────────────────────────────

describe('apply', () => {
  let dir: string
  const fake = { checkFails: '', dieAtStart: '', spawned: [] as any[], checks: 0 }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-singbox-test-'))
    fs.mkdirSync(path.join(dir, 'sing-box'))
    fs.writeFileSync(path.join(dir, 'sing-box', BIN), '')
    setBinDir(dir)
    Object.assign(fake, { checkFails: '', dieAtStart: '', spawned: [], checks: 0 })
    internals.execFile = ((bin: string, args: string[], _opts: unknown, done: (err: any, out: string, errOut: string) => void) => {
      if (bin === 'sing-box')
        return setImmediate(() => done(Object.assign(new Error('spawn sing-box ENOENT'), { code: 'ENOENT' }), '', ''))
      if (args[0] === 'version')
        return setImmediate(() => done(null, 'sing-box version 1.12.4\n\nEnvironment: go1.24.5', ''))
      if (args[0] === 'check') {
        fake.checks++
        const config = JSON.parse(fs.readFileSync(args[args.indexOf('-c') + 1], 'utf8'))
        expect(config.inbounds.length).toBeGreaterThan(0)
        return setImmediate(() => fake.checkFails ? done(Object.assign(new Error('exit status 1'), { code: 1 }), '', fake.checkFails) : done(null, '', ''))
      }
      setImmediate(() => done(new Error(`unexpected ${args.join(' ')}`), '', ''))
    }) as any
    internals.spawn = ((_bin: string, args: string[]) => {
      const configPath = args[args.indexOf('-c') + 1]
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      const child: any = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, config, configPath, servers: [] as net.Server[] })
      const end = (code: number) => {
        child.exitCode = code
        child.emit('exit', code)
        setImmediate(() => setImmediate(() => child.emit('close', code)))
      }
      if (fake.dieAtStart) {
        setImmediate(() => {
          child.stderr.write(fake.dieAtStart)
          end(1)
        })
      }
      else {
        for (const ib of config.inbounds) {
          // The caller hangs up first, so no port is left waiting to be reused.
          const s = net.createServer(() => {})
          s.listen(ib.listen_port, '127.0.0.1')
          child.servers.push(s)
        }
      }
      child.kill = () => {
        Promise.all(child.servers.map((s: net.Server) => new Promise(resolve => s.close(resolve)))).then(() => end(0))
        return true
      }
      fake.spawned.push(child)
      return child
    }) as any
  })

  afterEach(async () => {
    await stop()
    Object.assign(internals, real)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  afterAll(() => setBinDir(path.join(os.homedir(), '.playhound', 'bin')))

  const vless = (server: string) => ({ type: 'vless', server, server_port: 443, uuid: 'u' })

  it('runs every profile at once, each on its own port, and says where', async () => {
    const urls = await apply([{ id: 'a', outbound: vless('a.example.com') }, { id: 'b', outbound: vless('b.example.com') }], { dns: ['https://1.1.1.1/dns-query'] })
    expect(Object.keys(urls)).toEqual(['a', 'b'])
    for (const url of Object.values(urls))
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(new Set(Object.values(urls)).size).toBe(2)
    expect(fake.spawned).toHaveLength(1)
    const child = fake.spawned[0]
    expect(child.config.route.rules).toEqual([{ inbound: ['in:a'], outbound: 'a' }, { inbound: ['in:b'], outbound: 'b' }])
    // The config sits in a folder of its own in the temp folder, private where the system can say so.
    expect(path.basename(path.dirname(child.configPath))).toMatch(/^playhound-singbox-/)
    if (process.platform !== 'win32')
      expect(fs.statSync(child.configPath).mode & 0o077).toBe(0)
    const st = await status()
    expect(st).toMatchObject({ supported: true, installed: true, own: true, version: '1.12.4', running: true, error: null })
    expect(Object.keys(st.ports)).toEqual(['a', 'b'])
  })

  it('leaves it running when nothing changed, and restarts it, ports kept, when something did', async () => {
    const first = await apply([{ id: 'a', outbound: vless('a.example.com') }], { dns: ['https://1.1.1.1/dns-query'] })
    const again = await apply([{ id: 'a', outbound: vless('a.example.com') }], { dns: ['https://1.1.1.1/dns-query'] })
    expect(again).toEqual(first)
    expect(fake.spawned).toHaveLength(1)
    const oldDir = path.dirname(fake.spawned[0].configPath)
    const changed = await apply([{ id: 'a', outbound: vless('a.example.com') }, { id: 'c', outbound: vless('c.example.com') }], { dns: ['https://1.1.1.1/dns-query'] })
    expect(fake.spawned).toHaveLength(2)
    expect(fake.spawned[0].exitCode).toBe(0)
    expect(changed.a).toBe(first.a)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(fs.existsSync(oldDir)).toBe(false)
  })

  it('stops it for an empty list, and removes the config', async () => {
    await apply([{ id: 'a', outbound: vless('a.example.com') }], { dns: ['https://1.1.1.1/dns-query'] })
    const configDir = path.dirname(fake.spawned[0].configPath)
    expect(await apply([])).toEqual({})
    expect(fake.spawned[0].exitCode).toBe(0)
    expect((await status()).running).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(fs.existsSync(configDir)).toBe(false)
  })

  it('keeps what runs when sing-box refuses the new profiles, and says why without the config\'s path', async () => {
    await apply([{ id: 'a', outbound: vless('a.example.com') }], { dns: ['https://1.1.1.1/dns-query'] })
    fake.checkFails = `FATAL[0000] decode config at ${os.tmpdir()}${path.sep}playhound-singbox-x${path.sep}config.json: outbounds[0].uuid: invalid UUID`
    await expect(apply([{ id: 'b', outbound: vless('b.example.com') }], { dns: ['https://1.1.1.1/dns-query'] })).rejects.toMatchObject({ code: 'singbox-config' })
    const st = await status()
    expect(st.running).toBe(true)
    expect(Object.keys(st.ports)).toEqual(['a'])
    expect(st.error).toMatch(/^sing-box refused the profiles: decode config at the temp folder/)
    expect(st.error).toMatch(/invalid UUID$/)
  })

  it('says why sing-box would not start', async () => {
    fake.dieAtStart = 'WARN[0000] something minor\nFATAL[0000] start service: initialize outbound[0]: unknown transport type: xhttp\n'
    await expect(apply([{ id: 'a', outbound: vless('a.example.com') }], { dns: ['https://1.1.1.1/dns-query'] }))
      .rejects
      .toMatchObject({ code: 'singbox-start', message: 'sing-box did not start: start service: initialize outbound[0]: unknown transport type: xhttp' })
    expect((await status()).running).toBe(false)
  })

  it('says it needs sing-box when there is none', async () => {
    fs.rmSync(path.join(dir, 'sing-box'), { recursive: true, force: true })
    await expect(apply([{ id: 'a', outbound: vless('a.example.com') }])).rejects.toMatchObject({ code: 'needs-singbox' })
    expect(await status()).toMatchObject({ installed: false, running: false, path: null })
  })

  it('refuses profiles without an id or an outbound, or with the same id twice', async () => {
    await expect(apply([{ outbound: vless('a') } as any])).rejects.toMatchObject({ message: 'Profile 1 has no id' })
    await expect(apply([{ id: 'a', outbound: vless('a') }, { id: 'a', outbound: vless('b') }])).rejects.toMatchObject({ message: 'Two profiles have the id a' })
    await expect(apply([{ id: 'a' } as any])).rejects.toMatchObject({ message: 'Profile a has no outbound' })
  })
})

// ─── Installing, with a stand-in GitHub ───────────────────────────────────────

describe('install', () => {
  let dir: string
  const pattern = assetPattern()
  const osName = ({ win32: 'windows', darwin: 'darwin', linux: 'linux' } as Record<string, string>)[process.platform]
  const archName = ({ x64: 'amd64', arm64: 'arm64', ia32: '386', arm: 'armv7' } as Record<string, string>)[process.arch]
  const assetName = `sing-box-1.12.4-${osName}-${archName}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`
  const archive = () => process.platform === 'win32'
    ? zipOf([[`sing-box-1.12.4-${osName}-${archName}/${BIN}`, 'PROGRAM'], [`sing-box-1.12.4-${osName}-${archName}/LICENSE`, 'L']])
    : new Uint8Array(zlib.gzipSync(tarOf([[`sing-box-1.12.4-${osName}-${archName}/${BIN}`, 'PROGRAM']])))

  function github(bytes: Uint8Array, asset: Record<string, unknown> = {}) {
    const asked: string[] = []
    internals.fetch = (async (url: string) => {
      asked.push(url)
      if (url.includes('api.github.com')) {
        return new Response(JSON.stringify({
          tag_name: 'v1.12.4',
          assets: [
            { name: 'sing-box-1.12.4-android-arm64.apk', size: 1, browser_download_url: 'https://example.invalid/apk' },
            { name: assetName, size: bytes.length, digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`, browser_download_url: 'https://github.com/SagerNet/sing-box/releases/download/v1.12.4/x', ...asset },
          ],
        }))
      }
      return new Response(bytes)
    }) as any
    return asked
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-singbox-install-'))
    setBinDir(dir)
    internals.execFile = ((_bin: string, args: string[], _opts: unknown, done: (err: any, out: string, errOut: string) => void) =>
      setImmediate(() => args[0] === 'version' ? done(null, 'sing-box version 1.12.4', '') : done(new Error('no'), '', ''))) as any
  })

  afterEach(() => {
    Object.assign(internals, real)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  afterAll(() => setBinDir(path.join(os.homedir(), '.playhound', 'bin')))

  it.skipIf(!pattern)('downloads the build for this system, checks it, and puts the program in place', async () => {
    const bytes = archive()
    const asked = github(bytes)
    expect(await install()).toEqual({ version: '1.12.4' })
    expect(asked).toEqual(['https://api.github.com/repos/SagerNet/sing-box/releases/latest', 'https://github.com/SagerNet/sing-box/releases/download/v1.12.4/x'])
    expect(fs.readFileSync(path.join(dir, 'sing-box', BIN), 'utf8')).toBe('PROGRAM')
    expect(fs.existsSync(path.join(dir, 'sing-box', 'LICENSE'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'sing-box.download'))).toBe(false)
    if (process.platform !== 'win32')
      expect(fs.statSync(path.join(dir, 'sing-box', BIN)).mode & 0o111).toBeTruthy()
  })

  it.skipIf(!pattern)('refuses a download that does not match GitHub\'s checksum or size, and installs nothing', async () => {
    const bytes = archive()
    github(bytes, { digest: `sha256:${'0'.repeat(64)}` })
    await expect(install()).rejects.toMatchObject({ message: 'The sing-box download does not match the checksum GitHub gives for it; try again' })
    github(bytes, { size: bytes.length + 1 })
    await expect(install()).rejects.toMatchObject({ message: 'The sing-box download came out the wrong size; try again' })
    expect(fs.existsSync(path.join(dir, 'sing-box', BIN))).toBe(false)
  })

  it('says so when GitHub has no build for this system or does not answer', async () => {
    const unsupported = `sing-box has no build for this system (${process.platform} ${process.arch})`
    internals.fetch = (async () => new Response(JSON.stringify({ tag_name: 'v9', assets: [] }))) as any
    await expect(install()).rejects.toMatchObject({ message: pattern ? 'The latest sing-box (v9) has no build for this system' : unsupported })
    internals.fetch = (async () => new Response('rate limited', { status: 403 })) as any
    await expect(install()).rejects.toMatchObject({ message: pattern ? 'GitHub answered 403 when asked for the latest sing-box' : unsupported })
  })
})
