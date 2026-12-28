import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearDnsCache, dnsMode, dohTransport, isSinkhole, lookup, resolveHost, setDnsMode } from '../server/dns.mjs'

// Looking names up: the system's resolver, DNS over HTTPS where it fails or
// lies, or DoH only. Nothing here asks a real resolver.

const real = { ...dohTransport }
let system: (host: string) => Promise<{ address: string, family: 4 | 6 }[]>
let doh: Record<string, string[]>
let asked: string[]

beforeEach(() => {
  asked = []
  doh = {}
  system = async () => {
    throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
  }
  dohTransport.system = (host: string) => system(host)
  dohTransport.get = async (url: string) => {
    asked.push(url)
    const u = new URL(url)
    const name = u.searchParams.get('name')!
    const type = u.searchParams.get('type')
    const list = type === 'A' ? doh[name] : []
    if (!list)
      return { Status: 3 }
    return { Status: 0, Answer: list.map(data => ({ type: 1, data, TTL: 300 })) }
  }
  clearDnsCache()
})

afterEach(() => {
  Object.assign(dohTransport, real)
  setDnsMode('fallback')
  clearDnsCache()
})

describe('sinkholes', () => {
  it('knows the addresses a blocking resolver answers with', () => {
    for (const a of ['0.0.0.0', '127.0.0.1', '10.0.0.1', '172.16.5.5', '192.168.1.1', '169.254.1.1', '100.64.0.1', '::', '::1', 'fe80::1', 'fd00::1'])
      expect(isSinkhole(a), a).toBe(true)
    for (const a of ['31.216.144.5', '1.1.1.1', '172.32.0.1', '2606:4700::1111'])
      expect(isSinkhole(a), a).toBe(false)
  })
})

describe('system, then DoH', () => {
  it('uses the system\'s answer when it is a real one', async () => {
    system = async () => [{ address: '31.216.144.5', family: 4 }]
    expect(await resolveHost('g.api.mega.co.nz')).toEqual([{ address: '31.216.144.5', family: 4 }])
    expect(asked).toEqual([])
  })

  it('asks DoH when the system finds nothing', async () => {
    doh['mega.nz'] = ['31.216.148.11']
    expect(await resolveHost('mega.nz')).toEqual([{ address: '31.216.148.11', family: 4 }])
    expect(asked[0]).toMatch(/^https:\/\/1\.1\.1\.1\//)
  })

  it('asks DoH when the system answers with a sinkhole', async () => {
    system = async () => [{ address: '0.0.0.0', family: 4 }]
    doh['mega.nz'] = ['31.216.148.11']
    expect((await resolveHost('mega.nz'))[0].address).toBe('31.216.148.11')
  })

  it('keeps the system\'s error when DoH cannot be reached either', async () => {
    dohTransport.get = async () => {
      throw new Error('offline')
    }
    await expect(resolveHost('mega.nz')).rejects.toMatchObject({ code: 'ENOTFOUND' })
  })

  it('tries the next DoH server when one does not answer', async () => {
    let n = 0
    dohTransport.get = async (url: string) => {
      asked.push(url)
      if (n++ === 0)
        throw new Error('blocked')
      return { Status: 0, Answer: [{ type: 1, data: '31.216.148.11', TTL: 60 }] }
    }
    expect((await resolveHost('mega.nz'))[0].address).toBe('31.216.148.11')
    expect(asked[1]).toMatch(/8\.8\.8\.8/)
  })

  it('remembers a DoH answer for its time to live', async () => {
    doh['mega.nz'] = ['31.216.148.11']
    await resolveHost('mega.nz')
    await resolveHost('mega.nz')
    expect(asked).toHaveLength(1)
  })

  it('never sends local names or addresses to DoH', async () => {
    system = async (host: string) => [{ address: host === 'localhost' ? '127.0.0.1' : host, family: 4 }]
    await resolveHost('localhost')
    await resolveHost('192.168.1.20')
    await resolveHost('nas.local')
    expect(asked).toEqual([])
  })
})

describe('the other modes', () => {
  it('system only: never DoH', async () => {
    setDnsMode('system')
    doh['mega.nz'] = ['31.216.148.11']
    await expect(resolveHost('mega.nz')).rejects.toThrow()
    expect(asked).toEqual([])
  })

  it('doH only: never the system', async () => {
    setDnsMode('doh')
    let used = false
    system = async () => {
      used = true
      return [{ address: '1.2.3.4', family: 4 }]
    }
    doh['mega.nz'] = ['31.216.148.11']
    expect((await resolveHost('mega.nz'))[0].address).toBe('31.216.148.11')
    expect(used).toBe(false)
    expect(dnsMode()).toBe('doh')
  })

  it('a name DoH does not know is ENOTFOUND, and a sinkhole from DoH is no answer', async () => {
    setDnsMode('doh')
    await expect(resolveHost('nowhere.example')).rejects.toMatchObject({ code: 'ENOTFOUND' })
    doh['blocked.example'] = ['0.0.0.0']
    await expect(resolveHost('blocked.example')).rejects.toMatchObject({ code: 'ENOTFOUND' })
  })

  it('refuses a mode it does not know', () => {
    expect(() => setDnsMode('nope' as any)).toThrow()
  })
})

describe('lookup, as agents call it', () => {
  it('gives the first address, or all of them', async () => {
    doh['mega.nz'] = ['31.216.148.11', '31.216.148.12']
    const one = await new Promise(r => lookup('mega.nz', {}, (err: any, address: string, family: number) => r({ err, address, family })))
    expect(one).toEqual({ err: null, address: '31.216.148.11', family: 4 })
    const all = await new Promise(r => lookup('mega.nz', { all: true }, (_e: any, list: any) => r(list)))
    expect(all).toHaveLength(2)
  })
})
