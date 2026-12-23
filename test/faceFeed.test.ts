import type { FaceMessage } from '~/lib/faceState'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'

/** BroadcastChannel in memory: a message reaches every other channel of its name, in this page too. */
class FakeChannel {
  static open = new Set<FakeChannel>()
  onmessage: ((e: { data: unknown }) => void) | null = null
  constructor(public name: string) {
    FakeChannel.open.add(this)
  }

  postMessage(data: unknown) {
    for (const c of FakeChannel.open) {
      if (c !== this && c.name === this.name)
        c.onmessage?.({ data: structuredClone(data) })
    }
  }

  close() {
    FakeChannel.open.delete(this)
  }
}

let face: typeof import('~/composables/useFaceScreen')

beforeAll(async () => {
  vi.stubGlobal('BroadcastChannel', FakeChannel)
  vi.resetModules()
  face = await import('~/composables/useFaceScreen')
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const frame = { v: 1, expr: 'happy', playing: true, intensity: 0.6 } as unknown as FaceMessage

function feed(opts: Parameters<typeof face.useFaceFeed>[0]) {
  const scope = effectScope()
  const f = scope.run(() => face.useFaceFeed(opts))!
  return { ...f, stop: () => scope.stop() }
}

describe('the face channel', () => {
  it('feeds the floating face like a window, without counting it as one', () => {
    const hello = vi.fn()
    face.hostFaceScreens(hello)
    const inline = feed({ inline: true })
    expect(hello).toHaveBeenCalledTimes(1)
    const t = performance.now()
    expect(face.faceScreenOpen(t)).toBe(true)
    expect(face.faceWindowOpen(t)).toBe(false)

    face.publishFaceFrame(frame, true)
    expect(inline.connected.value).toBe(true)
    expect(inline.msg.value).toEqual(frame)
    expect(inline.edging.value).toBe(true)
    expect(inline.celebrate.value).toBe(false)

    // A finish: the frame says so for as long as it lasts, and no longer.
    face.publishFaceFrame(frame, false, true)
    expect(inline.celebrate.value).toBe(true)
    expect(inline.edging.value).toBe(false)
    face.publishFaceFrame(frame, false)
    expect(inline.celebrate.value).toBe(false)

    // Rules' lines reach it too.
    expect(face.sayOnFaceScreen('good boy')).toBe(true)
    expect(inline.line.value).toBe('good boy')

    // Closing the face window leaves the floating one alone.
    face.closeFaceWindow()
    expect(inline.msg.value).toEqual(frame)

    inline.stop()
    expect(face.faceScreenOpen(performance.now())).toBe(false)
    expect(face.sayOnFaceScreen('anyone?')).toBe(false)
  })

  it('tells a window of its own apart, and closes it when asked', () => {
    const onClose = vi.fn()
    const page = feed({ onClose })
    const inline = feed({ inline: true })
    expect(face.faceWindowOpen(performance.now())).toBe(true)

    // The floating face going away doesn't make the window look gone.
    inline.stop()
    expect(face.faceWindowOpen(performance.now())).toBe(true)
    expect(face.faceScreenOpen(performance.now())).toBe(true)

    face.closeFaceWindow()
    expect(onClose).toHaveBeenCalledTimes(1)
    page.stop()
    expect(face.faceScreenOpen(performance.now())).toBe(false)
  })
})
