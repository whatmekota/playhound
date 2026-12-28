/**
 * Looking up host names for the proxy's own requests, with DNS over HTTPS
 * (DoH) for networks whose resolver hides sites.
 *
 * Some networks answer for MEGA, the forum or a file host with nothing, or
 * with an address that goes nowhere: 0.0.0.0, 127.0.0.1, ::, or a private
 * address for a site on the internet (a "sinkhole"). The site then looks
 * offline although it is up. Three modes, from Settings → Network:
 *
 *   system    the system's resolver, as before
 *   fallback  the system's first; when it fails or answers with a sinkhole,
 *             ask DoH (the default)
 *   doh       DoH only
 *
 * DoH servers are addressed by IP (Cloudflare 1.1.1.1 and 1.0.0.1, Google
 * 8.8.8.8, Quad9 9.9.9.9), so asking them needs no DNS itself; their
 * certificates name those addresses. Answers are kept for their TTL.
 *
 * `lookup` has the shape of dns.lookup, for undici's `connect.lookup` and a
 * node:https agent's `lookup` (server/net.mjs). This computer and the local
 * network always use the system's resolver.
 */

import dns from 'node:dns'
import https from 'node:https'
import net from 'node:net'

/** @type {'system' | 'fallback' | 'doh'} */
let mode = 'fallback'

/** @typedef {{ address: string, family: 4 | 6 }} Address */

/** @type {Map<string, { list: Address[], until: number }>} */
const cache = new Map()

export const DNS_MODES = ['system', 'fallback', 'doh']

const dnsListeners = new Set()

export function setDnsMode(next) {
  if (!DNS_MODES.includes(next))
    throw new Error(`Unknown DNS mode: ${next}`)
  if (next === mode)
    return
  cache.clear()
  mode = next
  for (const fn of dnsListeners)
    fn(mode)
}

/** Called with the mode whenever it changes (the desktop app sets Chromium's resolver to match). */
export function onDnsChange(fn) {
  dnsListeners.add(fn)
}

export function dnsMode() {
  return mode
}

/** Forget every name DoH found (tests; a network change). */
export function clearDnsCache() {
  cache.clear()
}

/** The DoH servers, tried in turn: JSON answers (application/dns-json). */
export const DOH_SERVERS = [
  { name: 'Cloudflare', url: 'https://1.1.1.1/dns-query' },
  { name: 'Google', url: 'https://8.8.8.8/resolve' },
  { name: 'Quad9', url: 'https://9.9.9.9:5053/dns-query' },
  { name: 'Cloudflare', url: 'https://1.0.0.1/dns-query' },
]

/** How long one DoH server gets to answer. */
const DOH_TIMEOUT_MS = 4000

/** Names that only mean something on this computer or the local network. */
function localName(host) {
  const h = host.toLowerCase()
  return h === 'localhost' || /\.(?:localhost|local|lan|home|internal|corp|intranet)$/.test(h) || !h.includes('.')
}

/**
 * An address that goes nowhere useful for a site on the internet: none at
 * all, this computer, a private or link-local range, carrier-grade NAT.
 */
export function isSinkhole(address) {
  const a = String(address).toLowerCase()
  if (a === '::' || a === '::1' || a.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(a))
    return true
  const v4 = a.replace(/^::ffff:/, '').match(/^(\d+)\.(\d+)\.\d+\.\d+$/)
  if (!v4)
    return false
  const [x, y] = [Number(v4[1]), Number(v4[2])]
  return x === 0 || x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)
    || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127)
}

function osLookup(host, family) {
  return new Promise((resolve, reject) => {
    dns.lookup(host, { all: true, family: family || 0 }, (err, list) => {
      if (err)
        reject(err)
      else
        resolve(/** @type {Address[]} */ (list))
    })
  })
}

