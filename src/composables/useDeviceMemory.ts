import type { Ref } from 'vue'
import type { DeviceMemory, LinkKind, RememberedLink } from '~/lib/deviceMemory'
import { useLocalStorage } from '@vueuse/core'
import { effectScope, ref, watch } from 'vue'
import { toyName, useButtplug } from '~/composables/useButtplug'
import { explainSerialError, useDeviceConnect } from '~/composables/useDeviceConnect'
import { useHandy } from '~/composables/useHandy'
import { useSerialPort } from '~/composables/useSerialPort'
import { useTCodeNet } from '~/composables/useTCodeNet'
import { toast } from '~/composables/useToast'
import { webSerial } from '~/lib/browserApi'
import { emptyMemory, forgetLink, HANDY_STARTUP_TRIES, keepTryingDelay, mergeToys, missingToys, parseMemory, pickUsbPort, rememberLink, restorePlan } from '~/lib/deviceMemory'
import { KEYS } from '~/lib/persist'
import { useDeviceStore } from '~/stores/deviceStore'

/**
 * The devices used last, brought back: a link is remembered when it comes up
 * (lib/deviceMemory.ts says what is kept and why), reconnected when
 * playhound starts, and kept at when it drops, until the user disconnects
 * it on purpose.
 *
 * At startup, with "Reconnect at startup" on (Device panel, on by default):
 * - Intiface: connected to the address used last, and tried again quietly
 *   until Intiface Central answers (it is often started after playhound);
 *   once it is up, the toys used last are looked for (a scan, at most 30 s).
 * - TCode over the network: the address used last, kept at the same way,
 *   when it is still the one in the settings.
 * - TCode on USB: the port used last, when the browser already lets this
 *   page use it (Web Serial's getPorts); else a one-click Reconnect.
 * - The Handy over WiFi: a few tries over about a minute (it may simply be
 *   off), then a one-click Reconnect. Over Bluetooth, the Handy used last when
 *   the browser lists it (Web Bluetooth's getDevices, behind a flag in
 *   Chrome); else a one-click Reconnect.
 *
 * A dropped link: Intiface and TCode over the network try again by
 * themselves (useButtplug, useTCodeNet); the Handy over Bluetooth does for a
 * few seconds (useHandy). A USB cable pulled out is opened again the moment it
 * is plugged back in (Web Serial's connect event), and tried now and then
 * besides, while it is still wanted.
 *
 * Reconnecting never starts anything moving by itself: a device that comes
 * back gets what the playback or session is sending at that moment, eased in
 * (lib/tcodeNet resumeInterval), exactly as after connecting by hand, and a
 * panic still holds everything until it is lifted.
 *
 * Started once, at startup (useVibeSync, which the shell mounts once); the
 * Device panel reads the state and the offers.
 */

let memoryRef: Ref<DeviceMemory> | null = null
let autoRef: Ref<boolean> | null = null

function memory(): Ref<DeviceMemory> {
  memoryRef ??= effectScope(true).run(() => useLocalStorage<DeviceMemory>(KEYS.deviceMemory.key, emptyMemory(), {
    serializer: {
      read: (v) => {
        try {
          return parseMemory(JSON.parse(v))
        }
        catch {
          return emptyMemory()
        }
      },
      write: v => JSON.stringify(v),
    },
  }))!
  return memoryRef
}

function autoConnectSetting(): Ref<boolean> {
  autoRef ??= effectScope(true).run(() => useLocalStorage(KEYS.deviceAutoConnect.key, true))!
  return autoRef
}

/**
 * Links used last that are waiting on a click to come back (a USB port or a
 * Bluetooth device the browser won't hand over without one, a Handy that
 * wasn't online): the Device panel offers each with a Reconnect button.
 */
const offers = ref<RememberedLink[]>([])

/** USB: the cable went, and playhound is waiting for it to come back. */
const usbRetry = ref<{ attempt: number, retryAt: number } | null>(null)
let usbTimer: ReturnType<typeof setTimeout> | null = null
/** One try at the USB port (set up by startDeviceMemory), for Retry now. */
let usbAttemptNow: (() => Promise<void>) | null = null

// A scope of its own: started from a component's setup, these must outlive it.
const scope = effectScope(true)

/** The Handy over WiFi at startup: the tries left before it becomes a Reconnect offer. */
const handyStartup = ref<{ attempt: number, retryAt: number } | null>(null)
let handyTimer: ReturnType<typeof setTimeout> | null = null

/** Bumped when the user stops a retry or disconnects, so an attempt under way is undone rather than left connected. */
let usbStops = 0
let handyStops = 0

