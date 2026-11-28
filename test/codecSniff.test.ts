import type { Chunk } from '~/lib/codecSniff'
import { describe, expect, it } from 'vitest'
import { canPlayHere, describeVideo, playableHere, sniffBlob, sniffVideo } from '~/lib/codecSniff'
import { convertCommand, explainNoPicture } from '~/lib/noPicture'

// ─── Byte builders ─────────────────────────────────────────────────────────

type Part = Uint8Array | number[] | string

function bytes(...parts: Part[]): Uint8Array {
  const arrays = parts.map(p => (typeof p === 'string' ? new TextEncoder().encode(p) : p instanceof Uint8Array ? p : Uint8Array.from(p)))
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0))
  let at = 0
  for (const a of arrays) {
    out.set(a, at)
    at += a.length
  }
  return out
}

const u32 = (n: number) => [n >>> 24 & 0xFF, n >> 16 & 0xFF, n >> 8 & 0xFF, n & 0xFF]
const u16le = (n: number) => [n & 0xFF, n >> 8 & 0xFF]
const u32le = (n: number) => [n & 0xFF, n >> 8 & 0xFF, n >> 16 & 0xFF, n >>> 24 & 0xFF]
const u64le = (n: number) => [...u32le(n), 0, 0, 0, 0]
const zeros = (n: number) => new Uint8Array(n)

// MP4: a box is its size, its type, its contents.
function box(type: string, ...body: Part[]): Uint8Array {
  const inner = bytes(...body)
  return bytes(u32(8 + inner.length), type, inner)
}
const full = (type: string, ...body: Part[]) => box(type, [0, 0, 0, 0], ...body)
const hdlr = (handler: string) => full('hdlr', u32(0), handler, zeros(12), [0])
/** A sample entry: 78 bytes of VisualSampleEntry fields (an audio one has fewer, which does not matter here), then its boxes. */
const entry = (format: string, ...kids: Uint8Array[]) => box(format, zeros(78), ...kids)
const stsd = (...entries: Uint8Array[]) => full('stsd', u32(entries.length), ...entries)
const trak = (handler: string, sample: Uint8Array) => box('trak', box('tkhd', zeros(84)), box('mdia', box('mdhd', zeros(24)), hdlr(handler), box('minf', box('stbl', stsd(sample), box('stts', zeros(8))))))
const ftyp = (...brands: string[]) => box('ftyp', brands[0], u32(0), ...brands)

/** An hvcC: profile, chroma (1 = 4:2:0, 2 = 4:2:2), bit depth. */
function hvcC(profile: number, chroma: number, depth: number): Uint8Array {
  return box('hvcC', [1, profile, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 120, 0xF0, 0, 0xFC, 0xFC | chroma, 0xF8 | (depth - 8), 0xF8 | (depth - 8), 0, 0, 0x0F, 0])
}
const avcC = (profile: number) => box('avcC', [1, profile, 0, 40, 0xFF, 0xE0, 0])
const mp4a = () => box('mp4a', zeros(28))

// Matroska: EBML ids as written, sizes as one-byte VINTs (or 8-byte for big ones).
function ebml(id: number[], ...body: Part[]): Uint8Array {
  const inner = bytes(...body)
  const size = inner.length < 127 ? [0x80 | inner.length] : [0x01, 0, 0, 0, ...u32(inner.length)]
  return bytes(id, size, inner)
}
const EBML = [0x1A, 0x45, 0xDF, 0xA3]
const SEGMENT = [0x18, 0x53, 0x80, 0x67]
const TRACKS = [0x16, 0x54, 0xAE, 0x6B]
const mkvHeader = (docType: string) => ebml(EBML, ebml([0x42, 0x82], docType))
/** A Segment of unknown size, as live-written files have. */
const segment = (...kids: Uint8Array[]) => bytes(SEGMENT, [0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF], ...kids)
function trackEntry(type: number, codecId: string, priv?: Part) {
  return ebml([0xAE], ebml([0xD7], [1]), ebml([0x83], [type]), ebml([0x86], codecId), ...(priv ? [ebml([0x63, 0xA2], priv)] : []))
}
/** A BITMAPINFOHEADER with this compression fourcc. */
const bih = (fourcc: string) => bytes(u32le(40), u32le(320), u32le(180), u16le(1), u16le(24), fourcc, zeros(20))

