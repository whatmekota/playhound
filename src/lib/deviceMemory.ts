import { retryDelay } from './tcodeNet'

/**
 * Which device links were used last, so playhound can bring them back when it
 * starts, and keep at a link that drops until the user lets it go.
 *
 * A link is remembered when it comes up, however it was connected, and stays
 * "wanted" until the user disconnects it on purpose: a drop, a crash or
 * closing playhound leaves it wanted, so the next start reconnects it. Every
 * kind of link is remembered on its own, since several can be up at once (an
 * OSR on USB, restim on the network and a toy through Intiface).
 *
 * Whether a link can come back without a click depends on what it is:
 *
 * - Intiface, TCode over the network and the Handy over WiFi or the local network need no browser
 *   permission: they reconnect by themselves.
 * - A USB port (Web Serial) and a Bluetooth device (Web Bluetooth) need a click
 *   to pick them, the first time. One the browser already lets this page use
 *   (`navigator.serial.getPorts()`, `navigator.bluetooth.getDevices()`) is
 *   opened again without asking; anything else gets a one-click "Reconnect"
 *   instead.
 *
 * Vue-free: the wiring is composables/useDeviceMemory.ts.
 */

export type LinkKind = 'intiface' | 'tcode-net' | 'tcode-usb' | 'handy-wifi' | 'handy-ble' | 'handy-lan'

export const LINK_KINDS: readonly LinkKind[] = ['intiface', 'tcode-net', 'tcode-usb', 'handy-wifi', 'handy-ble', 'handy-lan']

/** A USB port as Web Serial describes it (SerialPort.getInfo()). */
export interface UsbIds {
  vendorId?: number
  productId?: number
}

export interface RememberedLink {
  kind: LinkKind
  /** What it is, in words: "Intiface at ws://localhost:12345", "TCode on USB". */
  label: string
  /** Intiface's address, or the network address as typed (TCode). */
  address?: string
  /** A USB port's ids, to find it again among the ports the browser lets us open. */
  usb?: UsbIds
  /** A Bluetooth device's id (Web Bluetooth's, stable for this browser profile). */
  bleId?: string
  /** Intiface: the toys that were connected through it, by name, newest first. */
  toys?: string[]
  /** When it was last up (ms since the epoch). */
  at: number
  /** Up when playhound last ran, and not disconnected by hand since: reconnected at startup. */
  wanted: boolean
}

export interface DeviceMemory {
  links: Partial<Record<LinkKind, RememberedLink>>
  /** The kind that came up most recently. */
  last: LinkKind | null
}

export const emptyMemory = (): DeviceMemory => ({ links: {}, last: null })

/** Toys remembered per Intiface link: enough for anyone's drawer. */
export const MAX_TOYS = 8

const isKind = (v: unknown): v is LinkKind => typeof v === 'string' && (LINK_KINDS as readonly string[]).includes(v)
const str = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const id16 = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xFFFF ? v as number : undefined)

/**
 * The stored memory, checked field by field: anything missing or malformed
 * (an older build's, a hand-edited backup) is dropped rather than trusted.
 */
export function parseMemory(raw: unknown): DeviceMemory {
  const out = emptyMemory()
  if (!raw || typeof raw !== 'object')
    return out
  const r = raw as { links?: unknown, last?: unknown }
  if (r.links && typeof r.links === 'object') {
    for (const [k, v] of Object.entries(r.links as Record<string, unknown>)) {
      if (!isKind(k) || !v || typeof v !== 'object')
        continue
      const l = v as Record<string, unknown>
      const link: RememberedLink = {
        kind: k,
        label: str(l.label, 120) ?? defaultLabel(k),
        at: Number.isFinite(l.at) ? Number(l.at) : 0,
        wanted: l.wanted === true,
      }
      const address = str(l.address)
      if (address)
        link.address = address
      if (l.usb && typeof l.usb === 'object') {
        const u = l.usb as Record<string, unknown>
        const usb: UsbIds = {}
        const vendorId = id16(u.vendorId)
        const productId = id16(u.productId)
        if (vendorId !== undefined)
          usb.vendorId = vendorId
        if (productId !== undefined)
          usb.productId = productId
        if (vendorId !== undefined || productId !== undefined)
          link.usb = usb
      }
      const bleId = str(l.bleId, 200)
      if (bleId)
        link.bleId = bleId
      if (Array.isArray(l.toys)) {
        const toys = l.toys.map(t => str(t, 120)).filter((t): t is string => !!t)
        if (toys.length)
          link.toys = [...new Set(toys)].slice(0, MAX_TOYS)
      }
      out.links[k] = link
    }
  }
  out.last = isKind(r.last) && out.links[r.last] ? r.last : null
  return out
}

/** What a link of this kind is called when nothing better is known. */
export function defaultLabel(kind: LinkKind): string {
  switch (kind) {
    case 'intiface': return 'Intiface'
    case 'tcode-net': return 'TCode over the network'
    case 'tcode-usb': return 'TCode on USB'
    case 'handy-wifi': return 'The Handy over WiFi'
    case 'handy-ble': return 'The Handy over Bluetooth'
    case 'handy-lan': return 'The Handy over the local network'
  }
}

/**
 * The link is up: remember it, wanted. What is not given is kept from before
 * (a USB port's ids are not known again on every reconnect, the toys are
 * merged elsewhere). Returns a new memory; the old one is left as it was.
 */
