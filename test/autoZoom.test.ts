// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { autoZoom } from '../desktop/zoom.mjs'

describe('interface size Auto, by the screen the window is on', () => {
  it('leaves a screen the system already scales to about 1080p or 1440p at 100%, and makes the app larger on one it leaves very large', () => {
    expect(autoZoom({ width: 1280, height: 720 })).toBe(1)
    expect(autoZoom({ width: 1366, height: 768 })).toBe(1)
    expect(autoZoom({ width: 1920, height: 1080 })).toBe(1)
    expect(autoZoom({ width: 2560, height: 1440 })).toBe(1)
    expect(autoZoom({ width: 3440, height: 1440 })).toBe(1) // ultrawide: by its height
    expect(autoZoom({ width: 2880, height: 1800 })).toBe(1.25) // a laptop at 100%
    expect(autoZoom({ width: 3840, height: 2160 })).toBe(1.5) // 4K at 100%
    expect(autoZoom({ width: 5120, height: 2880 })).toBe(2)
    expect(autoZoom({ width: 7680, height: 4320 })).toBe(2)
    expect(autoZoom(null)).toBe(1)
  })
})
