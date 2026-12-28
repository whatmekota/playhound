import { describe, expect, it } from 'vitest'
import { emptyMemory, forgetLink, keepTryingDelay, MAX_TOYS, mergeToys, missingToys, parseMemory, pickUsbPort, rememberLink, restorePlan, SLOW_AFTER, SLOW_RETRY_MS } from '~/lib/deviceMemory'
import { retryDelay } from '~/lib/tcodeNet'

const can = { serialPorts: true, bluetoothDevices: true, handyKey: true }

describe('remembering links', () => {
  it('a link that comes up is wanted and the latest', () => {
    const m = rememberLink(emptyMemory(), { kind: 'intiface', label: 'Intiface at ws://localhost:12345', address: 'ws://localhost:12345', at: 5 })
    expect(m.links.intiface).toMatchObject({ wanted: true, address: 'ws://localhost:12345', at: 5 })
    expect(m.last).toBe('intiface')
  })

  it('keeps what a later reconnect does not say again (USB ids, toys)', () => {
    let m = rememberLink(emptyMemory(), { kind: 'tcode-usb', label: 'TCode on USB', usb: { vendorId: 0x1A86, productId: 0x7523 } })
    m = rememberLink(m, { kind: 'tcode-usb', label: 'TCode on USB' })
    expect(m.links['tcode-usb']?.usb).toEqual({ vendorId: 0x1A86, productId: 0x7523 })
  })

  it('several kinds are remembered side by side', () => {
    let m = rememberLink(emptyMemory(), { kind: 'tcode-usb', label: 'TCode on USB' })
    m = rememberLink(m, { kind: 'tcode-net', label: 'restim', address: 'ws://localhost:12346' })
    expect(Object.keys(m.links).sort()).toEqual(['tcode-net', 'tcode-usb'])
    expect(m.last).toBe('tcode-net')
  })

  it('a deliberate disconnect stops it being wanted, and keeps what it was', () => {
    const m = forgetLink(rememberLink(emptyMemory(), { kind: 'intiface', label: 'Intiface', address: 'ws://a:1' }), 'intiface')
    expect(m.links.intiface).toMatchObject({ wanted: false, address: 'ws://a:1' })
  })

  it('forgetting what is not wanted changes nothing', () => {
    const m = emptyMemory()
    expect(forgetLink(m, 'intiface')).toBe(m)
  })
})

describe('reading the stored memory', () => {
  it('drops what is malformed', () => {
    const m = parseMemory({
      links: {
        'intiface': { label: 'Intiface', address: 'ws://x:1', wanted: true, at: 1, toys: ['Solace', '', 3, 'Solace'] },
        'tcode-usb': { usb: { vendorId: 70000, productId: 29987 }, wanted: 'yes' },
        'bogus': { wanted: true },
      },
      last: 'bogus',
    })
    expect(m.links.intiface).toMatchObject({ wanted: true, address: 'ws://x:1', toys: ['Solace'] })
    expect(m.links['tcode-usb']).toMatchObject({ wanted: false, usb: { productId: 29987 }, label: 'TCode on USB' })
    expect(m.links['tcode-usb']?.usb?.vendorId).toBeUndefined()
    expect((m.links as any).bogus).toBeUndefined()
    expect(m.last).toBeNull()
  })

  it('anything that is not an object reads as empty', () => {
    expect(parseMemory(null)).toEqual(emptyMemory())
    expect(parseMemory('x')).toEqual(emptyMemory())
  })
})

describe('the toys used last', () => {
  it('puts the ones seen now first, without repeats, up to the limit', () => {
    expect(mergeToys(['A', 'B'], ['C', 'A'])).toEqual(['C', 'A', 'B'])
    expect(mergeToys(Array.from({ length: 20 }, (_, i) => `t${i}`), [])).toHaveLength(MAX_TOYS)
  })

  it('says which are still missing, ignoring case', () => {
    expect(missingToys(['Lovense Solace', 'Edge'], ['lovense solace'])).toEqual(['Edge'])
    expect(missingToys(undefined, ['x'])).toEqual([])
  })
})

describe('what happens at startup', () => {
  const wantedAll = () => {
    let m = emptyMemory()
    m = rememberLink(m, { kind: 'tcode-usb', label: 'TCode on USB' })
    m = rememberLink(m, { kind: 'intiface', label: 'Intiface', address: 'ws://localhost:12345' })
    m = rememberLink(m, { kind: 'handy-ble', label: 'Handy', bleId: 'abc' })
    m = rememberLink(m, { kind: 'tcode-net', label: 'ESP32', address: 'tcode.local:8000' })
    return m
  }

  it('nothing when auto-connect is off', () => {
    expect(restorePlan(wantedAll(), false, can)).toEqual([])
  })

  it('reconnects what needs no click, before what may', () => {
    const plan = restorePlan(wantedAll(), true, { ...can, serialPorts: false, bluetoothDevices: false })
    expect(plan.map(s => `${s.kind}:${s.mode}`)).toEqual(['intiface:auto', 'tcode-net:auto', 'tcode-usb:prompt', 'handy-ble:prompt'])
  })

  it('tries a USB port or Bluetooth device the browser can list', () => {
    const plan = restorePlan(wantedAll(), true, can)
    expect(plan.every(s => s.mode === 'auto')).toBe(true)
  })

  it('leaves a link disconnected on purpose alone', () => {
    const plan = restorePlan(forgetLink(wantedAll(), 'intiface'), true, can)
    expect(plan.some(s => s.kind === 'intiface')).toBe(false)
  })

  it('offers the Handy over WiFi when it has no key to connect with', () => {
    const m = rememberLink(emptyMemory(), { kind: 'handy-wifi', label: 'Handy' })
    expect(restorePlan(m, true, { ...can, handyKey: false })[0].mode).toBe('prompt')
    expect(restorePlan(m, true, can)[0].mode).toBe('auto')
  })
})

describe('finding the USB port again', () => {
  const ports = [
    { id: 'osr', info: { usbVendorId: 0x1A86, usbProductId: 0x7523 } },
    { id: 'other', info: { usbVendorId: 0x2341, usbProductId: 0x0043 } },
  ]
  const info = (p: typeof ports[number]) => p.info

  it('by its ids', () => {
    expect(pickUsbPort(ports, info, { vendorId: 0x2341, productId: 0x0043 })?.id).toBe('other')
  })

  it('none when the remembered one is not there', () => {
    expect(pickUsbPort(ports, info, { vendorId: 1, productId: 2 })).toBeNull()
  })

  it('with no ids remembered, only when there is a single port', () => {
    expect(pickUsbPort(ports.slice(0, 1), info, undefined)?.id).toBe('osr')
    expect(pickUsbPort(ports, info, undefined)).toBeNull()
    expect(pickUsbPort([], info, undefined)).toBeNull()
  })
})

describe('keeping at a link that stays away', () => {
  it('starts as the reconnect backoff does', () => {
    for (let a = 0; a < SLOW_AFTER; a++)
      expect(keepTryingDelay(a, 0.5)).toBe(retryDelay(a, 0.5))
  })

  it('slows to every 30 s after a few minutes, with a little spread', () => {
    expect(keepTryingDelay(SLOW_AFTER, 0.5)).toBe(SLOW_RETRY_MS)
    expect(keepTryingDelay(SLOW_AFTER + 50, 0)).toBe(Math.round(SLOW_RETRY_MS * 0.8))
    expect(keepTryingDelay(SLOW_AFTER + 50, 1)).toBe(Math.round(SLOW_RETRY_MS * 1.2))
  })
})
