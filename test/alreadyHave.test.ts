import { describe, expect, it } from 'vitest'
import { findHave, haveKey, sameNameOther, sizeFromHead } from '~/lib/alreadyHave'

const f = (name: string, size: number | null, here = false) => ({ name, size, where: `X/${name}`, here })

describe('a video that is there already', () => {
  it('matches names without the extension, copy number, VR tag, case or separators', () => {
    expect(haveKey('My Clip (2).mp4')).toBe('my clip')
    expect(haveKey('my_clip_180_LR.mkv')).toBe('my clip')
    expect(haveKey('My.Clip_MKX200_TB.mp4')).toBe('my clip')
    expect(haveKey('Videos/sub/My Clip.MP4')).toBe('my clip')
  })

  it('takes the same name and size, not another size; with no size from the host, only the very same name in that folder', () => {
    const files = [f('Clip.mp4', 999), f('Clip (2).mp4', 3000, true), f('Clip.funscript', 3000)]
    expect(findHave(files, 'Clip', 3000)).toEqual({ file: files[1], by: 'size' })
    expect(findHave(files, 'Clip', 5)).toBeNull()
    expect(findHave(files, 'Clip', null)).toBeNull()
    expect(findHave(files, 'Clip (2)', null)).toEqual({ file: files[1], by: 'name' })
    expect(findHave(files, 'Other', null)).toBeNull()
    expect(findHave([f('Clip.mp4', 0)], 'Clip', null)).toBeNull()
    expect(sameNameOther(files, 'Clip', 5)?.name).toBe('Clip.mp4')
    expect(sameNameOther(files, 'Clip', null)).toBeNull()
  })

  it('reads the size from a first-byte answer', () => {
    const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null })
    expect(sizeFromHead(206, h({ 'content-range': 'bytes 0-0/123456' }))).toBe(123456)
    expect(sizeFromHead(200, h({ 'content-length': '777' }))).toBe(777)
    expect(sizeFromHead(206, h({ 'content-range': 'bytes 0-0/*' }))).toBeNull()
    expect(sizeFromHead(404, h({}))).toBeNull()
  })
})