// RIFF (AVI): id, little-endian size, data.
function riff(id: string, ...body: Part[]): Uint8Array {
  const inner = bytes(...body)
  return bytes(id, u32le(inner.length), inner, inner.length & 1 ? [0] : [])
}
const list = (type: string, ...kids: Uint8Array[]) => riff('LIST', type, ...kids)
const strh = (type: string, handler: string) => riff('strh', type, handler, zeros(48))

// ASF GUIDs as stored.
const ASF_HEADER = [0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11, 0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C]
const ASF_STREAM = [0x91, 0x07, 0xDC, 0xB7, 0xB7, 0xA9, 0xCF, 0x11, 0x8E, 0xE6, 0x00, 0xC0, 0x0C, 0x20, 0x53, 0x65]
const ASF_VIDEO = [0xC0, 0xEF, 0x19, 0xBC, 0x4D, 0x5B, 0xCF, 0x11, 0xA8, 0xFD, 0x00, 0x80, 0x5F, 0x5C, 0x44, 0x2B]
const ASF_AUDIO = [0x40, 0x9E, 0x69, 0xF8, 0x4D, 0x5B, 0xCF, 0x11, 0xA8, 0xFD, 0x00, 0x80, 0x5F, 0x5C, 0x44, 0x2B]
function asfStream(media: number[], typeData: Uint8Array): Uint8Array {
  const body = bytes(media, zeros(16), zeros(8), u32le(typeData.length), u32le(0), u16le(1), zeros(4), typeData)
  return bytes(ASF_STREAM, u64le(24 + body.length), body)
}
function asf(...objects: Uint8Array[]): Uint8Array {
  const inner = bytes(...objects)
  return bytes(ASF_HEADER, u64le(30 + inner.length), u32le(objects.length), [1, 2], inner)
}

// MPEG-TS: 188-byte packets.
function tsPacket(pid: number, payload: number[]): Uint8Array {
  const p = new Uint8Array(188).fill(0xFF)
  p.set([0x47, 0x40 | (pid >> 8), pid & 0xFF, 0x10, 0x00, ...payload])
  return p
}
const pat = (pmtPid: number) => tsPacket(0, [0x00, 0xB0, 13, 0, 1, 0xC1, 0, 0, 0, 1, 0xE0 | (pmtPid >> 8), pmtPid & 0xFF, 0, 0, 0, 0])
function pmt(pid: number, streams: [type: number, pid: number][]): Uint8Array {
  const es = streams.flatMap(([type, p]) => [type, 0xE0 | (p >> 8), p & 0xFF, 0xF0, 0])
  return tsPacket(pid, [0x02, 0xB0, 13 + es.length, 0, 1, 0xC1, 0, 0, 0xE1, 0x00, 0xF0, 0, ...es, 0, 0, 0, 0])
}

// ─── MP4 / MOV ─────────────────────────────────────────────────────────────

