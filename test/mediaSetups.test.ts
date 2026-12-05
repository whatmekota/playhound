import type { MediaRef } from '../src/lib/mediaSetups'
import { describe, expect, it } from 'vitest'
import { findByRef, fitLayout, freeName, mediaCount, originOf, parseSetups, revive, storable } from '../src/lib/mediaSetups'

const yt: MediaRef = { type: 'youtube', src: 'dQw4w9WgXcQ' }
const lib: MediaRef = { type: 'video', src: 'blob:app/123', lib: { path: 'Videos/a.mp4', name: 'a.mp4' } }
const disk: MediaRef = { type: 'image', src: 'blob:app/456' }

describe('saving and loading setups', () => {
  it('tells where a picture comes from', () => {
    expect([yt, lib, disk].map(originOf)).toEqual(['youtube', 'library', 'disk'])
  })

  it('writes a library item down without its URL, which is made again next time', () => {
    expect(storable(lib)).toEqual({ ...lib, src: '' })
    expect(storable(yt)).toEqual(yt)
    expect(storable(disk)).toEqual(disk)
  })

  it('survives a trip through JSON', () => {
    const saved = JSON.parse(JSON.stringify([yt, lib, disk].map(storable)))
    const { items, dropped } = revive<MediaRef>(saved, url => url === disk.src)
    expect(items).toEqual([yt, { ...lib, src: '' }, disk])
    expect(dropped).toEqual([])
  })

  it('brings disk items back only while their URL lives, and counts the rest', () => {
    const saved = [yt, lib, disk, { ...disk, type: 'video' as const, src: 'blob:app/789' }]
    // After a restart nothing from the disk is alive.
    const { items, dropped } = revive(saved, () => false)
    expect(items.map(originOf)).toEqual(['youtube', 'library'])
    expect(dropped).toEqual([saved[2], saved[3]])
    expect(mediaCount(dropped)).toBe('1 picture and 1 clip')
  })

  it('finds a library video by path, else by name', () => {
    const videos = [{ path: 'Old/a.mp4', name: 'a.mp4' }, { path: 'Videos/b.mp4', name: 'b.mp4' }]
    expect(findByRef(videos, { path: 'Videos/b.mp4', name: 'b.mp4' })).toBe(videos[1])
    expect(findByRef(videos, { path: 'Videos/a.mp4', name: 'a.mp4' })).toBe(videos[0])
    expect(findByRef(videos, { path: 'x/c.mp4', name: 'c.mp4' })).toBeNull()
  })

  it('counts pictures and clips in words', () => {
    expect(mediaCount([disk])).toBe('1 picture')
    expect(mediaCount([lib, yt, lib])).toBe('3 clips')
  })

  it('keeps names apart', () => {
    expect(freeName('Evening', ['Morning'])).toBe('Evening')
    expect(freeName('evening ', ['Evening', 'Evening 2'])).toBe('evening 3')
    expect(freeName('  ', [])).toBe('Untitled')
  })

  it('keeps only whole setups from storage', () => {
    const ok = { id: 'a', name: 'A', savedAt: 1, items: [], gap: 8 }
    expect(parseSetups('nope', () => true)).toEqual([])
    expect(parseSetups([ok, { id: 'b' }, null, { ...ok, id: 'c', gap: 'x' }], x => typeof x.gap === 'number')).toEqual([ok])
  })

  it('scales a wall from a bigger screen down to fit, never up', () => {
    const big = [{ x: 100, y: 64, width: 800, height: 450 }, { x: 1000, y: 600, width: 900, height: 400 }]
    const fitted = fitLayout(big, { w: 958, h: 508 })
    expect(Math.max(...fitted.map(r => r.x + r.width))).toBeLessThanOrEqual(958)
    expect(Math.max(...fitted.map(r => r.y + r.height))).toBeLessThanOrEqual(508)
    // Same shape, half the size.
    expect(fitted[0]).toEqual({ x: 50, y: 32, width: 400, height: 225 })
    expect(fitLayout(big, { w: 4000, h: 3000 })).toEqual(big)
  })
})
