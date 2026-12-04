import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildFor, convertArgs, durationIn, freeName, lastWords, outNames, progressTime } from '../desktop/ffmpeg.mjs'

describe('converting to H.264', () => {
  it('fetches an official build for each desktop system', () => {
    expect(buildFor('win32', 'x64')?.url).toMatch(/BtbN.*win64-gpl-shared\.zip$/)
    expect(buildFor('darwin', 'arm64')?.url).toMatch(/martin-riedl.*arm64\/release\/ffmpeg\.zip$/)
    expect(buildFor('linux', 'x64')?.url).toMatch(/linux64-gpl\.tar\.xz$/)
    expect(buildFor('linux', 'ia32')).toBeNull()
  })

  it('makes 8-bit H.264 MP4 of the picture and the first sound, no bigger than 4096', () => {
    const args = convertArgs('in.wmv', 'out.tmp')
    const after = (flag: string) => args[args.indexOf(flag) + 1]
    expect([after('-c:v'), after('-pix_fmt'), after('-f'), args.at(-1)]).toEqual(['libx264', 'yuv420p', 'mp4', 'out.tmp'])
    expect(args.filter((a, i) => args[i - 1] === '-map')).toEqual(['0:V:0', '0:a:0?'])
    expect(after('-vf')).toContain('min(iw,4096)')
  })

  it('reads the length and the complaint from ffmpeg\'s log', () => {
    expect(durationIn('  Duration: 01:02:03.50, start: 0.000000, bitrate: 2000 kb/s')).toBe(3723.5)
    expect(durationIn('nothing')).toBeNull()
    // -progress: out_time_us from ffmpeg 4.3, out_time_ms (µs as well) and out_time before.
    expect([progressTime('out_time_us', '2500000'), progressTime('out_time_ms', '2500000'), progressTime('out_time', '00:00:02.500000')]).toEqual([2.5, 2.5, 2.5])
    expect([progressTime('out_time_us', 'N/A'), progressTime('speed', '2x')]).toEqual([null, null])
    expect(lastWords('[asf @ 0x1] Invalid data found\nin.wmv: Invalid data found when processing input\nConversion failed!\n'))
      .toBe('in.wmv: Invalid data found when processing input')
  })

  it('names the new file after the old one, or beside it when that is taken', () => {
    const dir = path.join('lib', 'sub')
    const n = outNames(path.join(dir, 'Clip 1.wmv'))
    expect([n.final, n.tmp]).toEqual([path.join(dir, 'Clip 1.mp4'), path.join(dir, 'Clip 1.playhound-converting.tmp')])
    const taken = new Set([path.join(dir, 'Clip 1 (H.264).mp4')])
    expect(freeName(dir, 'Clip 1', p => taken.has(p))).toBe(path.join(dir, 'Clip 1 (H.264) 2.mp4'))
  })
})
