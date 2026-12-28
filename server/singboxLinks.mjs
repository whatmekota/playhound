/**
 * Proxy profiles for sing-box, from whatever people paste.
 *
 * Proxy providers hand out their servers in a handful of shapes, and this
 * turns each into a sing-box outbound (https://sing-box.sagernet.org):
 *
 *   share links       one per line: vless://, vmess:// (v2rayN's base64 JSON),
 *                     trojan://, ss:// (SIP002 and the older all-base64 form),
 *                     hysteria2:// and hy2://, hysteria://, tuic://,
 *                     wireguard:// and wg://, socks:// socks5:// socks4://,
 *                     http:// and https:// proxies
 *   a subscription    the same links, base64 encoded as one block (what a
 *                     provider's subscription address answers)
 *   sing-box JSON     one outbound, a list of them, or a whole config, whose
 *                     proxy outbounds (and WireGuard endpoints) are taken
 *
 * Nothing here throws on bad input: a line that can't be read goes to
 * `errors` with the reason, and the rest are still read. The reasons name the
 * kind of link and its server, never its password or key, because people
 * paste them into bug reports.
 *
 * An outbound comes back without a tag: whoever runs it names it (the
 * profile's id, in singbox.mjs). WireGuard comes back in sing-box's endpoint
 * form (1.11 and later); singbox.mjs turns it back into the older outbound
 * form for an older sing-box.
 *
 * Pure: no I/O. fetchSubscription() is handed the fetch to use.
 */

/**
 * Base64 in the standard alphabet, padding optional, as bytes. atob rather
 * than node:buffer, so the app's Settings page can read links too (it imports
 * this file); throws on anything that isn't base64.
 */
function base64Bytes(b64) {
  const bare = b64.replace(/=+$/, '')
  const bin = atob(bare.padEnd(Math.ceil(bare.length / 4) * 4, '='))
  return Uint8Array.from(bin, c => c.charCodeAt(0))
}

/** sing-box outbound types that carry traffic somewhere: what a profile can be. */
export const PROXY_TYPES = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria', 'hysteria2', 'tuic', 'wireguard', 'socks', 'http', 'ssh', 'anytls', 'naive'])
/** Outbound types a config holds besides its proxies: passed over without a word. */
const SKIP_TYPES = new Set(['direct', 'block', 'dns', 'selector', 'urltest'])
/** The browser fingerprints sing-box's uTLS knows. Anything else becomes chrome, which every server takes. */
const FINGERPRINTS = new Set(['chrome', 'firefox', 'edge', 'safari', '360', 'qq', 'ios', 'android', 'random', 'randomized'])
const VMESS_SECURITY = new Set(['auto', 'none', 'zero', 'aes-128-gcm', 'chacha20-poly1305', 'aes-128-ctr'])

/** A line that can't be read, and why, in words. */
class LinkError extends Error {}

/** percent-decoded, or as it is when it isn't valid percent-encoding. A + stays a +: keys and passwords hold them. */
function safeDecode(s) {
  try {
    return decodeURIComponent(s)
  }
  catch {
    return s
  }
}

/**
 * Base64, standard or URL-safe, padded or not, as UTF-8 text; null when it
 * isn't base64 or doesn't decode to text.
 */
