// @vitest-environment node
import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { Readable } from 'node:stream'
import { encrypt as megaEncrypt } from 'megajs'
import forge from 'node-forge'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { forgetStorageUrl, internals, megaRange, QuotaError, storageGet, waitText } from '../server/megaStorage.mjs'
import { noSniAgentFor, noSniOptions } from '../server/net.mjs'

const realGet = internals.get
const closers: (() => unknown)[] = []
afterEach(async () => {
  internals.get = realGet
  for (const c of closers.splice(0))
    await c()
  delete (noSniOptions as Record<string, unknown>).ca
  delete (noSniOptions as Record<string, unknown>).lookup
  // A request stopped before its connection was up leaves that connection with the agent: let go of it.
  noSniAgentFor(null).destroy()
})

/** A file as MEGA keeps it: its bytes encrypted with megajs (which works in place: on a copy), and the key a link carries. */
async function megaFile(plain: Buffer) {
  const enc = megaEncrypt(crypto.randomBytes(24))
  const parts: Buffer[] = []
  enc.on('data', (c: Buffer) => parts.push(c))
  const done = new Promise(resolve => enc.on('end', resolve))
  enc.end(Buffer.from(plain))
  await done
  return { cipher: Buffer.concat(parts), key: enc.key as Buffer }
}

/** An answer of the storage server, as a Node response would be: its own bytes (decrypting works in place). */
function answer(status: number, body: Buffer = Buffer.alloc(0), headers: Record<string, string> = {}) {
  const r = Readable.from(body.length ? [Buffer.from(body)] : []) as Readable & { statusCode: number, headers: Record<string, string> }
  r.statusCode = status
  r.headers = headers
  return r
}

async function read(s: NodeJS.ReadableStream) {
  const parts: Buffer[] = []
  for await (const c of s)
    parts.push(c as Buffer)
  return Buffer.concat(parts)
}

describe('a MEGA file from its storage server', () => {
  it('decrypts any range, from inside a block too, asking for it in one request', async () => {
    const plain = crypto.randomBytes(300_000)
    const { cipher, key } = await megaFile(plain)
    const file = { key, nodeId: `n${Math.random()}`, size: plain.length }
    const gets: string[] = []
    let asks = 0
    const api = { request: (_req: unknown, cb: (e: unknown, r: unknown) => void) => { asks++; cb(null, { g: 'https://gfs1.userstorage.mega.co.nz/dl/abc', s: plain.length }) } }
    internals.get = (async (url: string) => {
      gets.push(url)
      const [, a, b] = /\/(\d+)-(\d+)$/.exec(url)!
      return answer(206, cipher.subarray(Number(a), Number(b) + 1))
    }) as typeof internals.get
    for (const [start, end] of [[0, plain.length - 1], [100_003, 200_000], [17, 17], [299_990, 299_999]]) {
      const out = await read(await megaRange(file, { start, end, api, way: 'direct' }))
      expect(out.equals(plain.subarray(start, end + 1))).toBe(true)
    }
    // From the start of the 16-byte block each range is in, one request each; the address asked for once.
    expect(gets.map(u => u.replace(/^.*\//, ''))).toEqual(['0-299999', '100000-200000', '16-17', '299984-299999'])
    expect(asks).toBe(1)
  })

  it('is a QuotaError for a 509, with the seconds MEGA gives until it resets', async () => {
    const file = { key: crypto.randomBytes(32), nodeId: `n${Math.random()}` }
    const api = { request: (_r: unknown, cb: (e: unknown, r: unknown) => void) => cb(null, { g: 'https://gfs1.userstorage.mega.co.nz/dl/x' }) }
    internals.get = (async () => answer(509, Buffer.alloc(0), { 'x-mega-time-left': '9595' })) as typeof internals.get
    const err = await megaRange(file, { start: 0, end: 99, api }).catch(e => e)
    expect(err).toBeInstanceOf(QuotaError)
    expect(err.seconds).toBe(9595)
    expect(err.message).toBe('MEGA\'s free transfer quota is used up here: it resets in 2 h 40 min')
    // Without the header: no time known.
    internals.get = (async () => answer(509)) as typeof internals.get
    forgetStorageUrl(file, 'default')
    expect((await megaRange(file, { start: 0, end: 99, api }).catch(e => e)).seconds).toBeNull()
  })

  it('is a QuotaError when MEGA\'s API says EOVERQUOTA', async () => {
    const file = { key: crypto.randomBytes(32), nodeId: `n${Math.random()}` }
    const api = { request: (_r: unknown, cb: (e: unknown) => void) => cb(new Error('EOVERQUOTA (-17): Request over quota')) }
    expect(await megaRange(file, { start: 0, end: 9, api }).catch(e => e)).toBeInstanceOf(QuotaError)
  })

  it('asks for a fresh address once when the server no longer takes the old one, and says what a refusal was', async () => {
    const plain = crypto.randomBytes(1000)
    const { cipher, key } = await megaFile(plain)
    const file = { key, nodeId: `n${Math.random()}` }
    let n = 0
    const api = { request: (_r: unknown, cb: (e: unknown, r: unknown) => void) => cb(null, { g: `https://gfs1.userstorage.mega.co.nz/dl/${++n}` }) }
    internals.get = (async (url: string) => (url.includes('/dl/1/') ? answer(404) : answer(206, cipher))) as typeof internals.get
    expect((await read(await megaRange(file, { start: 0, end: 999, api }))).equals(plain)).toBe(true)
    expect(n).toBe(2)
    internals.get = (async () => answer(500)) as typeof internals.get
    forgetStorageUrl(file, 'default')
    expect((await megaRange(file, { start: 0, end: 9, api }).catch(e => e)).message).toBe('MEGA\'s storage server answered HTTP 500')
  })

  it('reads a wait as people do', () => {
    expect(waitText(40_000)).toBe('40 s')
    expect(waitText(12 * 60_000)).toBe('12 min')
    expect(waitText(3 * 3600_000)).toBe('3 h')
    expect(waitText(9595_000)).toBe('2 h 40 min')
  })
})

// ── The handshake without the name ───────────────────────────────────────────

/** A certificate authority of this test's own, and a certificate it signed for localhost and MEGA's storage servers. */
function certificates() {
  const pki = forge.pki
  const caKeys = pki.rsa.generateKeyPair(2048)
  const ca = pki.createCertificate()
  ca.publicKey = caKeys.publicKey
  ca.serialNumber = '01'
  ca.validity.notBefore = new Date(Date.now() - 86_400_000)
  ca.validity.notAfter = new Date(Date.now() + 86_400_000)
  ca.setSubject([{ name: 'commonName', value: 'test CA' }])
  ca.setIssuer([{ name: 'commonName', value: 'test CA' }])
  ca.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true }])
  ca.sign(caKeys.privateKey, forge.md.sha256.create())
  const keys = pki.rsa.generateKeyPair(2048)
  const cert = pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '02'
  cert.validity.notBefore = ca.validity.notBefore
  cert.validity.notAfter = ca.validity.notAfter
  cert.setSubject([{ name: 'commonName', value: '*.userstorage.mega.co.nz' }])
  cert.setIssuer(ca.subject.attributes)
  cert.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: '*.userstorage.mega.co.nz' }, { type: 2, value: 'localhost' }] }])
  cert.sign(caKeys.privateKey, forge.md.sha256.create())
  return { ca: pki.certificateToPem(ca), cert: pki.certificateToPem(cert), key: pki.privateKeyToPem(keys.privateKey) }
}