describe('sniffVideo: MP4 and MOV', () => {
  it('finds HEVC in stsd, with its profile, chroma and bit depth', () => {
    const file = bytes(ftyp('isom', 'iso6', 'mp41'), box('moov', box('mvhd', zeros(100)), trak('soun', mp4a()), trak('vide', entry('hvc1', hvcC(4, 2, 10)))), box('mdat', zeros(64)))
    const s = sniffVideo(file)
    expect(s.container).toBe('mp4')
    expect(s.video).toMatchObject({ codec: 'hevc', tag: 'hvc1', profile: 4, chroma: 422, bitDepth: 10 })
    expect(s.video?.codecString).toMatch(/^hvc1\.4\.6\.L120\.90$/)
    expect(describeVideo(s)).toEqual({ name: 'HEVC (H.265), 10-bit 4:2:2', short: 'HEVC' })
  })

  it('goes by the sample entry, not the brands: hvc1 and avc1 can be ftyp brands', () => {
    const file = bytes(ftyp('hvc1', 'avc1', 'isom'), box('moov', trak('vide', entry('mp4v'))), box('mdat', zeros(8)))
    expect(sniffVideo(file).video).toMatchObject({ codec: 'mpeg4', tag: 'mp4v' })
    const h264 = bytes(ftyp('hvc1', 'isom'), box('moov', trak('vide', entry('avc1', avcC(100)))))
    expect(sniffVideo(h264).video).toMatchObject({ codec: 'h264', codecString: 'avc1.640028' })
  })

  it('tells MPEG-2 in mp4v by its esds', () => {
    const esds = full('esds', [0x03, 0x16, 0, 1, 0], [0x04, 0x11, 0x61, 0x11], zeros(16))
    const file = bytes(ftyp('mp42'), box('moov', trak('vide', entry('mp4v', esds))))
    expect(sniffVideo(file).video?.codec).toBe('mpeg2')
  })

  it('names ProRes in a QuickTime file', () => {
    const file = bytes(ftyp('qt  '), box('wide'), box('moov', trak('vide', entry('apcn'))))
    const s = sniffVideo(file)
    expect(s.video).toMatchObject({ codec: 'prores', tag: 'apcn' })
    expect(describeVideo(s)?.short).toBe('ProRes')
    expect(playableHere(s)).toBe('no')
  })

  it('says null for a file with sound only', () => {
    const file = bytes(ftyp('M4A '), box('moov', trak('soun', mp4a())), box('mdat', zeros(8)))
    expect(sniffVideo(file)).toEqual({ container: 'mp4', video: null })
  })

  it('asks for the moov after the mdat, and finds it there', () => {
    const mdat = box('mdat', zeros(5000))
    const moov = box('moov', trak('vide', entry('hev1', hvcC(1, 1, 8))))
    const file = bytes(ftyp('isom'), mdat, moov)
    const head = file.subarray(0, 1000)
    const first = sniffVideo([{ at: 0, bytes: head }], file.length)
    expect(first.video).toBeUndefined()
    expect(first.readAt).toBe(head.length - 1000 + 20 + mdat.length)
    const at = first.readAt!
    const chunks: Chunk[] = [{ at: 0, bytes: head }, { at, bytes: file.subarray(at) }]
    expect(sniffVideo(chunks, file.length).video).toMatchObject({ codec: 'hevc', bitDepth: 8, chroma: 420 })
  })

  it('finds a moov in the tail when the walk cannot get there', () => {
    // A box header that makes no sense stops the walk; the moov sits at the end.
    const moov = box('moov', trak('vide', entry('avc1', avcC(100))))
    const file = bytes(ftyp('isom'), [0, 0, 0, 2, 0x21, 0x21, 0x21, 0x21], zeros(3000), moov)
    const tailAt = file.length - 1500
    const s = sniffVideo([{ at: 0, bytes: file.subarray(0, 500) }, { at: tailAt, bytes: file.subarray(tailAt) }], file.length)
    expect(s.video?.codec).toBe('h264')
  })

  it('reads a moov at the end of a file bigger than its head (sniffBlob)', async () => {
    const file = bytes(ftyp('isom'), box('mdat', zeros(3 * 1024 * 1024)), box('moov', trak('soun', mp4a()), trak('vide', entry('hvc1', hvcC(2, 1, 10)))))
    const s = await sniffBlob(new Blob([file as Uint8Array<ArrayBuffer>]))
    expect(s.video).toMatchObject({ codec: 'hevc', profile: 2, bitDepth: 10 })
  })
})

// ─── Matroska / WebM ───────────────────────────────────────────────────────

