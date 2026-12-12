import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

/**
 * "Reconnect on its own" (Device → Heart rate): on, the monitor used last is
 * reconnected at startup and a drop is retried; off, neither, until asked.
 * useHeartRate keeps its link in module state, so each test loads it afresh
 * against a stand-in for Web Bluetooth.
 */

interface FakeMonitor extends EventTarget {
  id: string
  name: string
  gatt: { connected: boolean, connect: ReturnType<typeof vi.fn>, disconnect: ReturnType<typeof vi.fn>, getPrimaryService: ReturnType<typeof vi.fn> }
  drop: () => void
}

function monitor(): FakeMonitor {
  const ch = { addEventListener: vi.fn(), removeEventListener: vi.fn(), startNotifications: vi.fn(async () => {}), stopNotifications: vi.fn(async () => {}) }
  const d = new EventTarget() as FakeMonitor
  const gatt = {
    connected: false,
    connect: vi.fn(async () => {
      gatt.connected = true
      return gatt
    }),
    disconnect: vi.fn(() => void (gatt.connected = false)),
    getPrimaryService: vi.fn(async () => ({ getCharacteristic: async () => ch })),
  }
  Object.assign(d, { id: 'strap-1', name: 'Chest strap', gatt })
  d.drop = () => {
    gatt.connected = false
    d.dispatchEvent(new Event('gattserverdisconnected'))
  }
  return d
}

let strap: FakeMonitor

async function load(autoReconnect?: boolean) {
  if (autoReconnect !== undefined)
    localStorage.setItem('ph:heart.autoReconnect', String(autoReconnect))
  vi.resetModules()
  setActivePinia(createPinia())
  const mod = await import('../src/composables/useHeartRate')
  const hr = mod.useHeartRate()
  // The startup reconnect is asynchronous: let it run.
  for (let i = 0; i < 10; i++)
    await Promise.resolve()
  return hr
}

describe('heart-rate monitor: reconnect on its own', () => {
  beforeEach(() => {
    localStorage.clear()
    strap = monitor()
    localStorage.setItem('ph:heart.device', JSON.stringify({ id: strap.id, name: strap.name }))
    Object.defineProperty(navigator, 'bluetooth', {
      configurable: true,
      value: {
        getDevices: vi.fn(async () => [strap]),
        requestDevice: vi.fn(async () => strap),
      },
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    delete (navigator as any).bluetooth
  })

  it('is on by default: the last monitor comes back at startup, and a drop is retried', async () => {
    const hr = await load()
    expect(hr.autoReconnect.value).toBe(true)
    expect(strap.gatt.connect).toHaveBeenCalledOnce()
    expect(hr.heartRate.status).toBe('connected')
    strap.drop()
    expect(hr.heartRate.status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(strap.gatt.connect).toHaveBeenCalledTimes(2)
    expect(hr.heartRate.status).toBe('connected')
  })

  it('off, nothing reconnects at startup: the monitor waits for Connect', async () => {
    const hr = await load(false)
    expect(navigator.bluetooth.getDevices).not.toHaveBeenCalled()
    expect(strap.gatt.connect).not.toHaveBeenCalled()
    expect(hr.heartRate.status).toBe('idle')
    await hr.connect()
    expect(hr.heartRate.status).toBe('connected')
  })

  it('off, a drop is not retried: it stays lost until Try again', async () => {
    const hr = await load(false)
    await hr.connect()
    strap.drop()
    expect(hr.heartRate.status).toBe('lost')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(strap.gatt.connect).toHaveBeenCalledOnce()
    await hr.reconnect()
    expect(strap.gatt.connect).toHaveBeenCalledTimes(2)
    expect(hr.heartRate.status).toBe('connected')
  })

  it('switched off while it is retrying, it stops; back on, it tries again', async () => {
    const hr = await load()
    strap.gatt.connect.mockRejectedValue(new Error('out of range'))
    strap.drop()
    expect(hr.heartRate.status).toBe('reconnecting')
    hr.autoReconnect.value = false
    await nextTick()
    expect(hr.heartRate.status).toBe('lost')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(strap.gatt.connect).toHaveBeenCalledOnce()
    strap.gatt.connect.mockImplementation(async () => {
      strap.gatt.connected = true
      return strap.gatt
    })
    hr.autoReconnect.value = true
    await nextTick()
    expect(hr.heartRate.status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(hr.heartRate.status).toBe('connected')
    expect(localStorage.getItem('ph:heart.autoReconnect')).toBe('true')
  })
})