export function rememberLink(mem: DeviceMemory, link: Omit<RememberedLink, 'at' | 'wanted'> & { at?: number }): DeviceMemory {
  const before = mem.links[link.kind]
  const next: RememberedLink = {
    ...before,
    ...Object.fromEntries(Object.entries(link).filter(([, v]) => v !== undefined)),
    kind: link.kind,
    label: link.label || before?.label || defaultLabel(link.kind),
    at: link.at ?? Date.now(),
    wanted: true,
  }
  return { links: { ...mem.links, [link.kind]: next }, last: link.kind }
}

/**
 * Disconnected on purpose: not reconnected at startup, nor retried. What it
 * was is kept, so the panel can still say what was used last.
 */
export function forgetLink(mem: DeviceMemory, kind: LinkKind): DeviceMemory {
  const before = mem.links[kind]
  if (!before || !before.wanted)
    return mem
  return { ...mem, links: { ...mem.links, [kind]: { ...before, wanted: false } } }
}

/** Toys seen through Intiface now, put in front of the ones remembered (newest first, no repeats, at most MAX_TOYS). */
export function mergeToys(remembered: readonly string[] | undefined, seen: readonly string[]): string[] {
  const out: string[] = []
  for (const name of [...seen, ...(remembered ?? [])]) {
    const n = name.trim()
    if (n && !out.includes(n))
      out.push(n)
  }
  return out.slice(0, MAX_TOYS)
}

/** Remembered toys not among the ones connected now (by name, ignoring case). */
export function missingToys(remembered: readonly string[] | undefined, present: readonly string[]): string[] {
  const have = new Set(present.map(n => n.trim().toLowerCase()))
  return (remembered ?? []).filter(n => !have.has(n.trim().toLowerCase()))
}

/** What can be done at startup for a wanted link: reconnect it by itself, or offer a one-click Reconnect. */
export type RestoreMode = 'auto' | 'prompt'

export interface RestoreAbility {
  /** The browser lists USB ports already permitted (Web Serial's getPorts). */
  serialPorts: boolean
  /** The browser lists Bluetooth devices already permitted (Web Bluetooth's getDevices). */
  bluetoothDevices: boolean
  /** The Handy has a connection key and an application ID: WiFi can connect without asking. */
  handyKey: boolean
  /** A Handy is paired with this computer, and it can listen for it. */
  handyLan?: boolean
}

export interface RestoreStep {
  kind: LinkKind
  mode: RestoreMode
  link: RememberedLink
}

/**
 * What to do at startup, in this order: the links that need no click first,
 * then the ones that may. Nothing when auto-connect is off; links not wanted
 * (disconnected on purpose) are left alone. A USB port or Bluetooth device
 * the browser can't list is a prompt; one it can is tried, and the caller
 * turns it into a prompt when it is not among those listed.
 */
export function restorePlan(mem: DeviceMemory, autoConnect: boolean, can: RestoreAbility): RestoreStep[] {
  if (!autoConnect)
    return []
  const steps: RestoreStep[] = []
  for (const kind of LINK_KINDS) {
    const link = mem.links[kind]
    if (!link?.wanted)
      continue
    let mode: RestoreMode
    switch (kind) {
      case 'intiface':
      case 'tcode-net':
        mode = link.address ? 'auto' : 'prompt'
        break
      case 'handy-wifi':
        mode = can.handyKey ? 'auto' : 'prompt'
        break
      case 'handy-lan':
        mode = can.handyLan ? 'auto' : 'prompt'
        break
      case 'tcode-usb':
        mode = can.serialPorts ? 'auto' : 'prompt'
        break
      case 'handy-ble':
        mode = can.bluetoothDevices && link.bleId ? 'auto' : 'prompt'
        break
    }
    steps.push({ kind, mode, link })
  }
  return steps.sort((a, b) => (a.mode === b.mode ? 0 : a.mode === 'auto' ? -1 : 1))
}

/**
 * The port to open again among those the browser lets this page use: the one
 * with the remembered ids; with none remembered (an adapter that reports
 * none), the only port there is. Null when that can't be told.
 */
export function pickUsbPort<T>(ports: readonly T[], infoOf: (p: T) => { usbVendorId?: number, usbProductId?: number }, saved: UsbIds | undefined): T | null {
  if (!ports.length)
    return null
  if (saved?.vendorId !== undefined || saved?.productId !== undefined) {
    const match = ports.filter((p) => {
      const i = infoOf(p)
      return (saved.vendorId === undefined || i.usbVendorId === saved.vendorId)
        && (saved.productId === undefined || i.usbProductId === saved.productId)
    })
    // Two of the same board: the first one, as the browser lists them.
    return match[0] ?? null
  }
  return ports.length === 1 ? ports[0] : null
}

/** After this many quick attempts, a link that stays away is tried less often. */
export const SLOW_AFTER = 20
export const SLOW_RETRY_MS = 30_000

/**
 * How long to wait before attempt `attempt` (0 for the first) at a link that
 * should be there: 1, 2, 4, 8 and then every 15 seconds (lib/tcodeNet's
 * retryDelay), and every 30 seconds once it has stayed away for twenty tries,
 * a few minutes. `jitter` (0–1) spreads it by up to ±20%.
 */
export function keepTryingDelay(attempt: number, jitter = 0.5): number {
  if (attempt < SLOW_AFTER)
    return retryDelay(attempt, jitter)
  const spread = 1 + 0.4 * (Math.max(0, Math.min(1, jitter)) - 0.5)
  return Math.round(SLOW_RETRY_MS * spread)
}

/** The Handy over WiFi at startup: it may simply be off, so a few tries over about a minute, then a Reconnect button. */
export const HANDY_STARTUP_TRIES = 6