export function decodeBase64(text) {
  const clean = String(text ?? '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!clean || !/^[A-Z\d+/]*={0,2}$/i.test(clean) || clean.replace(/=+$/, '').length % 4 === 1)
    return null
  const out = new TextDecoder().decode(base64Bytes(clean))
  // Bytes that aren't UTF-8 text come out as U+FFFD: a key, not a link.
  return out && !out.includes('�') ? out : null
}

/** A port number, or null for anything that isn't one. */
function toPort(s) {
  const n = Number(String(s ?? '').trim())
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null
}

/**
 * A share link taken apart by hand rather than by URL: the WHATWG parser
 * refuses some real links (a raw space in a name, a password with a /), and
 * turns + into a space in the query, which breaks keys.
 */
function splitLink(line) {
  const m = /^([a-z][\w+.-]*):\/\/(.*)$/is.exec(line)
  if (!m)
    return null
  let rest = m[2]
  let fragment = ''
  const hash = rest.indexOf('#')
  if (hash >= 0) {
    fragment = rest.slice(hash + 1)
    rest = rest.slice(0, hash)
  }
  let query = ''
  const qi = rest.indexOf('?')
  if (qi >= 0) {
    query = rest.slice(qi + 1)
    rest = rest.slice(0, qi)
  }
  // The user info ends at the last @ (a password may hold one); the server at the first / after it.
  const at = rest.lastIndexOf('@')
  const slash = rest.indexOf('/', at + 1)
  const authority = slash >= 0 ? rest.slice(0, slash) : rest
  const path = slash >= 0 ? rest.slice(slash) : ''
  const userinfo = at >= 0 ? authority.slice(0, at) : ''
  const { host, port } = splitHostPort(at >= 0 ? authority.slice(at + 1) : authority)
  return { scheme: m[1].toLowerCase(), userinfo, host, port, path, query: parseQuery(query), name: safeDecode(fragment).trim() }
}

/** `host:port`, `[v6]:port`, or a bare v6 address (more than one colon, no brackets: no port). */
function splitHostPort(hp) {
  if (hp.startsWith('[')) {
    const end = hp.indexOf(']')
    if (end < 0)
      return { host: hp, port: '' }
    return { host: hp.slice(1, end), port: hp.slice(end + 1).replace(/^:/, '') }
  }
  const i = hp.lastIndexOf(':')
  if (i < 0 || hp.indexOf(':') !== i)
    return { host: hp, port: '' }
  return { host: hp.slice(0, i), port: hp.slice(i + 1) }
}

/** A query as a map of lower-cased names to decoded values; the last of a repeated name wins. */
function parseQuery(q) {
  const out = new Map()
  for (const part of q.split('&')) {
    if (!part)
      continue
    const eq = part.indexOf('=')
    out.set(safeDecode(eq < 0 ? part : part.slice(0, eq)).toLowerCase(), eq < 0 ? '' : safeDecode(part.slice(eq + 1)))
  }
  return out
}

/** The first of these names that has a value (links spell the same thing several ways). */
function get(q, ...names) {
  for (const n of names) {
    const v = q.get(n.toLowerCase())
    if (v !== undefined && v !== '')
      return v
  }
  return undefined
}

const truthy = v => v !== undefined && /^(?:1|true|yes|on)$/i.test(String(v).trim())
const list = v => String(v ?? '').split(',').map(s => s.trim()).filter(Boolean)

/** The server and port every link needs, checked. */
function endpoint(link, defaultPort) {
  const server = safeDecode(link.host).trim()
  if (!server)
    throw new LinkError('it has no server address')
  const port = link.port === '' ? defaultPort : toPort(link.port)
  if (!port)
    throw new LinkError(`"${link.port}" is not a port`)
  return { server, server_port: port }
}

/**
 * TLS from a link's query. `on`: whether TLS is used at all (a link says it
 * with security=, trojan and the QUIC ones always use it).
 */
function tlsFrom(q, on, security = '') {
  if (!on)
    return undefined
  const tls = { enabled: true }
  const sni = get(q, 'sni', 'servername', 'peer')
  if (sni)
    tls.server_name = sni
  if (truthy(get(q, 'allowinsecure', 'insecure', 'allow_insecure', 'skip-cert-verify')))
    tls.insecure = true
  const alpn = list(get(q, 'alpn'))
  if (alpn.length)
    tls.alpn = alpn
  const fp = (get(q, 'fp', 'fingerprint') ?? '').toLowerCase()
  if (security === 'reality') {
    const publicKey = get(q, 'pbk', 'publickey', 'public_key')
    if (!publicKey)
      throw new LinkError('a REALITY link needs the server\'s public key (pbk)')
    tls.reality = { enabled: true, public_key: publicKey }
    const shortId = q.get('sid') ?? q.get('shortid')
    if (shortId)
      tls.reality.short_id = shortId
    // sing-box will not do REALITY without uTLS.
    tls.utls = { enabled: true, fingerprint: FINGERPRINTS.has(fp) ? fp : 'chrome' }
  }
  else if (fp && fp !== 'none') {
    tls.utls = { enabled: true, fingerprint: FINGERPRINTS.has(fp) ? fp : 'chrome' }
  }
  return tls
}

/**
 * A WebSocket transport. Xray writes early data into the path ("/ws?ed=2048");
 * sing-box wants it as two settings of their own.
 */
function wsTransport(host, rawPath, edParam) {
  const t = { type: 'ws' }
  let path = rawPath || '/'
  let ed = edParam
  const m = /^([^?]*)\?(.*)$/.exec(path)
  if (m) {
    const params = new URLSearchParams(m[2])
    if (params.has('ed')) {
      ed ??= params.get('ed')
      params.delete('ed')
    }
    const left = params.toString()
    path = left ? `${m[1]}?${left}` : m[1]
  }
  t.path = path || '/'
  if (host)
    t.headers = { Host: host }
  const early = Number(ed)
  if (Number.isInteger(early) && early > 0) {
    t.max_early_data = early
    t.early_data_header_name = 'Sec-WebSocket-Protocol'
  }
  return t
}

/** The transport a link names with type= (or vmess's net), or undefined for plain TCP. */
function transportFrom(type, { host, path, serviceName, headerType, ed }) {
  const kind = String(type || 'tcp').toLowerCase()
  switch (kind) {
    case 'tcp':
    case 'raw': {
      const header = String(headerType || 'none').toLowerCase()
      if (header !== 'none')
        throw new LinkError(`TCP with an ${header} header is not something sing-box can do`)
      return undefined
    }
    case 'ws':
    case 'websocket':
      return wsTransport(host, path, ed)
    case 'grpc':
      return { type: 'grpc', service_name: serviceName ?? '' }
    case 'http':
    case 'h2': {
      const t = { type: 'http' }
      const hosts = list(host)
      if (hosts.length)
        t.host = hosts
      if (path)
        t.path = path
      return t
    }
    case 'httpupgrade': {
      const t = { type: 'httpupgrade' }
      if (host)
        t.host = host
      if (path)
        t.path = path
      return t
    }
    case 'quic':
      return { type: 'quic' }
    default:
      throw new LinkError(`the ${kind} transport is not something sing-box can do`)
  }
}

/** The transport from a link's query (vless, trojan). */
function linkTransport(q) {
  const type = get(q, 'type', 'network', 'net')
  return transportFrom(type, {
    host: get(q, 'host'),
    path: get(q, 'path'),
    // gRPC's service name; some apps put it in path.
    serviceName: get(q, 'servicename', 'service_name') ?? (String(type).toLowerCase() === 'grpc' ? get(q, 'path') : undefined),
    headerType: get(q, 'headertype'),
    ed: get(q, 'ed'),
  })
}

/** Adds what is set, and leaves out what isn't, so outbounds stay as small as sing-box's own examples. */
function withOptional(out, extra) {
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined)
      out[k] = v
  }
  return out
}

// ─── One per kind of link ─────────────────────────────────────────────────────