function offer(link: RememberedLink) {
  if (!offers.value.some(o => o.kind === link.kind))
    offers.value = [...offers.value, link]
}
function dropOffer(...kinds: LinkKind[]) {
  if (offers.value.some(o => kinds.includes(o.kind)))
    offers.value = offers.value.filter(o => !kinds.includes(o.kind))
}

function stopUsbRetry() {
  if (usbTimer)
    clearTimeout(usbTimer)
  usbTimer = null
  usbRetry.value = null
}

function stopHandyStartup() {
  if (handyTimer)
    clearTimeout(handyTimer)
  handyTimer = null
  handyStartup.value = null
}

/**
 * The user disconnected this link on purpose: not reconnected at startup, and
 * any retrying of it here stops (Intiface and the network link stop their own).
 */
export function forgetDevice(...kinds: LinkKind[]) {
  const m = memory()
  let next = m.value
  for (const kind of kinds)
    next = forgetLink(next, kind)
  if (next !== m.value)
    m.value = next
  dropOffer(...kinds)
  if (kinds.includes('tcode-usb')) {
    usbStops++
    stopUsbRetry()
  }
  if (kinds.includes('handy-wifi')) {
    handyStops++
    stopHandyStartup()
  }
}

const wanted = (kind: LinkKind) => !!memory().value.links[kind]?.wanted

let started = false

