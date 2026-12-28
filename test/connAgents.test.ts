// @vitest-environment node
import type { AddressInfo } from 'node:net'
import http from 'node:http'
import { fetch as undiciFetch } from 'undici'
import { afterEach, describe, expect, it } from 'vitest'
import { connAgentCount, connDispatcher } from '../server/net.mjs'

const closers: (() => unknown)[] = []
afterEach(async () => {
  for (const c of closers.splice(0))
    await c()
})

describe('a download connection\'s own connection to the host', () => {
  it('sends every piece of one download connection over one kept-alive connection, and another connection over its own', async () => {
    const sockets: Record<string, Set<number>> = {}
    const server = http.createServer((req, res) => {
      const who = req.url ?? ''
      ;(sockets[who] ??= new Set()).add(req.socket.remotePort ?? 0)
      res.end('piece')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    closers.push(() => new Promise(resolve => server.close(resolve)))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    const before = connAgentCount()
    const a = connDispatcher('job.0', null)
    expect(connDispatcher('job.0', null)).toBe(a)
    const b = connDispatcher('job.1', null)
    expect(b).not.toBe(a)
    // Each way is its own: the same connection through a proxy is another agent.
    expect(connDispatcher('job.0', 'http://127.0.0.1:9')).not.toBe(a)
    expect(connAgentCount()).toBe(before + 3)

    const get = async (d: any, who: string) => (await undiciFetch(`${base}/${who}`, { dispatcher: d })).text()
    for (let i = 0; i < 3; i++)
      await get(a, 'a')
    // Two asked at once on one download connection: the second waits its turn on that same connection.
    await Promise.all([get(a, 'a'), get(a, 'a'), get(b, 'b'), get(b, 'b')])
    expect(sockets['/a'].size).toBe(1)
    expect(sockets['/b'].size).toBe(1)
    expect([...sockets['/a']][0]).not.toBe([...sockets['/b']][0])
    await Promise.all([a.close(), b.close()])
  })
})
