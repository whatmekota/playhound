import type { DesktopHandyLan } from './browserApi'
import type { HandyServerSettings } from './handyProto'
import type { HandyDirectLink, HandyNotification } from './handyRpc'
import { decodeDeviceRequests, encodeServerTime } from './handyProto'
import { createHandyRpc, HandyLinkError, HandyLinkLost } from './handyRpc'

/**
 * The Handy over the local network, with no Handy server and no internet: the
 * Handy dials in to this computer (desktop/handylan.mjs listens) and speaks
 * the messages it speaks over Bluetooth.
 *
 * It has to be told to first. Pairing writes this computer's address into the
 * Handy's server settings over Bluetooth, once; what they were is kept, so it
 * can be undone. While paired it does not talk to Handy's own server, so the
 * Handy app's online features and the WiFi link don't reach it.
 *
 * Written after Handy Local's description of the settings and the link (MIT,
 * Archon-Dev, gitlab.com/Archon-Dev/handy-local). Needs firmware 4.4.
 */

export const HANDY_LAN_PORT = 8845

/** HandyServerSettings.environment */
const PRODUCTION = 0
const CUSTOM = 3
/** HandyServerSettings.certificate: plain ws://, no certificate. */
const OPEN = 1

export interface HandyLanPairing {
  /** The path the Handy dials, with its token. */
  path: string
  /** This computer's address, as the Handy knows it. */
  host: string
  port: number
  /** The Handy's Bluetooth id (this browser profile's) and name. */
  deviceId: string
  name: string
  /** Its server settings before, to go back to; null when they already pointed elsewhere than Handy's server. */
  before: HandyServerSettings | null
}

/** A new path to give a Handy, with a token nobody can guess. */
export function newLanPath(): string {
  return `/handy/${[...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')}`
}

/** This computer's address on the Handy's network: the one that shares the most of the Handy's, from the front. */
export function nearestAddress(addresses: readonly string[], handyIp: string): string | null {
  const bits = (ip: string) => ip.split('.').map(n => Number(n).toString(2).padStart(8, '0')).join('')
  const to = bits(handyIp)
  const shared = (ip: string) => {
    const b = bits(ip)
    let n = 0
    while (n < b.length && b[n] === to[n])
      n++
    return n
  }
  // The first of equals: they come likeliest first.
  return addresses.reduce<string | null>((best, ip) => (best === null || shared(ip) > shared(best) ? ip : best), null)
}

function sameSettings(a: HandyServerSettings, b: HandyServerSettings) {
  return a.environment === b.environment && a.host === b.host && a.port === b.port && a.path === b.path && a.query === b.query && a.certificate === b.certificate
}

/** The same Handy? The path it was given is its own; its Bluetooth id can be a new one after a restart. */
function isPaired(p: HandyLanPairing, deviceId: string, now: HandyServerSettings) {
  return p.deviceId === deviceId || (now.environment === CUSTOM && now.path === p.path)
}

async function readServer(link: HandyDirectLink, timeoutMs?: number): Promise<HandyServerSettings> {
  const r = await link.request({ kind: 'serverGet' }, timeoutMs).catch((e) => {
    // It answered, and does not know the question.
    if (e instanceof HandyLinkError && e.code)
      throw new HandyLinkError('This Handy can\'t be pointed at a computer yet. It needs a firmware update, to 4.4 or newer')
    throw e
  })
  if (!r.server)
    throw new HandyLinkError('This Handy can\'t be pointed at a computer yet. It needs a firmware update, to 4.4 or newer')
  return r.server
}

/** Write the settings and read them back: a write can take effect although its answer got lost. */
async function writeServer(link: HandyDirectLink, settings: HandyServerSettings, overLan = false) {
  const failed = await link.request({ kind: 'serverSet', settings }).then(() => null, (e: Error) => e)
  const now = await readServer(link).catch((e) => {
    // Over the network, it said yes and left for the other server.
    if (overLan && !failed && e instanceof HandyLinkLost)
      return settings
    throw failed ?? e
  })
  if (!sameSettings(now, settings))
    throw failed ?? new HandyLinkError('The Handy did not keep the new settings')
}

/**
 * Point the Handy on the other end of `link` (Bluetooth) at this computer.
 * `save` is called with the pairing before anything is written, so the way
 * back is never lost.
 */
