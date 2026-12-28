// @vitest-environment node
import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fetchThrough, KEEP_ALIVE } from '../server/net.mjs'

// A host that serves byte ranges of a 1 MB file, and counts the connections made to it.
let server: http.Server
let base = ''
let connections = 0
const body = Buffer.alloc(1024 * 1024, 7)

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '')
    const start = m ? Number(m[1]) : 0
    const end = m ? Number(m[2]) : body.length - 1
    res.writeHead(m ? 206 : 200, { 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${body.length}` })
    res.end(body.subarray(start, end + 1))
  })
  // Idle connections stay open on the host's side for longer than the test waits.
  server.keepAliveTimeout = 60_000
  server.on('connection', () => connections++)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`
})

afterAll(() => new Promise<void>(r => server.close(() => r())))

async function piece(start: number, end: number) {
  const res = await fetchThrough(null, base, { headers: { Range: `bytes=${start}-${end}` } })
  expect(res.status).toBe(206)
  return (await res.arrayBuffer()).byteLength
}

describe('connections out are kept and reused', () => {
  it('is HTTP/1.1 and keeps an idle connection 30 s', () => {
    expect(KEEP_ALIVE.allowH2).toBe(false)
    expect(KEEP_ALIVE.keepAliveTimeout).toBe(30_000)
  })

  it('fetches piece after piece over the same connections, also after a pause longer than undici\'s own 4 s', async () => {
    connections = 0
    for (let i = 0; i < 12; i++)
      expect(await piece((i % 16) * 65536, (i % 16 + 1) * 65536 - 1)).toBe(65536)
    // undici may open a second while the first is handed back, never one per piece.
    const kept = connections
    expect(kept).toBeLessThanOrEqual(2)
    await new Promise(r => setTimeout(r, 4500))
    expect(await piece(0, 1023)).toBe(1024)
    expect(connections).toBe(kept)
  }, 15_000)
})