function vless(link) {
  const uuid = safeDecode(link.userinfo).trim()
  if (!uuid)
    throw new LinkError('it has no user id')
  const q = link.query
  const encryption = (get(q, 'encryption') ?? 'none').toLowerCase()
  if (encryption !== 'none')
    throw new LinkError(`VLESS encryption "${encryption}" is not something sing-box can do`)
  const security = (get(q, 'security') ?? 'none').toLowerCase()
  const out = { type: 'vless', ...endpoint(link, 443), uuid }
  const flow = get(q, 'flow')
  if (flow) {
    // Xray's -udp443 variant is the same flow as far as a client is concerned.
    if (!/^xtls-rprx-vision(?:-udp443)?$/.test(flow))
      throw new LinkError(`the flow ${flow} is not something sing-box can do (only xtls-rprx-vision)`)
    out.flow = 'xtls-rprx-vision'
  }
  return withOptional(out, {
    packet_encoding: get(q, 'packetencoding', 'packet_encoding'),
    tls: tlsFrom(q, ['tls', 'reality', 'xtls'].includes(security), security),
    transport: linkTransport(q),
  })
}

function vmess(raw) {
  const hash = raw.indexOf('#')
  const body = hash >= 0 ? raw.slice(0, hash) : raw
  const fragment = hash >= 0 ? safeDecode(raw.slice(hash + 1)).trim() : ''
  const text = decodeBase64(body)
  let j
  try {
    j = text && JSON.parse(text)
  }
  catch {}
  if (!j || typeof j !== 'object')
    throw new LinkError('it is not in v2rayN\'s format (base64 JSON)')
  const server = String(j.add ?? '').trim()
  if (!server)
    throw new LinkError('it has no server address')
  const port = toPort(j.port)
  if (!port)
    throw new LinkError(`"${j.port}" is not a port`)
  if (!j.id)
    throw new LinkError('it has no user id')
  const security = String(j.scy || 'auto').toLowerCase()
  const out = {
    type: 'vmess',
    server,
    server_port: port,
    uuid: String(j.id),
    security: VMESS_SECURITY.has(security) ? security : 'auto',
    alter_id: Number(j.aid) || 0,
  }
  const host = String(j.host ?? '').trim()
  const path = String(j.path ?? '')
  const transport = transportFrom(j.net, { host, path, serviceName: path, headerType: j.type, ed: undefined })
  let tls
  if (String(j.tls ?? '').toLowerCase() === 'tls') {
    tls = { enabled: true }
    const sni = String(j.sni ?? '').trim() || list(host)[0]
    if (sni)
      tls.server_name = sni
    const alpn = list(j.alpn)
    if (alpn.length)
      tls.alpn = alpn
    const fp = String(j.fp ?? '').toLowerCase()
    if (fp && fp !== 'none')
      tls.utls = { enabled: true, fingerprint: FINGERPRINTS.has(fp) ? fp : 'chrome' }
    if (truthy(j.allowInsecure ?? j.insecure ?? j['skip-cert-verify']))
      tls.insecure = true
  }
  withOptional(out, { tls, transport })
  return { outbound: out, name: String(j.ps ?? '').trim() || fragment }
}

function trojan(link) {
  const password = safeDecode(link.userinfo)
  if (!password)
    throw new LinkError('it has no password')
  const q = link.query
  const security = (get(q, 'security') ?? 'tls').toLowerCase()
  return withOptional({ type: 'trojan', ...endpoint(link, 443), password }, {
    tls: tlsFrom(q, security !== 'none', security),
    transport: linkTransport(q),
  })
}

/** obfs-local and v2ray-plugin, the two plugins sing-box runs itself. */
function ssPlugin(value) {
  if (!value)
    return {}
  const i = value.indexOf(';')
  const name = (i < 0 ? value : value.slice(0, i)).trim()
  const opts = i < 0 ? '' : value.slice(i + 1)
  const plugin = { 'obfs-local': 'obfs-local', 'simple-obfs': 'obfs-local', 'v2ray-plugin': 'v2ray-plugin' }[name]
  if (!plugin)
    throw new LinkError(`the Shadowsocks plugin ${name} is not something sing-box can run`)
  return opts ? { plugin, plugin_opts: opts } : { plugin }
}

function shadowsocks(raw) {
  const hash = raw.indexOf('#')
  let body = hash >= 0 ? raw.slice(0, hash) : raw
  const name = hash >= 0 ? safeDecode(raw.slice(hash + 1)).trim() : ''
  // The older form is all base64: "method:password@host:port", query outside it.
  const qi = body.indexOf('?')
  const head = qi >= 0 ? body.slice(0, qi) : body
  if (!head.includes('@')) {
    const decoded = decodeBase64(head.replace(/\/$/, ''))
    if (!decoded || !decoded.includes('@'))
      throw new LinkError('it is neither SIP002 nor the older base64 form')
    body = decoded + (qi >= 0 ? body.slice(qi) : '')
  }
  const link = splitLink(`ss://${body}`)
  // SIP002: base64url of "method:password", or the two percent-encoded (2022 ciphers).
  let userinfo = safeDecode(link.userinfo)
  if (!userinfo.includes(':'))
    userinfo = decodeBase64(link.userinfo) ?? ''
  const colon = userinfo.indexOf(':')
  if (colon <= 0)
    throw new LinkError('it has no cipher and password')
  const out = {
    type: 'shadowsocks',
    ...endpoint(link, 8388),
    method: userinfo.slice(0, colon).trim().toLowerCase(),
    password: userinfo.slice(colon + 1),
    ...ssPlugin(get(link.query, 'plugin')),
  }
  return { outbound: out, name: name || link.name }
}