export async function pairHandyLan(link: HandyDirectLink, o: {
  addresses: readonly string[]
  deviceId: string
  name: string
  /** The pairing before, if any: the same Handy keeps its path and its way back. */
  previous: HandyLanPairing | null
  save: (p: HandyLanPairing) => void
}): Promise<HandyLanPairing> {
  const current = await readServer(link)
  const { wifi } = await link.request({ kind: 'wifiStatusGet' })
  if (!wifi?.connected || !wifi.ip)
    throw new HandyLinkError('The Handy is not on WiFi. Connect it to the WiFi this computer is on in the Handy app, with Bluetooth left on, then pair again')
  const host = nearestAddress(o.addresses, wifi.ip)
  if (!host)
    throw new HandyLinkError('This computer is not on a network')
  const known = o.previous && isPaired(o.previous, o.deviceId, current) ? o.previous : null
  const pairing: HandyLanPairing = {
    path: known?.path ?? newLanPath(),
    host,
    port: HANDY_LAN_PORT,
    deviceId: o.deviceId,
    name: o.name,
    before: current.environment === CUSTOM ? known?.before ?? null : current,
  }
  o.save(pairing)
  await writeServer(link, { environment: CUSTOM, host, port: pairing.port, path: pairing.path, query: '', certificate: OPEN })
  return pairing
}

/**
 * Send the Handy back to where it was before pairing: Handy's own server.
 * Then it restarts, as it can go on looking for the old address until it does.
 * Says whether `pairing` is over: not when this was another Handy, paired elsewhere.
 * `overLan`: `link` is the local network itself, with no Bluetooth needed.
 */
export async function unpairHandyLan(link: HandyDirectLink, deviceId: string, pairing: HandyLanPairing | null, overLan = false): Promise<boolean> {
  // Over the network it may not know the question: ask quickly, Bluetooth is next.
  const current = await readServer(link, overLan ? 1500 : undefined)
  const ours = !!pairing && isPaired(pairing, deviceId, current)
  await writeServer(link, (ours && pairing.before) || { ...current, environment: PRODUCTION }, overLan)
  // The settings are in: a restart that fails, or cuts the link before its answer, takes nothing back.
  const mode = await link.request({ kind: 'connectionModeGet' }).then(r => r.connectionMode ?? 0, () => 0)
  await link.request({ kind: 'reboot', mode }, 2000).catch(() => {})
  return ours || current.environment !== CUSTOM
}

interface Handlers {
  /** The Handy dialled in; again after every drop. */
  onLink: (link: HandyDirectLink) => void
  onNotification: (n: HandyNotification) => void
  /** It went away; it dials in again by itself. */
  onDrop: () => void
}

/** Wait for the paired Handy on the local network, until closed. `ready` rejects when this computer can't listen for it. */
export function openHandyLan(bridge: DesktopHandyLan, p: Pick<HandyLanPairing, 'host' | 'port' | 'path'>, handlers: Handlers): { ready: Promise<void>, close: () => void } {
  let rpc: ReturnType<typeof createHandyRpc> | null = null
  const gone = () => new HandyLinkLost('The Handy left the network')

  function down() {
    const was = rpc
    rpc = null
    was?.failAll(gone())
    return !!was
  }
  function up() {
    down()
    const mine: ReturnType<typeof createHandyRpc> = createHandyRpc(async (bytes) => {
      if (rpc !== mine)
        throw gone()
      bridge.send(bytes)
    }, handlers.onNotification)
    rpc = mine
    handlers.onLink({ request: mine.request, send: mine.send, close: down })
  }

  const offUp = bridge.onUp((isUp) => {
    if (isUp)
      up()
    else if (down())
      handlers.onDrop()
  })
  const offMessage = bridge.onMessage((bytes) => {
    // It asks its server for the time, as it would Handy's.
    for (const id of decodeDeviceRequests(bytes).filter(r => r.serverTime).map(r => r.id))
      bridge.send(encodeServerTime(id, Math.round(performance.timeOrigin + performance.now())))
    rpc?.receive(bytes)
  })
  function close() {
    offUp()
    offMessage()
    down()
    bridge.close()
  }

  const ready = bridge.open({ host: p.host, port: p.port, path: p.path }).then((r) => {
    if (r.error) {
      throw new HandyLinkError(r.moved
        ? `This computer's address changed (the Handy looks for it at ${p.host}). Pair the Handy again, or give this computer a fixed address in your router`
        : r.error)
    }
  })
  return { ready, close }
}
