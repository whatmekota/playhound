/// <reference types="web-bluetooth" />
import type { HandyDirectLink, HandyNotification } from './handyRpc'
import { desktop } from './browserApi'
import { createHandyRpc, HandyLinkError, HandyLinkLost } from './handyRpc'

/**
 * The Handy over Bluetooth (firmware 4), straight from the page through Web
 * Bluetooth: no Handy server, no internet, no connection key.
 *
 * One GATT service with a characteristic to write requests to and one that
 * notifies responses and the device's own notifications (lib/handyRpc.ts
 * matches them up). The browser runs one GATT operation at a time, so writes
 * queue here, in order.
 */

export const HANDY_BLE_SERVICE = '77834d26-40f7-11ee-be56-0242ac120002'
const TX = '77835032-40f7-11ee-be56-0242ac120002'
const RX = '77835410-40f7-11ee-be56-0242ac120002'

/** Windows can leave a connection attempt hanging for good. */
const CONNECT_TIMEOUT_MS = 15_000

/** How long the goodbye to notifications may take before the link is cut anyway. */
const GOODBYE_MS = 1500
/** Links still being closed: the next one to the same Handy waits for it. */
const closing = new WeakMap<BluetoothDevice, Promise<void>>()

export const bluetoothSupported = typeof navigator !== 'undefined' && !!navigator.bluetooth

/** A readable name from what the Handy advertises (OHD_hw4_… is the Handy 2 Pro). */
export function handyModelName(advertised: string | undefined): string {
  if (/^OHD_hw4_/i.test(advertised ?? ''))
    return 'Handy 2 Pro'
  if (/^OHD_hw3_/i.test(advertised ?? ''))
    return 'Handy 2'
  return 'Handy'
}

/** The browser's (or the desktop app's) device chooser. Must come from a click. */
export function pickHandy(): Promise<BluetoothDevice> {
  // The desktop app picks for the page; tell it what is wanted.
  desktop?.bluetooth?.expect('handy')
  return navigator.bluetooth.requestDevice({
    filters: [{ services: [HANDY_BLE_SERVICE] }, { namePrefix: 'OHD_' }],
    optionalServices: [HANDY_BLE_SERVICE],
  })
}

export interface HandyBleLink extends HandyDirectLink {
  /** Resolves once the Handy is let go of. */
  close: () => Promise<void>
  readonly device: BluetoothDevice
}

interface Handlers {
  onNotification: (n: HandyNotification) => void
  /** The link went down without close(). */
  onDrop: () => void
}

/** Connect to a chosen Handy and start listening. */
export async function openHandyBle(device: BluetoothDevice, handlers: Handlers): Promise<HandyBleLink> {
  const gatt = device.gatt
  if (!gatt)
    throw new HandyLinkError('This device has no Bluetooth services')
  await closing.get(device)
  const gaveUp = { is: false }
  let timer: ReturnType<typeof setTimeout> | undefined
  const opening = openLink(device, handlers, gaveUp)
  try {
    return await Promise.race([
      opening,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HandyLinkLost('The Handy did not answer over Bluetooth in time')), CONNECT_TIMEOUT_MS)
      }),
    ])
  }
  catch (e) {
    // Half open, it would stay taken: nothing finds a Handy that is connected.
    gaveUp.is = true
    opening.catch(() => {})
    gatt.disconnect()
    throw e
  }
  finally {
    clearTimeout(timer)
  }
}

async function openLink(device: BluetoothDevice, handlers: Handlers, gaveUp: { is: boolean }): Promise<HandyBleLink> {
  const gatt = device.gatt!
  const server = gatt.connected ? gatt : await gatt.connect()
  if (gaveUp.is) {
    gatt.disconnect()
    throw new HandyLinkLost('The Bluetooth link to the Handy is closed')
  }
  const service = await server.getPrimaryService(HANDY_BLE_SERVICE)
  const tx = await service.getCharacteristic(TX)
  const rx = await service.getCharacteristic(RX)

  let closed = false
  let writing: Promise<unknown> = Promise.resolve()
  const quick = tx.properties.writeWithoutResponse
  const rpc = createHandyRpc(write, handlers.onNotification)

  function onValue(ev: Event) {
    const view = (ev.target as BluetoothRemoteGATTCharacteristic).value
    if (view)
      rpc.receive(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
  }

  function onGone() {
    device.removeEventListener('gattserverdisconnected', onGone)
    rx.removeEventListener('characteristicvaluechanged', onValue)
    rpc.failAll(new HandyLinkLost('The Bluetooth link to the Handy dropped'))
    if (!closed && !gaveUp.is) {
      closed = true
      handlers.onDrop()
    }
  }

  function write(bytes: Uint8Array): Promise<void> {
    if (closed)
      return Promise.reject(new HandyLinkLost('The Bluetooth link to the Handy is closed'))
    const data = bytes as Uint8Array<ArrayBuffer>
    const p = writing.then(() => (quick ? tx.writeValueWithoutResponse(data) : tx.writeValueWithResponse(data)))
    writing = p.catch(() => {})
    return p
  }

  rx.addEventListener('characteristicvaluechanged', onValue)
  device.addEventListener('gattserverdisconnected', onGone)
  await rx.startNotifications()

  return {
    device,
    request: rpc.request,
    send: rpc.send,
    async close() {
      if (closed)
        return closing.get(device)
      closed = true
      device.removeEventListener('gattserverdisconnected', onGone)
      rx.removeEventListener('characteristicvaluechanged', onValue)
      rpc.failAll(new HandyLinkError('The Bluetooth link to the Handy is closed'))
      // One after the other: cut in the middle of it, Windows can hold on to
      // the link, and nothing reaches the Handy until Bluetooth is restarted.
      const done = Promise.race([
        writing.then(() => rx.stopNotifications()).then(() => {}, () => {}),
        new Promise<void>(r => setTimeout(r, GOODBYE_MS)),
      ]).then(() => {
        closing.delete(device)
        gatt.disconnect()
      })
      closing.set(device, done)
      return done
    },
  }
}