/** "100", "100 mbps", "100Mbps": megabits per second, or undefined. */
function mbps(v) {
  const n = Number.parseFloat(String(v ?? ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
}

/** Port hopping: "443,20000-30000" (or mport=) as sing-box's ["443:443", "20000:30000"]. */
function hopPorts(spec) {
  const out = []
  for (const part of list(spec)) {
    const m = /^(\d+)(?:[-:](\d+))?$/.exec(part)
    const a = m && toPort(m[1])
    const b = m && (m[2] ? toPort(m[2]) : a)
    if (!a || !b || b < a)
      throw new LinkError(`"${part}" is not a port or a range of ports`)
    out.push(`${a}:${b}`)
  }
  return out
}

function hysteria2(link) {
  const q = link.query
  let server_port
  let server_ports
  if (/[,-]/.test(link.port)) {
    server_ports = hopPorts(link.port)
    server_port = Number(server_ports[0].split(':')[0])
  }
  const base = server_ports
    ? { server: endpoint({ ...link, port: '' }, 443).server, server_port }
    : endpoint(link, 443)
  const mport = get(q, 'mport')
  if (mport)
    server_ports = hopPorts(mport)
  const out = { type: 'hysteria2', ...base }
  if (server_ports && (server_ports.length > 1 || server_ports[0] !== `${server_port}:${server_port}`))
    out.server_ports = server_ports
  const hop = get(q, 'hop_interval', 'hopinterval')
  if (out.server_ports && hop)
    out.hop_interval = /^\d+$/.test(hop) ? `${hop}s` : hop
  const password = safeDecode(link.userinfo)
  if (password)
    out.password = password
  const obfs = (get(q, 'obfs') ?? '').toLowerCase()
  if (obfs && obfs !== 'none') {
    if (obfs !== 'salamander')
      throw new LinkError(`the obfuscation ${obfs} is not something sing-box can do (only salamander)`)
    out.obfs = { type: 'salamander', password: get(q, 'obfs-password', 'obfspassword', 'obfs_password') ?? '' }
  }
  return withOptional(out, {
    up_mbps: mbps(get(q, 'up', 'upmbps')),
    down_mbps: mbps(get(q, 'down', 'downmbps')),
    tls: tlsFrom(q, true),
  })
}

function hysteria(link) {
  const q = link.query
  const protocol = (get(q, 'protocol') ?? 'udp').toLowerCase()
  if (protocol !== 'udp')
    throw new LinkError(`Hysteria over ${protocol} is not something sing-box can do (only udp)`)
  const tls = tlsFrom(q, true)
  // Hysteria 1 speaks its own ALPN when the link doesn't say.
  tls.alpn ??= ['hysteria']
  return withOptional({
    type: 'hysteria',
    ...endpoint(link, 443),
    // Both are required; a link without them gets the Hysteria client's own defaults.
    up_mbps: mbps(get(q, 'upmbps', 'up')) ?? 10,
    down_mbps: mbps(get(q, 'downmbps', 'down')) ?? 50,
  }, {
    auth_str: get(q, 'auth', 'auth_str') ?? (safeDecode(link.userinfo) || undefined),
    obfs: get(q, 'obfsparam', 'obfs-password') ?? (get(q, 'obfs') && get(q, 'obfs') !== 'xplus' ? get(q, 'obfs') : undefined),
    tls,
  })
}

function tuic(link) {
  const userinfo = safeDecode(link.userinfo)
  const colon = userinfo.indexOf(':')
  const uuid = (colon >= 0 ? userinfo.slice(0, colon) : userinfo).trim()
  if (!uuid)
    throw new LinkError('it has no user id')
  const q = link.query
  const tls = tlsFrom(q, true)
  // QUIC will not connect without ALPN, and TUIC servers speak h3.
  tls.alpn ??= ['h3']
  if (truthy(get(q, 'disable_sni', 'disablesni')))
    tls.disable_sni = true
  const congestion = get(q, 'congestion_control', 'congestion', 'cc')
  return withOptional({ type: 'tuic', ...endpoint(link, 443), uuid }, {
    password: colon >= 0 ? userinfo.slice(colon + 1) : (get(q, 'password') ?? undefined),
    congestion_control: congestion ? congestion.toLowerCase() : undefined,
    udp_relay_mode: get(q, 'udp_relay_mode', 'udprelaymode'),
    zero_rtt_handshake: truthy(get(q, 'reduce_rtt', 'zero_rtt', 'zero_rtt_handshake')) || undefined,
    tls,
  })
}

/** "1,2,3" or base64 of three bytes: WireGuard's reserved bytes (Cloudflare WARP uses them). */
function reservedBytes(v) {
  if (!v)
    return undefined
  if (/^\d+(?:\s*,\s*\d+)*$/.test(v))
    return list(v).map(Number)
  let b = null
  try {
    b = base64Bytes(v.trim().replace(/-/g, '+').replace(/_/g, '/'))
  }
  catch {}
  if (b?.length !== 3)
    throw new LinkError('its reserved bytes are neither "1,2,3" nor three bytes in base64')
  return [...b]
}

/** An interface address with its prefix: 10.0.0.2 → 10.0.0.2/32, fd00::2 → fd00::2/128. */
const withPrefix = a => (a.includes('/') ? a : `${a}/${a.includes(':') ? 128 : 32}`)

function wireguard(link) {
  const privateKey = safeDecode(link.userinfo).trim()
  if (!privateKey)
    throw new LinkError('it has no private key')
  const q = link.query
  const publicKey = get(q, 'publickey', 'public_key', 'peer_public_key', 'pubkey')
  if (!publicKey)
    throw new LinkError('it has no peer public key')
  const address = list(get(q, 'address', 'ip', 'local_address', 'addresses')).map(withPrefix)
  if (!address.length)
    throw new LinkError('it has no interface address (address=)')
  const { server, server_port } = endpoint(link, 51820)
  const peer = withOptional({ address: server, port: server_port, public_key: publicKey }, {
    pre_shared_key: get(q, 'presharedkey', 'pre_shared_key', 'psk'),
    allowed_ips: ['0.0.0.0/0', '::/0'],
    reserved: reservedBytes(get(q, 'reserved')),
  })
  const mtu = Number(get(q, 'mtu'))
  return withOptional({ type: 'wireguard', address, private_key: privateKey }, {
    mtu: Number.isInteger(mtu) && mtu > 0 ? mtu : undefined,
    peers: [peer],
  })
}

/** "user:pass" percent-encoded, or base64 of it (v2rayN's socks links). */
function credentials(userinfo) {
  let text = safeDecode(userinfo)
  if (text && !text.includes(':'))
    text = decodeBase64(userinfo) ?? text
  if (!text)
    return {}
  const colon = text.indexOf(':')
  return colon < 0 ? { username: text } : { username: text.slice(0, colon), password: text.slice(colon + 1) }
}

function socks(link) {
  const version = { socks4: '4', socks4a: '4a' }[link.scheme] ?? '5'
  return { type: 'socks', ...endpoint(link, 1080), version, ...credentials(link.userinfo) }
}

function http(link) {
  const secure = link.scheme === 'https'
  const out = { type: 'http', ...endpoint(link, secure ? 443 : 80), ...credentials(link.userinfo) }
  if (secure)
    out.tls = { enabled: true, server_name: out.server }
  return out
}

const DEFAULT_NAMES = { shadowsocks: 'Shadowsocks', vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', hysteria: 'Hysteria', hysteria2: 'Hysteria2', tuic: 'TUIC', wireguard: 'WireGuard', socks: 'SOCKS', http: 'HTTP' }

/** A profile's name when the link gives none: the kind and the server. */
function defaultName(outbound) {
  const server = outbound.server ?? outbound.peers?.[0]?.address ?? ''
  const port = outbound.server_port ?? outbound.peers?.[0]?.port
  const kind = DEFAULT_NAMES[outbound.type] ?? outbound.type
  return server ? `${kind} ${server.includes(':') ? `[${server}]` : server}${port ? `:${port}` : ''}` : kind
}

/** What a line is, for its error: the kind of link and its server, nothing secret. */
function describe(line) {
  const scheme = /^([a-z][\w+.-]*):\/\//i.exec(line)?.[1]?.toLowerCase()
  if (!scheme)
    return 'not a link'
  if (scheme === 'vmess' || scheme === 'ss')
    return `${scheme} link`
  const host = splitLink(line)?.host
  return host ? `${scheme} link to ${safeDecode(host)}` : `${scheme} link`
}

/**
 * One line. Adds a profile, or a subscription address (an http(s) line with a
 * path or a query is a provider's subscription, not a proxy), or throws a
 * LinkError.
 */
function parseLine(line, result) {
  const scheme = /^([a-z][\w+.-]*):\/\//i.exec(line)?.[1]?.toLowerCase()
  if (!scheme)
    throw new LinkError('it is not a link')
  const rest = line.slice(scheme.length + 3)
  let made
  try {
    made = singboxProfile(scheme, line, rest, result)
  }
  catch (e) {
    if (!singboxCannot(e) || !['vless', 'vmess', 'trojan'].includes(scheme))
      throw e
    const outbound = forXray(scheme, line, e)
    const name = scheme === 'vmess' ? '' : splitLink(line)?.name
    let vmessName = ''
    if (scheme === 'vmess') {
      try {
        vmessName = String(JSON.parse(decodeBase64(rest.split('#')[0]) ?? '{}').ps ?? '').trim() || safeDecode(rest.split('#')[1] ?? '').trim()
      }
      catch {}
    }
    result.profiles.push({ name: name || vmessName || xrayName(outbound), protocol: outbound.protocol, outbound, engine: 'xray' })
    return
  }
  if (!made)
    return
  result.profiles.push({ name: made.name || defaultName(made.outbound), protocol: made.outbound.type, outbound: made.outbound })
}

/** One line as a sing-box profile ({ outbound, name }), or undefined for a subscription address (added to result). */
function singboxProfile(scheme, line, rest, result) {
  let made
  switch (scheme) {
    case 'vmess':
      made = vmess(rest)
      break
    case 'ss':
      made = shadowsocks(rest)
      break
    default: {
      const link = splitLink(line)
      let outbound
      switch (scheme) {
        case 'vless':
          outbound = vless(link)
          break
        case 'trojan':
          outbound = trojan(link)
          break
        case 'hysteria2':
        case 'hy2':
          outbound = hysteria2(link)
          break
        case 'hysteria':
          outbound = hysteria(link)
          break
        case 'tuic':
          outbound = tuic(link)
          break
        case 'wireguard':
        case 'wg':
          outbound = wireguard(link)
          break
        case 'socks':
        case 'socks5':
        case 'socks5h':
        case 'socks4':
        case 'socks4a':
          outbound = socks(link)
          break
        case 'http':
        case 'https':
          if ((link.path && link.path !== '/') || link.query.size) {
            result.subscriptions.push(line)
            return undefined
          }
          outbound = http(link)
          break
        default:
          throw new LinkError(`${scheme}:// links are not something playhound can read`)
      }
      made = { outbound, name: link.name }
    }
  }
  return made
}

// ─── Xray-core: what sing-box can't do ────────────────────────────────────────
// XHTTP (once SplitHTTP), mKCP, TCP with an HTTP header, VLESS encryption and
// flows other than Vision exist in Xray-core only. A link that needs one of
// them becomes a profile Xray runs (xray.mjs), its outbound in Xray's own
// form: { protocol, settings, streamSettings }.

/** Outbound protocols an Xray config's proxies can have. */
const XRAY_PROTOCOLS = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http', 'wireguard', 'hysteria'])
/** Outbound protocols of an Xray config that are not proxies: passed over. */
const XRAY_SKIP = new Set(['freedom', 'blackhole', 'dns', 'loopback'])
const XRAY_NETWORKS = { tcp: 'tcp', raw: 'tcp', ws: 'ws', websocket: 'ws', grpc: 'grpc', gun: 'grpc', httpupgrade: 'httpupgrade', xhttp: 'xhttp', splithttp: 'xhttp', kcp: 'kcp', mkcp: 'kcp' }

/** A link's TLS or REALITY, as Xray's streamSettings hold them. */
function xrayTls(q, security, fallbackSni) {
  const sni = get(q, 'sni', 'servername', 'peer') ?? fallbackSni
  const fp = (get(q, 'fp', 'fingerprint') ?? '').toLowerCase()
  if (security === 'reality') {
    const publicKey = get(q, 'pbk', 'publickey', 'public_key', 'password')
    if (!publicKey)
      throw new LinkError('a REALITY link needs the server\'s public key (pbk)')
    return {
      realitySettings: withOptional({ publicKey, fingerprint: fp && fp !== 'none' ? fp : 'chrome' }, {
        serverName: sni,
        shortId: q.get('sid') ?? q.get('shortid') ?? undefined,
        spiderX: get(q, 'spx', 'spiderx'),
        mldsa65Verify: get(q, 'pqv'),
      }),
    }
  }
  if (security === 'tls') {
    const alpn = list(get(q, 'alpn'))
    return {
      tlsSettings: withOptional({}, {
        serverName: sni,
        fingerprint: fp && fp !== 'none' ? fp : undefined,
        alpn: alpn.length ? alpn : undefined,
        allowInsecure: truthy(get(q, 'allowinsecure', 'insecure', 'allow_insecure')) || undefined,
      }),
    }
  }
  return {}
}

/** Xray's streamSettings from a link's (or v2rayN JSON's) transport fields. */
function xrayStream(type, f, q, security, fallbackSni) {
  const kind = String(type || 'tcp').toLowerCase()
  const network = XRAY_NETWORKS[kind]
  if (!network)
    throw new LinkError(`the ${kind} transport is something neither sing-box nor Xray can do`)
  const secure = ['tls', 'reality'].includes(security) ? security : 'none'
  const s = { network, security: secure, ...xrayTls(q, secure, fallbackSni) }
  const hosts = list(f.host)
  switch (network) {
    case 'tcp': {
      const header = String(f.headerType || 'none').toLowerCase()
      if (header === 'http') {
        s.tcpSettings = { header: { type: 'http', request: withOptional({ path: list(f.path || '/') }, { headers: hosts.length ? { Host: hosts } : undefined }) } }
      }
      break
    }
    case 'ws':
      s.wsSettings = withOptional({ path: f.path || '/' }, { host: hosts[0] })
      break
    case 'grpc':
      s.grpcSettings = withOptional({ serviceName: f.serviceName ?? '' }, { multiMode: f.mode === 'multi' || undefined, authority: f.authority })
      break
    case 'httpupgrade':
      s.httpupgradeSettings = withOptional({ path: f.path || '/' }, { host: hosts[0] })
      break
    case 'xhttp': {
      let extra
      if (f.extra) {
        try {
          extra = JSON.parse(f.extra)
        }
        catch {
          throw new LinkError('its XHTTP settings (extra=) are not JSON')
        }
      }
      s.xhttpSettings = withOptional({ path: f.path || '/', mode: f.mode || 'auto' }, { host: hosts[0], extra })
      break
    }
    case 'kcp':
      s.kcpSettings = withOptional({ header: { type: String(f.headerType || 'none').toLowerCase() } }, { seed: f.seed })
      break
  }
  return s
}

/** The transport fields of a vless or trojan link's query. */
function xrayLinkFields(q) {
  const type = get(q, 'type', 'network', 'net')
  return {
    type,
    fields: {
      host: get(q, 'host'),
      path: get(q, 'path'),
      serviceName: get(q, 'servicename', 'service_name') ?? (String(type).toLowerCase() === 'grpc' ? get(q, 'path') : undefined),
      headerType: get(q, 'headertype'),
      mode: get(q, 'mode'),
      extra: get(q, 'extra'),
      seed: get(q, 'seed'),
      authority: get(q, 'authority'),
    },
  }
}

function xrayVless(link) {
  const uuid = safeDecode(link.userinfo).trim()
  if (!uuid)
    throw new LinkError('it has no user id')
  const { server, server_port } = endpoint(link, 443)
  const q = link.query
  const security = (get(q, 'security') ?? 'none').toLowerCase()
  const flow = get(q, 'flow')
  // Xray dropped every flow but Vision (xtls-rprx-direct, -splice… went in 1.8).
  if (flow && !/^xtls-rprx-vision(?:-udp443)?$/.test(flow))
    throw new LinkError(`the flow ${flow} is something neither sing-box nor Xray can do (only xtls-rprx-vision)`)
  const encryption = get(q, 'encryption') ?? 'none'
  const { type, fields } = xrayLinkFields(q)
  // The transport first: a link Xray can't read at all says that, before anything about it.
  const streamSettings = xrayStream(type, fields, q, security === 'xtls' ? 'tls' : security, undefined)
  if (streamSettings.security === 'none' && encryption === 'none' && !isPrivateHost(server))
    throw new LinkError('Xray will not send VLESS to a public server without TLS, REALITY or VLESS encryption (the user id would go in the clear)')
  return {
    protocol: 'vless',
    // Flat, as Xray 26 wants it (it dropped settings.vnext for VLESS).
    settings: withOptional({ address: server, port: server_port, id: uuid, encryption }, { flow }),
    streamSettings,
  }
}

function xrayTrojan(link) {
  const password = safeDecode(link.userinfo)
  if (!password)
    throw new LinkError('it has no password')
  const { server, server_port } = endpoint(link, 443)
  const q = link.query
  const { type, fields } = xrayLinkFields(q)
  return {
    protocol: 'trojan',
    settings: { address: server, port: server_port, password },
    streamSettings: xrayStream(type, fields, q, (get(q, 'security') ?? 'tls').toLowerCase(), undefined),
  }
}

/** A v2rayN vmess JSON (already decoded) for Xray. */
function xrayVmess(j) {
  const host = String(j.host ?? '').trim()
  const path = String(j.path ?? '')
  // Its TLS fields read like a link's query.
  const q = new Map(Object.entries({ sni: j.sni, alpn: j.alpn, fp: j.fp, allowinsecure: j.allowInsecure ?? j.insecure, pbk: j.pbk, sid: j.sid, spx: j.spx })
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => [k, String(v)]))
  return {
    protocol: 'vmess',
    settings: { address: String(j.add).trim(), port: toPort(j.port), id: String(j.id), security: String(j.scy || 'auto').toLowerCase() },
    streamSettings: xrayStream(j.net, { host, path, serviceName: path, headerType: j.type, mode: j.mode, extra: j.extra, seed: j.seed, authority: j.authority }, q, String(j.tls ?? '').toLowerCase(), list(host)[0]),
  }
}

/**
 * An Xray outbound's settings in the flat form Xray 26 wants for vless, vmess
 * and trojan: it dropped settings.vnext and settings.servers for them. A
 * pasted config in the older form with one server is flattened; one with
 * several keeps its list (Xray will say what it thinks of it).
 */
function flatXray(o) {
  const st = o.settings
  if (!st || typeof st !== 'object' || st.address)
    return o
  if (['vless', 'vmess'].includes(o.protocol) && st.vnext?.length === 1 && (st.vnext[0].users?.length ?? 0) <= 1) {
    const { vnext: [{ users = [], ...server }], ...rest } = st
    return { ...o, settings: { ...rest, ...server, ...users[0] } }
  }
  if (o.protocol === 'trojan' && st.servers?.length === 1) {
    const { servers: [server], ...rest } = st
    return { ...o, settings: { ...rest, ...server } }
  }
  return o
}

/** A profile's name when the link gives none, for an Xray outbound: the kind and the server. */
function xrayName(o) {
  const at = o.settings?.vnext?.[0] ?? o.settings?.servers?.[0] ?? o.settings ?? {}
  const server = at.address ?? at.server ?? ''
  const kind = DEFAULT_NAMES[o.protocol] ?? o.protocol
  return server ? `${kind} ${String(server).includes(':') ? `[${server}]` : server}${at.port ? `:${at.port}` : ''}` : kind
}

/** A loopback or private-network address, where Xray allows VLESS in the clear. */
function isPrivateHost(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(h) || h === '::1' || /^f[cd][\da-f]{2}:/.test(h)
}

/** Whether sing-box turned a link down for something it lacks (and Xray may have), not for a broken link. */
function singboxCannot(e) {
  return e instanceof LinkError && /not something sing-box can/.test(e.message)
}

/**
 * A link sing-box turned down, for Xray: an Xray outbound, or the reason
 * neither can run it. Only vless, vmess and trojan links get this far.
 */
function forXray(scheme, line, sbError) {
  try {
    if (scheme === 'vmess') {
      const raw = line.slice('vmess://'.length)
      const hash = raw.indexOf('#')
      const j = JSON.parse(decodeBase64(hash >= 0 ? raw.slice(0, hash) : raw) ?? 'null')
      return xrayVmess(j)
    }
    const link = splitLink(line)
    return scheme === 'vless' ? xrayVless(link) : xrayTrojan(link)
  }
  catch (e) {
    throw e instanceof LinkError && /Xray|not JSON/.test(e.message) ? e : sbError
  }
}

/** A WireGuard outbound in the pre-1.11 form, turned into the endpoint form everything here uses. */
function wireguardEndpoint(o) {
  if (Array.isArray(o.peers) && !o.server)
    return o
  const { server, server_port, local_address, peer_public_key, pre_shared_key, reserved, peers, ...rest } = o
  const peer = withOptional({ address: server, port: server_port, public_key: peer_public_key }, {
    pre_shared_key,
    allowed_ips: ['0.0.0.0/0', '::/0'],
    reserved,
  })
  const out = { ...rest, address: (Array.isArray(local_address) ? local_address : list(local_address)).map(withPrefix) }
  // A multi-peer outbound already lists its peers (with their own allowed IPs).
  out.peers = Array.isArray(peers) && peers.length
    ? peers.map(({ server: address, server_port: port, public_key, ...p }) => ({ address, port, public_key, ...p }))
    : [peer]
  return out
}

/** sing-box or Xray JSON: one outbound, a list, or a whole config (its outbounds and endpoints). */
function fromJson(value, result) {
  let items
  if (Array.isArray(value))
    items = value
  else if (value && typeof value === 'object' && (Array.isArray(value.outbounds) || Array.isArray(value.endpoints)))
    items = [...(value.outbounds ?? []), ...(value.endpoints ?? [])]
  else if (value && typeof value === 'object' && (typeof value.type === 'string' || typeof value.protocol === 'string'))
    items = [value]
  else
    items = null
  if (!items) {
    result.errors.push('That JSON is neither an outbound nor a config of sing-box or Xray')
    return
  }
  items.forEach((o, i) => {
    const where = `Outbound ${i + 1}${typeof o?.tag === 'string' ? ` (${o.tag})` : ''}`
    if (!o || typeof o !== 'object') {
      result.errors.push(`${where}: it is not an object`)
      return
    }
    if (typeof o.type !== 'string' && typeof o.protocol === 'string') {
      // An Xray (or V2Ray) outbound: Xray runs it as it is.
      if (XRAY_SKIP.has(o.protocol))
        return
      if (!XRAY_PROTOCOLS.has(o.protocol)) {
        result.errors.push(`${where}: the ${o.protocol} outbound is not a proxy playhound can use`)
        return
      }
      const st = o.settings
      if (!st || typeof st !== 'object' || !(st.vnext?.length || st.servers?.length || st.peers?.length || st.address)) {
        result.errors.push(`${where}: it names no server`)
        return
      }
      if (o.proxySettings || o.streamSettings?.sockopt?.dialerProxy) {
        result.errors.push(`${where}: outbounds chained to another one are not supported yet`)
        return
      }
      const { tag, ...rest } = o
      const outbound = flatXray(rest)
      result.profiles.push({ name: (typeof tag === 'string' && tag.trim()) || xrayName(outbound), protocol: outbound.protocol, outbound, engine: 'xray' })
      return
    }
    if (typeof o.type !== 'string') {
      result.errors.push(`${where}: it has no type`)
      return
    }
    if (SKIP_TYPES.has(o.type))
      return
    if (!PROXY_TYPES.has(o.type)) {
      result.errors.push(`${where}: the ${o.type} outbound is not a proxy playhound can use`)
      return
    }
    if (o.detour) {
      result.errors.push(`${where}: outbounds chained to another one (detour) are not supported yet`)
      return
    }
    const { tag, ...rest } = o
    const outbound = rest.type === 'wireguard' ? wireguardEndpoint(rest) : rest
    result.profiles.push({ name: (typeof tag === 'string' && tag.trim()) || defaultName(outbound), protocol: outbound.type, outbound })
  })
}

/**
 * Read whatever was pasted: links, a base64 subscription body, or sing-box
 * or Xray JSON. Returns `{ profiles: [{ name, protocol, outbound, engine? }],
 * errors, subscriptions }`. `engine` is 'xray' for a profile only Xray-core
 * can run (its outbound then in Xray's form), absent for sing-box's.
 * `subscriptions` holds http(s) addresses that look like a provider's
 * subscription rather than a proxy (fetch them with fetchSubscription).
 * Never throws.
 */
export function parseProfileInput(text) {
  const result = { profiles: [], errors: [], subscriptions: [] }
  const input = String(text ?? '').replace(/^\uFEFF/, '').trim()
  if (!input)
    return result
  const json = (body) => {
    try {
      fromJson(JSON.parse(body), result)
    }
    catch (e) {
      result.errors.push(`That looks like JSON but does not read as it (${e?.message ?? 'invalid'})`)
    }
    return result
  }
  if (/^[{[]/.test(input))
    return json(input)
  let body = input
  let entry = 'Line'
  if (!input.includes('://')) {
    const decoded = decodeBase64(input)
    if (decoded && /^\s*[{[]/.test(decoded))
      return json(decoded.trim())
    if (decoded && decoded.includes('://')) {
      body = decoded
      entry = 'Entry'
    }
  }
  if (/^proxies\s*:/m.test(body)) {
    result.errors.push('This is a Clash (YAML) profile, which playhound can\'t read: ask the provider for its v2rayN (base64) or sing-box subscription instead')
    return result
  }
  body.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('//'))
      return
    // Several links pasted on one line, with spaces between.
    for (const piece of line.split(/\s+(?=[a-z][\w+.-]*:\/\/)/i)) {
      try {
        parseLine(piece, result)
      }
      catch (e) {
        const why = e instanceof LinkError ? e.message : `it could not be read (${e?.message ?? 'unknown error'})`
        result.errors.push(`${entry} ${i + 1}, ${describe(piece)}: ${why}`)
      }
    }
  })
  return result
}

/** "upload=1; download=2; total=3; expire=4" (the Subscription-Userinfo header): traffic and expiry, or undefined. */
export function subscriptionUsage(header) {
  if (!header)
    return undefined
  const out = {}
  for (const part of String(header).split(';')) {
    const [k, v] = part.split('=').map(s => s?.trim())
    const n = Number(v)
    if (['upload', 'download', 'total', 'expire'].includes(k) && Number.isFinite(n))
      out[k] = n
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Fetch a provider's subscription with `fetchFn` (the caller's, so it goes
 * the way the caller's requests go) and read it. Asks as v2rayN does, which
 * gets the plain list of links from the providers that answer each client in
 * its own format. Same answer as parseProfileInput, plus `usage` when the
 * provider says how much traffic is left. Never throws.
 */
export async function fetchSubscription(url, fetchFn, { userAgent = 'v2rayN/7.0' } = {}) {
  const fail = message => ({ profiles: [], errors: [message], subscriptions: [] })
  let u
  try {
    u = new URL(String(url ?? '').trim())
  }
  catch {
    return fail('That is not a subscription address')
  }
  if (!/^https?:$/.test(u.protocol))
    return fail('A subscription address starts with http:// or https://')
  let res
  let text
  try {
    res = await fetchFn(u.href, { headers: { 'User-Agent': userAgent, 'Accept': '*/*' } })
    if (!res.ok)
      return fail(`The subscription answered HTTP ${res.status}`)
    text = await res.text()
  }
  catch (e) {
    return fail(`Could not fetch the subscription (${e?.message ?? 'network error'})`)
  }
  const out = parseProfileInput(text)
  // A subscription that lists another subscription is not followed.
  if (out.subscriptions.length)
    out.errors.push(`The subscription lists ${out.subscriptions.length === 1 ? 'another subscription address' : 'other subscription addresses'}, which are not followed`)
  if (!out.profiles.length && !out.errors.length)
    out.errors.push('The subscription has no servers in it')
  const usage = subscriptionUsage(res.headers?.get?.('subscription-userinfo'))
  return usage ? { ...out, usage } : out
}

export { LinkError }