/** An HTTPS server that notes the name each handshake gave (false: none). */
async function tlsServer(c: ReturnType<typeof certificates>) {
  const names: (string | false)[] = []
  const server = https.createServer({ cert: c.cert, key: c.key }, (req, res) => {
    names.push((req.socket as import('node:tls').TLSSocket).servername)
    res.end('ok')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  closers.push(() => new Promise(resolve => server.close(resolve)))
  server.unref()
  return { port: (server.address() as AddressInfo).port, names }
}

describe('the storage server asked without its name in the handshake', () => {
  const c = certificates()
  // "localhost" is ::1 alone on some computers; these servers listen on 127.0.0.1.
  beforeEach(() => {
    Object.assign(noSniOptions, { lookup: (_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) => (o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) })
  })

  it('sends no name, and still checks the certificate against the host asked for', async () => {
    const t = await tlsServer(c)
    ;(noSniOptions as Record<string, unknown>).ca = c.ca
    const res = await storageGet(`https://localhost:${t.port}/dl/x`)
    expect(res.statusCode).toBe(200)
    res.resume()
    expect(t.names).toEqual([false])
    // An address the certificate is not for is refused, name or not.
    await expect(storageGet(`https://127.0.0.1:${t.port}/dl/x`)).rejects.toThrow(/IP: 127\.0\.0\.1 is not in the cert's list|altnames/i)
  })

  it('goes through a route\'s proxy the same way, the name kept out of the handshake inside the tunnel', async () => {
    const t = await tlsServer(c)
    ;(noSniOptions as Record<string, unknown>).ca = c.ca
    const targets: string[] = []
    const proxy = http.createServer()
    proxy.on('connect', (req, client: import('node:net').Socket, head) => {
      targets.push(req.url ?? '')
      const up = net.connect(t.port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        up.write(head)
        up.pipe(client)
        client.pipe(up)
      })
      up.on('error', () => client.destroy())
      client.on('error', () => up.destroy())
    })
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
    proxy.unref()
    closers.push(() => new Promise(resolve => proxy.close(resolve)))
    const via = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    const res = await storageGet('https://gfs262n322.userstorage.mega.co.nz/dl/x', { proxy: via })
    expect(res.statusCode).toBe(200)
    res.resume()
    expect(targets).toEqual(['gfs262n322.userstorage.mega.co.nz:443'])
    expect(t.names).toEqual([false])
    noSniAgentFor(via).destroy()
  })

  it('gives up on a server that does not answer, saying which', async () => {
    // Takes the connection, never answers.
    const open = new Set<import('node:net').Socket>()
    const silent = net.createServer((s) => {
      open.add(s)
      s.on('error', () => {})
    })
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve))
    silent.unref()
    closers.push(() => new Promise((resolve) => {
      for (const s of open)
        s.destroy()
      silent.close(resolve)
    }))
    const port = (silent.address() as AddressInfo).port
    await expect(storageGet(`https://localhost:${port}/dl/x`, { answerMs: 1000 })).rejects.toThrow('MEGA\'s storage server localhost did not answer in 1 s')
    const ctl = new AbortController()
    const p = storageGet(`https://localhost:${port}/dl/x`, { signal: ctl.signal })
    ctl.abort()
    await expect(p).rejects.toThrow(/aborted/)
  })
}, 30_000)
