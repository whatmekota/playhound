import { describe, expect, it } from 'vitest'
import { blobSource } from '~/lib/mp4Audio'
import { hasVrTag, moovVideoSize, readVideoSize, taggedName, vrNameFix, vrTag } from '~/lib/vrNames'

/** An ISO BMFF box. */
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(size)
  new DataView(out.buffer).setUint32(0, size)
  out.set([...type].map(c => c.charCodeAt(0)), 4)
  let at = 8
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** A track header (version 0) of that picture size, in 16.16 fixed point. */
function tkhd(w: number, h: number): Uint8Array {
  const b = new Uint8Array(84)
  const dv = new DataView(b.buffer)
  dv.setUint32(76, w * 65536)
  dv.setUint32(80, h * 65536)
  return box('tkhd', b)
}

function hdlr(kind: string): Uint8Array {
  const b = new Uint8Array(25)
  b.set([...kind].map(c => c.charCodeAt(0)), 8)
  return box('hdlr', b)
}

/** ftyp, a sound track, then a video track of that size, with mdat before moov as a file not made for streaming. */
function mp4(w: number, h: number): Uint8Array {
  const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6F, 0x6D, 0, 0, 2, 0]))
  const sound = box('trak', tkhd(0, 0), box('mdia', hdlr('soun')))
  const video = box('trak', tkhd(w, h), box('mdia', hdlr('vide')))
  const parts = [ftyp, box('mdat', new Uint8Array(1000)), box('moov', box('mvhd', new Uint8Array(100)), sound, video)]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

describe('vR names for headset players', () => {
  it('knows a name that already says its VR shape', () => {
    for (const n of ['BaDoinkVR_Quality_Time_5k_180_180x180_3dh_LR.mp4', 'WetVR - Take my virginity - 5k - LR_180.mp4', 'KAVR-388-2_8K_180_3DH.mp4', 'SLR_Clip_MKX200.mp4', 'Tour_360_TB.mp4', 'Kenzie_8K_180_180x180_3dh (3).mp4', 'folder/Clip_180_LR.mp4'])
      expect(hasVrTag(n), n).toBe(true)
    for (const n of ['Eligible Receiver.mp4', 'Welcum Home, Honey.mp4', 'Hegre_LRF_Full_SBS.mp4', 'Clip 1800.mp4', 'combine.mp4', '180/Clip.mp4'])
      expect(hasVrTag(n), n).toBe(false)
  })

  it('gives DeoVR\'s tag for each layout and format', () => {
    expect(vrTag('sbs', 'eq180')).toBe('_180_LR')
    expect(vrTag('tb', 'eq180')).toBe('_180_TB')
    expect(vrTag('sbs', 'eq200')).toBe('_180_LR')
    expect(vrTag('tb', 'eq360')).toBe('_360_TB')
    expect(vrTag('mono', 'eq360')).toBe('_360')
    expect(vrTag('sbs', 'fe200')).toBe('_MKX200')
    expect(vrTag('sbs', 'fe190')).toBe('_RF52')
    expect(vrTag('tb', 'fe220')).toBe('_MKX220_TB')
  })

  it('tags a VR frame by its shape, and leaves flat ones and tagged ones alone', () => {
    expect(vrNameFix('Eligible Receiver.mp4', { width: 8192, height: 4096 })).toEqual({ tag: '_180_LR', why: '8192×4096: two eyes side by side' })
    expect(vrNameFix('Butt Expert.mp4', { width: 7260, height: 3630 })?.tag).toBe('_180_LR')
    expect(vrNameFix('Tour.mp4', { width: 4096, height: 4096 })?.tag).toBe('_360_TB')
    expect(vrNameFix('Stacked.mp4', { width: 2880, height: 5760 })?.tag).toBe('_180_TB')
    // Flat, a phone's 2:1 recording, no size, or tagged already.
    expect(vrNameFix('JUVR-226-3.mp4', { width: 1920, height: 1080 })).toBeNull()
    expect(vrNameFix('Screen.mp4', { width: 2400, height: 1200 })).toBeNull()
    expect(vrNameFix('Clip.mp4', null)).toBeNull()
    expect(vrNameFix('Clip_180_LR.mp4', { width: 8192, height: 4096 })).toBeNull()
  })

  it('takes the VR view set in playhound over the shape', () => {
    expect(vrNameFix('SLR.mp4', { width: 8192, height: 4096 }, { on: true, layout: 'sbs', format: 'fe200' })).toEqual({ tag: '_MKX200', why: 'the VR view you set for it' })
    expect(vrNameFix('Odd.mp4', { width: 1920, height: 1080 }, { on: true })).toEqual({ tag: '_180_LR', why: 'its VR view is on' })
    // Turned off for it: not VR, whatever its shape.
    expect(vrNameFix('Wide.mp4', { width: 8192, height: 4096 }, { on: false })).toBeNull()
  })

  it('puts the tag before the extension, keeping the rest of the name', () => {
    expect(taggedName('Eligible Receiver.mp4', '_180_LR')).toBe('Eligible Receiver_180_LR.mp4')
    expect(taggedName('[Dezyred] Gallery (3).mp4', '_180_LR')).toBe('[Dezyred] Gallery (3)_180_LR.mp4')
  })

  it('reads the picture size from an MP4\'s index, past its sound track and its picture data', async () => {
    const bytes = mp4(8192, 4096)
    expect(moovVideoSize(bytes)).toEqual({ width: 8192, height: 4096 })
    expect(await readVideoSize(blobSource(new Blob([bytes])))).toEqual({ width: 8192, height: 4096 })
    expect(moovVideoSize(new Uint8Array(16))).toBeNull()
    expect(await readVideoSize(blobSource(new Blob([new Uint8Array(64)])))).toBeNull()
  })
})