describe('sniffVideo: Matroska and WebM', () => {
  it('reads the video TrackEntry\'s CodecID, past the audio one', () => {
    const file = bytes(mkvHeader('matroska'), segment(ebml(TRACKS, trackEntry(2, 'A_AAC'), trackEntry(1, 'V_MPEGH/ISO/HEVC', hvcC(1, 1, 8).subarray(8)))))
    const s = sniffVideo(file)
    expect(s.container).toBe('matroska')
    expect(s.video).toMatchObject({ codec: 'hevc', tag: 'V_MPEGH/ISO/HEVC', bitDepth: 8 })
  })

  it('takes the fourcc of a V_MS/VFW/FOURCC track', () => {
    const file = bytes(mkvHeader('matroska'), segment(ebml(TRACKS, trackEntry(1, 'V_MS/VFW/FOURCC', bih('WMV3')))))
    const s = sniffVideo(file)
    expect(s.video).toMatchObject({ codec: 'wmv', tag: 'V_MS/VFW/FOURCC WMV3' })
    expect(describeVideo(s)).toEqual({ name: 'Windows Media Video', short: 'WMV' })
  })

  it('knows WebM, and MPEG-2 in Matroska', () => {
    expect(sniffVideo(bytes(mkvHeader('webm'), segment(ebml(TRACKS, trackEntry(1, 'V_VP9')))))).toMatchObject({ container: 'webm', video: { codec: 'vp9' } })
    expect(sniffVideo(bytes(mkvHeader('matroska'), segment(ebml(TRACKS, trackEntry(1, 'V_MPEG2'))))).video?.codec).toBe('mpeg2')
  })

  it('says null when every track is sound', () => {
    expect(sniffVideo(bytes(mkvHeader('matroska'), segment(ebml(TRACKS, trackEntry(2, 'A_OPUS')))))).toEqual({ container: 'matroska', video: null })
  })

  it('follows the SeekHead to Tracks that come after the head', () => {
    const big = ebml([0x19, 0x41, 0xA4, 0x69], zeros(4000)) // Attachments, before the tracks
    const tracks = ebml(TRACKS, trackEntry(1, 'V_MPEG4/ISO/ASP'))
    const seekHeadTo = (pos: number) => ebml([0x11, 0x4D, 0x9B, 0x74], ebml([0x4D, 0xBB], ebml([0x53, 0xAB], TRACKS), ebml([0x53, 0xAC], u32(pos))))
    // Positions count from the Segment's data: the SeekHead, then the attachments.
    const seekHead = seekHeadTo(seekHeadTo(0).length + big.length)
    const file = bytes(mkvHeader('matroska'), segment(seekHead, big, tracks))
    const head = file.subarray(0, 600)
    const first = sniffVideo([{ at: 0, bytes: head }], file.length)
    expect(first.video).toBeUndefined()
    const at = first.readAt!
    expect(file[at]).toBe(0x16)
    expect(sniffVideo([{ at: 0, bytes: head }, { at, bytes: file.subarray(at) }], file.length).video?.codec).toBe('mpeg4')
  })
})

// ─── AVI, ASF, MPEG, FLV, Ogg ──────────────────────────────────────────────

describe('sniffVideo: AVI', () => {
  const avi = (vids: string, strfFourcc: string) => riff('RIFF', 'AVI ', list('hdrl', riff('avih', zeros(56)), list('strl', strh('auds', '\0\0\0\0'), riff('strf', zeros(18))), list('strl', strh('vids', vids), riff('strf', bih(strfFourcc)))), list('movi'))

  it('reads the video stream\'s strf fourcc', () => {
    const s = sniffVideo(avi('xvid', 'XVID'))
    expect(s).toMatchObject({ container: 'avi', video: { codec: 'mpeg4', tag: 'XVID' } })
    expect(describeVideo(s)).toEqual({ name: 'Xvid (MPEG-4 Part 2)', short: 'Xvid' })
    expect(sniffVideo(avi('DIV3', 'DIV3')).video?.codec).toBe('msmpeg4')
    expect(sniffVideo(avi('mjpg', 'MJPG')).video?.codec).toBe('mjpeg')
  })

  it('names the container when the codec would play but AVI won\'t open', () => {
    const s = sniffVideo(avi('H264', 'H264'))
    expect(s.video?.codec).toBe('h264')
    expect(describeVideo(s)).toEqual({ name: 'H.264 in an AVI file', short: 'AVI' })
    expect(canPlayHere(s, () => 'probably')).toBe(false)
  })
})