/** Start remembering and reconnecting. Once per app; later calls do nothing. */
export function startDeviceMemory() {
  if (started)
    return
  started = true
  const device = useDeviceStore()
  const bp = useButtplug()
  const net = useTCodeNet()
  const handy = useHandy()
  const serial = useSerialPort()
  const conn = useDeviceConnect()
  const mem = memory()
  const autoConnect = autoConnectSetting()

  const remember = (link: Parameters<typeof rememberLink>[1]) => {
    mem.value = rememberLink(mem.value, link)
    dropOffer(link.kind)
  }

  // ─── USB: open the port again when it comes back ──────────────────────────
  /** One try at the port used last, among those the browser lets this page use. True when it is open. */
  async function tryUsb(): Promise<boolean> {
    if (device.serialUp)
      return true
    if (!webSerial.supported || serial.connecting.value)
      return false
    const ports = await webSerial.listPorts().catch(() => [] as SerialPort[])
    const port = pickUsbPort(ports, p => (p as any).getInfo?.() ?? {}, mem.value.links['tcode-usb']?.usb)
    if (!port)
      return false
    return serial.connectPort(port, device.baudRate)
  }

  function scheduleUsb() {
    if (usbTimer || !wanted('tcode-usb'))
      return
    const attempt = usbRetry.value?.attempt ?? 0
    const wait = keepTryingDelay(attempt, Math.random())
    usbRetry.value = { attempt: attempt + 1, retryAt: performance.now() + wait }
    usbTimer = setTimeout(() => {
      usbTimer = null
      void usbAttempt()
    }, wait)
  }

  async function usbAttempt() {
    if (usbTimer)
      clearTimeout(usbTimer)
    usbTimer = null
    if (!wanted('tcode-usb'))
      return stopUsbRetry()
    const stops = usbStops
    const open = await tryUsb()
    if (stops !== usbStops) {
      if (open) {
        await serial.disconnect()
        forgetDevice('tcode-usb')
      }
      return
    }
    if (open) {
      stopUsbRetry()
      toast.success('Back on USB', { detail: `${device.baudRate} baud · TCode ${device.tcodeVersion}`, icon: 'i-carbon-plug-filled', key: 'serial' })
      return
    }
    scheduleUsb()
  }

  usbAttemptNow = usbAttempt

  // A permitted port plugged back in: try straight away rather than at the next tick.
  const serialApi = (navigator as any).serial
  serialApi?.addEventListener?.('connect', () => {
    if (usbRetry.value && wanted('tcode-usb') && !device.serialUp)
      void usbAttempt()
  })

  // ─── The Handy over WiFi at startup ───────────────────────────────────────
  async function handyAttempt(link: RememberedLink) {
    handyTimer = null
    if (!wanted('handy-wifi') || handy.connected.value || handy.link.value !== 'wifi')
      return stopHandyStartup()
    const stops = handyStops
    await handy.connect()
    if (stops !== handyStops) {
      if (handy.connected.value)
        await handy.disconnect()
      return
    }
    if (handy.connected.value) {
      stopHandyStartup()
      toast.success('Connected to the Handy', { detail: 'Over WiFi, as last time', icon: 'i-carbon-wifi', key: 'handy' })
      return
    }
    const attempt = handyStartup.value?.attempt ?? 1
    if (attempt >= HANDY_STARTUP_TRIES || !wanted('handy-wifi')) {
      stopHandyStartup()
      offer(link)
      return
    }
    const wait = keepTryingDelay(attempt, Math.random())
    handyStartup.value = { attempt: attempt + 1, retryAt: performance.now() + wait }
    handyTimer = setTimeout(() => void handyAttempt(link), wait)
  }

  scope.run(() => {
    // ─── Remember what comes up ─────────────────────────────────────────────
    watch(() => bp.connected.value, (up) => {
      if (!up)
        return
      const before = mem.value.links.intiface?.toys
      remember({ kind: 'intiface', label: bp.engineLink.value ? 'Intiface Engine (built in)' : `Intiface at ${bp.serverUrl.value}`, address: bp.serverUrl.value })
      // The toys used last come back without anyone pressing Scan.
      if (missingToys(before, bp.devices.value.flatMap(d => [toyName(d), d.name])).length)
        void bp.findToys(before ?? [])
    })
    watch(() => bp.devices.value.map(toyName).join('\n'), () => {
      if (!bp.connected.value || !bp.devices.value.length)
        return
      const link = mem.value.links.intiface
      if (!link)
        return
      const toys = mergeToys(link.toys, bp.devices.value.map(toyName))
      if (toys.join('\n') !== (link.toys ?? []).join('\n'))
        mem.value = { ...mem.value, links: { ...mem.value.links, intiface: { ...link, toys } } }
    })

    watch(() => net.status.value, (s) => {
      if (s === 'connected')
        remember({ kind: 'tcode-net', label: device.netPath || 'TCode over the network', address: net.settings.value.address.trim() })
    })

    watch(() => device.serialUp, (up, was) => {
      if (up) {
        stopUsbRetry()
        const info = serial.portInfo()
        const usb = info && (info.usbVendorId !== undefined || info.usbProductId !== undefined)
          ? { vendorId: info.usbVendorId, productId: info.usbProductId }
          : undefined
        remember({ kind: 'tcode-usb', label: 'TCode on USB', usb })
        return
      }
      // A deliberate Disconnect forgot it first: only a drop gets here wanted.
      if (!was || !wanted('tcode-usb'))
        return
      const canWait = webSerial.supported
      toast.warn('Device connection lost', {
        detail: canWait
          ? `${explainSerialError(device.connectionError ?? 'disconnected')} playhound reconnects by itself when it is back.`
          : explainSerialError(device.connectionError ?? 'disconnected'),
        key: 'serial',
        duration: 8000,
        action: { label: 'Reconnect', run: () => void conn.connectSerial() },
      })
      if (canWait)
        scheduleUsb()
    })

    watch(() => handy.state.value, (s) => {
      if (s !== 'connected')
        return
      if (handy.link.value === 'ble') {
        const info = handy.bleDeviceInfo()
        // One Handy: the link used now is the one to bring back, not both.
        mem.value = forgetLink(forgetLink(mem.value, 'handy-wifi'), 'handy-lan')
        remember({ kind: 'handy-ble', label: info?.name ? `${info.name} over Bluetooth` : 'The Handy over Bluetooth', bleId: info?.id })
      }
      else if (handy.link.value === 'lan') {
        mem.value = forgetLink(forgetLink(mem.value, 'handy-wifi'), 'handy-ble')
        remember({ kind: 'handy-lan', label: 'The Handy over the local network' })
      }
      else {
        mem.value = forgetLink(forgetLink(mem.value, 'handy-ble'), 'handy-lan')
        stopHandyStartup()
        remember({ kind: 'handy-wifi', label: 'The Handy over WiFi' })
      }
    })
  })

  // ─── Bring back what was up last time ─────────────────────────────────────
  // After the shell's setup has run (the device settings are loaded there).
  setTimeout(() => void restore(), 0)

  async function restore() {
    const nav = navigator as any
    const plan = restorePlan(mem.value, autoConnect.value, {
      serialPorts: webSerial.supported,
      bluetoothDevices: typeof nav.bluetooth?.getDevices === 'function',
      handyKey: handy.canConnectWifi(),
      handyLan: handy.lanSupported && !!handy.lanPairing.value,
    })
    for (const step of plan) {
      const { link } = step
      if (step.mode === 'prompt') {
        offer(link)
        continue
      }
      try {
        switch (step.kind) {
          case 'intiface':
            if (!bp.connected.value && !bp.reconnecting.value)
              void bp.autoConnect(link.address)
            break
          case 'tcode-net':
            // Only the address that worked: one typed since and never connected may be wrong.
            if (net.status.value === 'idle' && sameAddress(net.settings.value.address, link.address))
              void net.connect({ persistent: true })
            else if (net.status.value === 'idle')
              offer(link)
            break
          case 'tcode-usb':
            if (await tryUsb())
              toast.success('Device connected', { detail: `TCode on USB, as last time · ${device.baudRate} baud`, icon: 'i-carbon-plug-filled', key: 'serial' })
            else if (!device.serialUp)
              offer(link)
            break
          case 'handy-wifi':
            if (handy.link.value === 'wifi' && !handy.connected.value) {
              handyStartup.value = { attempt: 1, retryAt: performance.now() }
              void handyAttempt(link)
            }
            break
          case 'handy-lan':
            // It dials in once it is on: wait for it without holding the others up.
            if (handy.link.value === 'lan' && handy.state.value === 'idle') {
              void handy.connect().then(() => {
                if (handy.connected.value)
                  toast.success('Connected to the Handy', { detail: 'Over the local network, as last time', icon: 'i-carbon-network-3', key: 'handy' })
                else if (handy.state.value === 'idle' && wanted('handy-lan'))
                  offer(link)
              })
            }
            break
          case 'handy-ble': {
            if (handy.link.value !== 'ble' || handy.connected.value)
              break
            const list: BluetoothDevice[] = await nav.bluetooth.getDevices().catch(() => [])
            const known = list.find(d => d.id === link.bleId)
            if (known) {
              await handy.connectBleDevice(known)
              if (!handy.connected.value)
                offer(link)
            }
            else {
              offer(link)
            }
            break
          }
        }
      }
      catch {
        offer(link)
      }
    }
    // One word for what needs a click, so it is not missed with the panel closed.
    if (offers.value.length) {
      const first = offers.value[0]
      toast(offers.value.length === 1 ? `Reconnect ${first.label}?` : `Reconnect ${first.label} and ${offers.value.length - 1} more?`, {
        detail: 'Used last time. The browser wants a click before it opens the device again.',
        icon: 'i-carbon-plug',
        key: 'device-memory',
        duration: 12_000,
        action: { label: 'Reconnect', run: () => void reconnectOffer(first.kind) },
      })
    }
  }
}