/** For tests: how the system's resolver is asked, and how DoH asks a server (resolving with its JSON answer). */
export const dohTransport = {
  system: osLookup,
  get(url) {
    return new Promise((resolve, reject) => {
      const req = https.get(url, { headers: { accept: 'application/dns-json' }, timeout: DOH_TIMEOUT_MS }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', c => (body += c))
        res.on('end', () => {
          if (res.statusCode !== 200)
            return reject(new Error(`DoH answered ${res.statusCode}`))
          try {
            resolve(JSON.parse(body))
          }
          catch {
            reject(new Error('DoH answered with something that is not JSON'))
          }
        })
      })
      req.on('timeout', () => req.destroy(new Error('DoH did not answer in time')))
      req.on('error', reject)
    })
  },
}

/** The system's resolver (dohTransport.system, so tests can stand in for it). */
function systemLookup(host, family) {
  return dohTransport.system(host, family)
}

/** One record type from the DoH servers, in turn until one answers. */
async function dohQuery(host, type) {
  let lastErr = null
  for (const server of DOH_SERVERS) {
    try {
      const answer = await dohTransport.get(`${server.url}?name=${encodeURIComponent(host)}&type=${type}`)
      // NXDOMAIN (3) is an answer: there is no such name.
      if (answer?.Status === 3)
        return { list: [], ttl: 60 }
      if (answer?.Status !== 0)
        throw new Error(`DoH status ${answer?.Status}`)
      const want = type === 'AAAA' ? 28 : 1
      const records = (answer.Answer ?? []).filter(r => r.type === want && typeof r.data === 'string')
      return {
        list: records.map(r => ({ address: r.data, family: type === 'AAAA' ? 6 : 4 })),
        ttl: Math.min(3600, Math.max(60, ...records.map(r => Number(r.TTL) || 0))),
      }
    }
    catch (err) {
      lastErr = err
    }
  }
  throw lastErr ?? new Error('No DoH server answered')
}

/** A name through DoH: IPv4, and IPv6 when it is asked for or there is no IPv4. */
export async function dohLookup(host, family = 0) {
  const key = `${host}|${family}`
  const hit = cache.get(key)
  if (hit && hit.until > Date.now())
    return hit.list
  let list = []
  let ttl = 300
  if (family !== 6) {
    const a = await dohQuery(host, 'A')
    list = a.list
    ttl = a.ttl
  }
  if (family === 6 || (family === 0 && !list.length)) {
    const aaaa = await dohQuery(host, 'AAAA')
    list = [...list, ...aaaa.list]
    ttl = Math.min(ttl, aaaa.ttl)
  }
  // A DoH server sinkholes too (Quad9 blocks malware hosts): that is no answer.
  list = list.filter(a => !isSinkhole(a.address))
  if (!list.length)
    throw Object.assign(new Error(`DNS over HTTPS found no address for ${host}`), { code: 'ENOTFOUND', hostname: host })
  cache.set(key, { list, until: Date.now() + ttl * 1000 })
  return list
}

/** Every address for a name, the way the mode says. */
export async function resolveHost(host, family = 0) {
  if (net.isIP(host) || localName(host) || mode === 'system')
    return systemLookup(host, family)
  if (mode === 'doh')
    return dohLookup(host, family)
  let list
  try {
    list = await systemLookup(host, family)
  }
  catch (err) {
    try {
      return await dohLookup(host, family)
    }
    catch {
      throw err
    }
  }
  if (!list.length || list.every(a => isSinkhole(a.address))) {
    try {
      return await dohLookup(host, family)
    }
    catch {
      // DoH unreachable as well: the system's answer is all there is.
    }
  }
  return list
}

/**
 * dns.lookup's shape: (hostname, options, callback). With `options.all`
 * the callback gets every address; else the first one and its family.
 */
export function lookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options
    options = {}
  }
  if (typeof options === 'number')
    options = { family: options }
  const family = options?.family === 6 ? 6 : options?.family === 4 ? 4 : 0
  resolveHost(hostname, family).then((found) => {
    const list = family ? found.filter(a => a.family === family) : found
    if (!list.length) {
      callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND', hostname }))
      return
    }
    if (options?.all)
      callback(null, list)
    else
      callback(null, list[0].address, list[0].family)
  }, err => callback(err))
}