describe('sniffVideo: ASF / WMV', () => {
  it('finds the video stream\'s fourcc after the audio one', () => {
    const video = bytes(u32le(320), u32le(180), [2], u16le(40), bih('WMV3'))
    const file = asf(asfStream(ASF_AUDIO, zeros(18)), asfStream(ASF_VIDEO, video))
    const s = sniffVideo(file)
    expect(s).toMatchObject({ container: 'asf', video: { codec: 'wmv', tag: 'WMV3' } })
    expect(describeVideo(s)).toEqual({ name: 'Windows Media Video 9', short: 'WMV' })
    const vc1 = asf(asfStream(ASF_VIDEO, bytes(u32le(320), u32le(180), [2], u16le(40), bih('WVC1'))))
    expect(sniffVideo(vc1).video?.codec).toBe('vc1')
  })

  it('says null for Windows Media audio', () => {
    expect(sniffVideo(asf(asfStream(ASF_AUDIO, zeros(18))))).toEqual({ container: 'asf', video: null })
  })
})

describe('sniffVideo: MPEG-TS and MPEG-PS', () => {
  it('reads the stream types in the PMT', () => {
    const ts = bytes(pat(0x100), pmt(0x100, [[0x0F, 0x101], [0x02, 0x102]]), tsPacket(0x102, []))
    expect(sniffVideo(ts)).toMatchObject({ container: 'mpeg-ts', video: { codec: 'mpeg2', tag: 'stream type 0x02' } })
    const hevc = bytes(pat(0x100), pmt(0x100, [[0x24, 0x101]]), tsPacket(0x101, []))
    expect(sniffVideo(hevc).video?.codec).toBe('hevc')
    expect(describeVideo(sniffVideo(hevc))?.short).toBe('TS')
  })

  it('reads M2TS, with a timestamp before each packet', () => {
    const packets = [pat(0x100), pmt(0x100, [[0x1B, 0x101]]), tsPacket(0x101, [])]
    const m2ts = bytes(...packets.flatMap(p => [zeros(4), p]))
    expect(sniffVideo(m2ts).video?.codec).toBe('h264')
  })

  it('tells MPEG-2 from MPEG-1 in a program stream', () => {
    const seq = [0, 0, 1, 0xB3, 0x14, 0x00, 0xB4, 0x13, 0xFF, 0xFF, 0xE0, 0x18]
    const ext = [0, 0, 1, 0xB5, 0x14, 0x8A, 0, 1, 0, 0]
    const mpeg2 = bytes([0, 0, 1, 0xBA, 0x44], zeros(9), [0, 0, 1, 0xE0, 0, 30, 0x80, 0, 0], seq, ext, zeros(40))
    expect(sniffVideo(mpeg2)).toMatchObject({ container: 'mpeg-ps', video: { codec: 'mpeg2' } })
    const mpeg1 = bytes([0, 0, 1, 0xBA, 0x21], zeros(7), [0, 0, 1, 0xE0, 0, 20], seq, zeros(40))
    expect(sniffVideo(mpeg1).video?.codec).toBe('mpeg1')
  })
})

