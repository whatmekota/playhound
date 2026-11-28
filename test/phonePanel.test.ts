import { describe, expect, it } from 'vitest'
import { centredScroll, panelsBeside, VIDEO_STRIP_MAX, videoStripHeight } from '~/lib/phonePanel'

describe('phone panels beside the video', () => {
  const player = { compact: true, onPlayer: true, loaded: true, fullscreen: false, editor: false }

  it('sit beside the video only on the phone player with something loaded', () => {
    expect(panelsBeside(player)).toBe(true)
    expect(panelsBeside({ ...player, compact: false })).toBe(false)
    expect(panelsBeside({ ...player, onPlayer: false })).toBe(false)
    expect(panelsBeside({ ...player, loaded: false })).toBe(false)
  })

  it('go back over the video in phone fullscreen and with the script editor open', () => {
    expect(panelsBeside({ ...player, fullscreen: true })).toBe(false)
    expect(panelsBeside({ ...player, editor: true })).toBe(false)
  })
})

describe('the video strip above a panel, upright', () => {
  it('keeps the video its own shape across the full width', () => {
    expect(videoStripHeight(412, 915, 16 / 9)).toBe(232)
    expect(videoStripHeight(412, 915, 4 / 3)).toBe(309)
  })

  it('never takes more than its share of the height', () => {
    expect(videoStripHeight(412, 915, 9 / 16)).toBe(Math.round(915 * VIDEO_STRIP_MAX))
  })

  it('counts an unknown shape as 16:9 and keeps a very wide one watchable', () => {
    expect(videoStripHeight(412, 915, 0)).toBe(232)
    expect(videoStripHeight(412, 915, Number.NaN)).toBe(232)
    expect(videoStripHeight(412, 915, 4)).toBe(140)
  })
})

describe('centring a chapter chip', () => {
  it('puts the chip in the middle of the strip', () => {
    expect(centredScroll(500, 100, 300, 2000)).toBe(400)
  })

  it('stays within what the strip can scroll', () => {
    expect(centredScroll(20, 100, 300, 2000)).toBe(0)
    expect(centredScroll(1950, 50, 300, 2000)).toBe(1700)
    expect(centredScroll(100, 100, 300, 250)).toBe(0)
  })
})