/** Two addresses as typed, the same once trimmed and lower-cased (a trailing slash aside). */
function sameAddress(a: string | undefined, b: string | undefined): boolean {
  const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/\/+$/, '')
  return !!norm(a) && norm(a) === norm(b)
}

/**
 * Reconnect a link offered in the panel (or the startup toast). Must come
 * from a click: a USB port and a Bluetooth device open the browser's chooser.
 */
export async function reconnectOffer(kind: LinkKind) {
  const link = offers.value.find(o => o.kind === kind) ?? memory().value.links[kind]
  if (!link)
    return
  const conn = useDeviceConnect()
  const handy = useHandy()
  const net = useTCodeNet()
  switch (kind) {
    case 'tcode-usb':
      conn.setTcodeLink('usb')
      conn.transport.value = 'serial'
      await conn.connectSerial()
      break
    case 'tcode-net':
      conn.setTcodeLink('network')
      conn.transport.value = 'serial'
      if (link.address)
        net.settings.value = { ...net.settings.value, address: link.address, preset: 'custom' }
      await net.connect()
      break
    case 'intiface':
      conn.transport.value = 'buttplug'
      if (link.address)
        conn.bpUrl.value = link.address
      await conn.connectIntiface()
      break
    case 'handy-wifi':
    case 'handy-ble':
    case 'handy-lan':
      conn.transport.value = 'handy'
      handy.link.value = kind === 'handy-ble' ? 'ble' : kind === 'handy-lan' ? 'lan' : 'wifi'
      await conn.connectHandy()
      break
  }
}

/** Leave an offer for now: it is offered again next start, unless the link is disconnected on purpose. */
export function dismissOffer(kind: LinkKind) {
  dropOffer(kind)
}

/** For the Device panel. */
export function useDeviceMemory() {
  return {
    memory: memory(),
    autoConnect: autoConnectSetting(),
    offers,
    usbRetry,
    handyStartup,
    reconnectOffer,
    dismissOffer,
    /** USB: try the port again now (still away, it carries on waiting from the next step). */
    retryUsbNow: async () => {
      if (usbRetry.value)
        await usbAttemptNow?.()
    },
    /** USB: stop waiting for the cable, and don't reconnect it at startup. */
    stopUsb: () => forgetDevice('tcode-usb'),
    /** The Handy over WiFi: stop the startup tries. */
    stopHandy: () => {
      handyStops++
      stopHandyStartup()
    },
  }
}