describe('sniffVideo: FLV, Ogg and the rest', () => {
  const flv = (codecByte: number) => bytes('FLV', [1, 0x05], u32(9), u32(0), [18], [0, 0, 4], zeros(4), zeros(3), zeros(4), u32(15), [9], [0, 0, 5], zeros(4), zeros(3), [codecByte, 0, 0, 0, 0])

  it('reads the first video tag\'s codec', () => {
    expect(sniffVideo(flv(0x12))).toMatchObject({ container: 'flv', video: { codec: 'h263', tag: 'Sorenson Spark' } })
    expect(sniffVideo(flv(0x17)).video?.codec).toBe('h264')
    expect(describeVideo(sniffVideo(flv(0x14)))?.short).toBe('VP6')
  })

  it('finds Theora in an Ogg file\'s first pages', () => {
    const page = (packet: Uint8Array) => bytes('OggS', [0, 0x02], zeros(20), [1, packet.length], packet)
    const file = bytes(page(bytes([0x01], 'vorbis', zeros(20))), page(bytes([0x80], 'theora', zeros(30))))
    expect(sniffVideo(file)).toMatchObject({ container: 'ogg', video: { codec: 'theora' } })
  })

  it('knows nothing of an MP3 or a few stray bytes', () => {
    expect(sniffVideo(bytes('ID3', [4, 0, 0, 0, 0, 0, 0], zeros(100)))).toEqual({ container: null })
    expect(sniffVideo(bytes([1, 2, 3]))).toEqual({ container: null })
    expect(sniffVideo(bytes(ftyp('isom'), [0, 0, 0, 40], 'moov', zeros(10)))).toMatchObject({ container: 'mp4' })
  })
})

// ─── Whether it plays, and what to say ─────────────────────────────────────

describe('canPlayHere', () => {
  const hevc = sniffVideo(bytes(ftyp('isom'), box('moov', trak('vide', entry('hvc1', hvcC(2, 1, 10))))))

  it('asks the browser about HEVC, with the file\'s own codec string', () => {
    const asked: string[] = []
    expect(canPlayHere(hevc, (t) => {
      asked.push(t)
      return ''
    })).toBe(false)
    expect(asked[0]).toBe('video/mp4; codecs="hvc1.2.6.L120.90"')
    expect(canPlayHere(hevc, () => 'probably')).toBe(true)
    expect(canPlayHere(hevc)).toBeNull()
    expect(playableHere(hevc)).toBe('gpu')
  })

  it('goes by the table for the rest', () => {
    const h264 = sniffVideo(bytes(ftyp('isom'), box('moov', trak('vide', entry('avc1', avcC(100))))))
    expect(canPlayHere(h264)).toBe(true)
    const mpeg4 = sniffVideo(bytes(ftyp('isom'), box('moov', trak('vide', entry('mp4v')))))
    expect(canPlayHere(mpeg4, () => 'probably')).toBe(false)
  })
})

describe('explainNoPicture', () => {
  const sniffOf = (format: string, ...kids: Uint8Array[]) => sniffVideo(bytes(ftyp('isom'), box('moov', trak('vide', entry(format, ...kids)))))

  it('says what HEVC needs, and how to convert it', () => {
    const n = explainNoPicture(sniffOf('hvc1', hvcC(1, 1, 8)), false, 'D:/Videos/clip.mkv')
    expect(n).toMatchObject({ short: 'HEVC', hevc: true, failed: false, title: 'No picture: this video is HEVC' })
    expect(n.detail).toContain('graphics card can\'t decode this kind of HEVC')
    expect(n.detail).toContain('HandBrake')
    expect(n.command).toBe('ffmpeg -i "clip.mkv" -c:v libx264 -crf 18 -c:a aac "clip.mp4"')
  })

  it('names what will not open, and blames the file when its codec plays here', () => {
    expect(explainNoPicture(sniffOf('apcn'), true, 'a.mov').title).toBe('Can\'t play this video: it\'s ProRes')
    const damaged = explainNoPicture(sniffOf('avc1', avcC(100)), true, 'a.mp4')
    expect(damaged.detail).toContain('damaged')
    expect(damaged.command).toBeNull()
    expect(explainNoPicture({ container: null }, true, 'x.rmvb').title).toBe('Can\'t play this video')
  })

  it('writes an ffmpeg line that does not overwrite an MP4', () => {
    expect(convertCommand('clip.mp4')).toBe('ffmpeg -i "clip.mp4" -c:v libx264 -crf 18 -c:a aac "clip (H.264).mp4"')
  })
})
