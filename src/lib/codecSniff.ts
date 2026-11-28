/**
 * Which video codec a file holds, read from its own bytes: the head (the
 * first couple of MB), and where its index is when that is further on (an
 * MP4 whose moov comes after the picture data, at the end). For saying why
 * a video shows no picture or won't play at all, by name: "HEVC", "WMV",
 * "Xvid", instead of a black screen or a crossed-out camera.
 *
 * - MP4 / MOV: the boxes, down to each track's sample entries in stsd
 *   (never a search for "avc1" or "hvc1": those are ftyp brands too).
 * - Matroska / WebM: each TrackEntry's CodecID (and for V_MS/VFW/FOURCC the
 *   fourcc in its CodecPrivate).
 * - AVI: the video stream's strf (or strh) fourcc.
 * - ASF / WMV: the video Stream Properties' fourcc.
 * - MPEG-TS: the stream types in the PMT. MPEG-PS: MPEG-1 or MPEG-2.
 * - FLV: the first video tag's codec. Ogg: Theora. RealMedia.
 *
 * Pure: bytes in, an answer out. sniffBlob() does the reading.
 */

export type Container = 'mp4' | 'matroska' | 'webm' | 'avi' | 'asf' | 'mpeg-ps' | 'mpeg-ts' | 'flv' | 'ogg' | 'realmedia'

export type Codec
  = | 'h264' | 'hevc' | 'av1' | 'vp8' | 'vp9' | 'vvc'
    | 'mpeg4' | 'msmpeg4' | 'mpeg1' | 'mpeg2' | 'h263' | 'wmv' | 'vc1'
    | 'prores' | 'mjpeg' | 'dnxhd' | 'dv' | 'theora' | 'realvideo' | 'vp6' | 'flashsv' | 'cinepak' | 'other'

export interface VideoTrack {
  codec: Codec
  /** As the file writes it: "hvc1", "V_MPEGH/ISO/HEVC", "XVID", "WMV3", "stream type 0x02". */
  tag: string
  /** From the decoder's setup, where the file has one (H.264, HEVC). */
  bitDepth?: number
  chroma?: 400 | 420 | 422 | 444
  /** HEVC: 1 Main, 2 Main 10, 4 Range extensions (4:2:2, 4:4:4, 12-bit). H.264: profile_idc. */
  profile?: number
  /** The RFC 6381 codec string, for canPlayType: "avc1.640028", "hvc1.2.4.L120.B0". */
  codecString?: string
}

export interface Sniff {
  /** Null: not a format this knows (an audio file, or something odd). */
  container: Container | null
  /**
   * The video track. Null when the file has none (sound only); undefined
   * when it was not in the bytes read.
   */
  video?: VideoTrack | null
  /** Where in the file the rest of the index is, when it was not in the bytes read. */
  readAt?: number
}

/** Bytes from somewhere in the file. */
export interface Chunk {
  at: number
  bytes: Uint8Array
}

// ─── Reading bytes ─────────────────────────────────────────────────────────

/** Thrown when a parser needs bytes it was not given; `at` is where. */
class Missing extends Error {
  readonly at: number
  constructor(at: number) {
    super(`no bytes at ${at}`)
    this.at = at
  }
}

class Bytes {
  readonly chunks: Chunk[]
  readonly size: number
  constructor(chunks: Chunk[], size: number) {
    this.chunks = chunks
    this.size = size
  }

  private chunk(at: number, n: number): Chunk | null {
    for (const c of this.chunks) {
      if (at >= c.at && at + n <= c.at + c.bytes.length)
        return c
    }
    return null
  }

  has(at: number, n = 1): boolean {
    return this.chunk(at, n) !== null
  }

  /** `n` bytes at `at`; throws Missing when they were not read. */
  get(at: number, n: number): Uint8Array {
    const c = this.chunk(at, n)
    if (!c)
      throw new Missing(at)
    return c.bytes.subarray(at - c.at, at - c.at + n)
  }

  u8(at: number): number {
    return this.get(at, 1)[0]
  }

  u16(at: number): number {
    const b = this.get(at, 2)
    return (b[0] << 8) | b[1]
  }

  u24(at: number): number {
    const b = this.get(at, 3)
    return (b[0] << 16) | (b[1] << 8) | b[2]
  }

  u32(at: number): number {
    const b = this.get(at, 4)
    return ((b[0] << 24) >>> 0) + ((b[1] << 16) | (b[2] << 8) | b[3])
  }

  u64(at: number): number {
    return this.u32(at) * 2 ** 32 + this.u32(at + 4)
  }

  u16le(at: number): number {
    const b = this.get(at, 2)
    return b[0] | (b[1] << 8)
  }

  u32le(at: number): number {
    const b = this.get(at, 4)
    return (b[0] | (b[1] << 8) | (b[2] << 16)) + ((b[3] << 24) >>> 0)
  }

  u64le(at: number): number {
    return this.u32le(at) + this.u32le(at + 4) * 2 ** 32
  }

  str(at: number, n: number): string {
    return String.fromCharCode(...this.get(at, n))
  }

  /** Whether the bytes at `at` are `sig` (false where they were not read). */
  is(at: number, sig: readonly number[]): boolean {
    if (!this.has(at, sig.length))
      return false
    const b = this.get(at, sig.length)
    return sig.every((x, i) => b[i] === x)
  }
}

const PRINTABLE = /^[\x20-\x7E]{4}$/

function hex2(n: number): string {
  return n.toString(16).toUpperCase().padStart(2, '0')
}

// ─── MP4 / MOV ─────────────────────────────────────────────────────────────

/** Boxes an ISO BMFF or QuickTime file can open with. */
const MP4_FIRST = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pnot', 'uuid', 'styp'])

const MP4_CODECS: Record<string, Codec> = {
  avc1: 'h264',
  avc2: 'h264',
  avc3: 'h264',
  avc4: 'h264',
  hvc1: 'hevc',
  hev1: 'hevc',
  dvh1: 'hevc', // Dolby Vision on HEVC
  dvhe: 'hevc',
  av01: 'av1',
  vp08: 'vp8',
  vp09: 'vp9',
  vvc1: 'vvc',
  vvi1: 'vvc',
  mp4v: 'mpeg4',
  s263: 'h263',
  h263: 'h263',
  apch: 'prores',
  apcn: 'prores',
  apcs: 'prores',
  apco: 'prores',
  ap4h: 'prores',
  ap4x: 'prores',
  jpeg: 'mjpeg',
  mjpa: 'mjpeg',
  mjpb: 'mjpeg',
  mp1v: 'mpeg1',
  mp2v: 'mpeg2',
  AVdn: 'dnxhd',
  AVdh: 'dnxhd',
  cvid: 'cinepak',
  WMV3: 'wmv',
  WVC1: 'vc1',
}

function mp4Codec(format: string): Codec | null {
  if (MP4_CODECS[format])
    return MP4_CODECS[format]
  if (/^(?:hdv[1-9a-f]|xdv.|xd5.|mx[345][np])$/.test(format))
    return 'mpeg2'
  if (/^(?:dvc |dvcp|dvpp|dv5n|dv5p|dvh[2356pq])$/.test(format))
    return 'dv'
  return null
}

/** Audio, text and timecode sample entries: not a picture. */
const MP4_NOT_VIDEO = /^(?:mp4a|ac-3|ec-3|ac-4|Opus|fLaC|alac|lpcm|sowt|twos|ulaw|alaw|ima4|samr|sawb|mp3 |\.mp3|tx3g|text|wvtt|stpp|c608|c708|tmcd|rtp |mett|metx)$/

interface Box {
  type: string
  start: number
  /** Where its contents begin (after the header). */
  body: number
  end: number
}

/**
 * The boxes in [start, end), from their headers. Stops at the first header
 * that was not read; a box whose size makes no sense ends the list.
 */
function* boxes(src: Bytes, start: number, end: number): Generator<Box> {
  let pos = start
  while (pos + 8 <= end) {
    let size = src.u32(pos)
    const type = src.str(pos + 4, 4)
    let body = pos + 8
    if (size === 1) {
      size = src.u64(pos + 8)
      body = pos + 16
    }
    else if (size === 0) {
      size = end - pos
    }
    if (size < body - pos || !PRINTABLE.test(type))
      return
    yield { type, start: pos, body, end: Math.min(pos + size, end) }
    pos += size
  }
}

function child(src: Bytes, parent: Box, type: string): Box | null {
  for (const b of boxes(src, parent.body, parent.end)) {
    if (b.type === type)
      return b
  }
  return null
}

/** Reverse the bits of a 32-bit number (the HEVC codec string writes its compatibility flags that way). */
function reverse32(n: number): number {
  let r = 0
  for (let i = 0; i < 32; i++) {
    r = (r * 2) + (n & 1)
    n >>>= 1
  }
  return r
}

const CHROMA = [400, 420, 422, 444] as const

/** HEVCDecoderConfigurationRecord (hvcC, and Matroska's CodecPrivate for HEVC). */
function readHvcc(b: Uint8Array, sample: string): Partial<VideoTrack> {
  if (b.length < 19)
    return {}
  const space = b[1] >> 6
  const tier = (b[1] >> 5) & 1
  const profile = b[1] & 0x1F
  const compat = ((b[2] << 24) >>> 0) + ((b[3] << 16) | (b[4] << 8) | b[5])
  const constraints = [...b.subarray(6, 12)]
  while (constraints.length > 1 && constraints.at(-1) === 0)
    constraints.pop()
  const level = b[12]
  const codecString = [
    sample === 'hev1' ? 'hev1' : 'hvc1',
    `${['', 'A', 'B', 'C'][space]}${profile}`,
    reverse32(compat).toString(16).toUpperCase(),
    `${tier ? 'H' : 'L'}${level}`,
    ...constraints.map(hex2),
  ].join('.')
  return {
    profile,
    chroma: CHROMA[b[16] & 3],
    bitDepth: (b[17] & 7) + 8,
    codecString,
  }
}

/** AVCDecoderConfigurationRecord (avcC, and Matroska's CodecPrivate for H.264). */
function readAvcc(b: Uint8Array): Partial<VideoTrack> {
  if (b.length < 4)
    return {}
  const profile = b[1]
  const out: Partial<VideoTrack> = { profile, codecString: `avc1.${hex2(b[1])}${hex2(b[2])}${hex2(b[3])}` }
  // The high profiles say their chroma and bit depth after the parameter sets.
  if ([100, 110, 122, 144, 244].includes(profile)) {
    let p = 5
    const sps = (b[p++] ?? 0) & 0x1F
    for (let i = 0; i < sps && p + 2 <= b.length; i++)
      p += 2 + ((b[p] << 8) | b[p + 1])
    const pps = b[p++] ?? 0
    for (let i = 0; i < pps && p + 2 <= b.length; i++)
      p += 2 + ((b[p] << 8) | b[p + 1])
    if (p + 3 <= b.length) {
      out.chroma = CHROMA[b[p] & 3]
      out.bitDepth = (b[p + 1] & 7) + 8
    }
    else {
      out.chroma = profile === 122 ? 422 : profile === 244 ? 444 : 420
      out.bitDepth = profile === 100 ? 8 : 10
    }
  }
  return out
}

/** An MPEG-4 descriptor's length (1 to 4 bytes, 7 bits each). */
function descLength(b: Uint8Array, p: number): [number, number] {
  let n = 0
  for (let i = 0; i < 4 && p < b.length; i++) {
    const x = b[p++]
    n = (n << 7) | (x & 0x7F)
    if (!(x & 0x80))
      break
  }
  return [n, p]
}

/** mp4v's esds: its objectTypeIndication tells MPEG-4 Part 2 from MPEG-2, MPEG-1 and JPEG. */
function esdsCodec(b: Uint8Array): Codec | null {
  let p = 4 // version and flags
  if (b[p++] !== 0x03) {
    return null
  }[, p] = descLength(b, p)
  const flags = b[p + 2]
  p += 3
  if (flags & 0x80)
    p += 2
  if (flags & 0x40)
    p += 1 + (b[p] ?? 0)
  if (flags & 0x20)
    p += 2
  if (b[p++] !== 0x04) {
    return null
  }[, p] = descLength(b, p)
  const oti = b[p]
  if (oti === 0x20)
    return 'mpeg4'
  if (oti >= 0x60 && oti <= 0x65)
    return 'mpeg2'
  if (oti === 0x6A)
    return 'mpeg1'
  if (oti === 0x6C)
    return 'mjpeg'
  if (oti === 0x21)
    return 'h264'
  return null
}

/** The size of a VisualSampleEntry before its own boxes. */
const VISUAL_ENTRY = 8 + 78

function mp4SampleEntry(src: Bytes, entry: Box, inVideoTrack: boolean): VideoTrack | null {
  let format = entry.type
  const kids = entry.start + VISUAL_ENTRY
  let tag = format
  // Encrypted: the original format is in sinf/frma.
  if (format === 'encv') {
    for (const b of boxes(src, kids, entry.end)) {
      if (b.type !== 'sinf')
        continue
      const frma = child(src, b, 'frma')
      if (frma) {
        format = src.str(frma.body, 4)
        tag = `encv (${format})`
      }
    }
  }
  const codec = mp4Codec(format)
  if (!codec) {
    if (!inVideoTrack || MP4_NOT_VIDEO.test(format))
      return null
    return { codec: 'other', tag }
  }
  const track: VideoTrack = { codec, tag }
  try {
    for (const b of boxes(src, kids, entry.end)) {
      if (codec === 'hevc' && b.type === 'hvcC')
        Object.assign(track, readHvcc(src.get(b.body, Math.min(b.end - b.body, 64)), format))
      else if (codec === 'h264' && b.type === 'avcC')
        Object.assign(track, readAvcc(src.get(b.body, Math.min(b.end - b.body, 1024))))
      else if (codec === 'mpeg4' && b.type === 'esds')
        track.codec = esdsCodec(src.get(b.body, Math.min(b.end - b.body, 64))) ?? 'mpeg4'
    }
  }
  catch (err) {
    // The decoder setup was cut off: the codec is known, the details are not.
    if (!(err instanceof Missing))
      throw err
  }
  return track
}

/** The video track in a moov; null when it has none. */
function mp4Moov(src: Bytes, moov: Box): VideoTrack | null {
  for (const trak of boxes(src, moov.body, moov.end)) {
    if (trak.type !== 'trak')
      continue
    const mdia = child(src, trak, 'mdia')
    if (!mdia)
      continue
    let handler: string | null = null
    let minf: Box | null = null
    for (const b of boxes(src, mdia.body, mdia.end)) {
      if (b.type === 'hdlr')
        handler = src.str(b.body + 8, 4)
      else if (b.type === 'minf')
        minf = b
    }
    if ((handler && handler !== 'vide') || !minf)
      continue
    const stbl = child(src, minf, 'stbl')
    const stsd = stbl && child(src, stbl, 'stsd')
    if (!stsd)
      continue
    for (const entry of boxes(src, stsd.body + 8, stsd.end)) {
      const track = mp4SampleEntry(src, entry, handler === 'vide')
      if (track)
        return track
    }
  }
  return null
}

function sniffMp4(src: Bytes): Sniff {
  const out: Sniff = { container: 'mp4' }
  let walked = 0
  try {
    for (const b of boxes(src, 0, src.size)) {
      walked = b.end
      if (b.type === 'moov') {
        out.video = mp4Moov(src, b)
        return out
      }
      if (b.type === 'moof')
        break
    }
    // The walk stopped at a header that made no sense, short of the end.
    if (walked > 0 && walked + 8 <= src.size)
      out.readAt = walked
  }
  catch (err) {
    if (!(err instanceof Missing))
      throw err
    // A box header, or the moov's insides, not read yet: read there next.
    out.readAt = err.at
  }
  // A moov the walk could not reach: look for one in the bytes read past the
  // head (the tail). Only a video track found that way counts: "moov" can
  // turn up by chance in the picture data.
  for (const c of src.chunks) {
    if (c.at === 0)
      continue
    for (let i = c.bytes.length - 8; i >= 4; i--) {
      if (c.bytes[i] !== 0x6D || src.str(c.at + i, 4) !== 'moov')
        continue
      const start = c.at + i - 4
      const size = src.u32(start)
      if (size < 8 || start + size > src.size)
        continue
      try {
        const track = mp4Moov(src, { type: 'moov', start, body: start + 8, end: start + size })
        if (track) {
          out.video = track
          delete out.readAt
          return out
        }
      }
      catch (err) {
        if (!(err instanceof Missing))
          throw err
      }
    }
  }
  return out
}

// ─── Matroska / WebM ───────────────────────────────────────────────────────

const MKV = {
  EBML: 0x1A45DFA3,
  DocType: 0x4282,
  Segment: 0x18538067,
  SeekHead: 0x114D9B74,
  Seek: 0x4DBB,
  SeekID: 0x53AB,
  SeekPosition: 0x53AC,
  Tracks: 0x1654AE6B,
  TrackEntry: 0xAE,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63A2,
  Cluster: 0x1F43B675,
} as const

interface Element {
  id: number
  /** Where its data begins. */
  data: number
  /** Where it ends; Infinity for an unknown size. */
  end: number
}

/** An EBML element's header at `at`. */
function element(src: Bytes, at: number): Element {
  const first = src.u8(at)
  let idLen = 1
  while (idLen <= 4 && !(first & (0x80 >> (idLen - 1))))
    idLen++
  if (idLen > 4)
    throw new RangeError('not an EBML id')
  let id = 0
  for (let i = 0; i < idLen; i++)
    id = id * 256 + src.u8(at + i)
  const s = src.u8(at + idLen)
  let sizeLen = 1
  while (sizeLen <= 8 && !(s & (0x80 >> (sizeLen - 1))))
    sizeLen++
  if (sizeLen > 8)
    throw new RangeError('not an EBML size')
  let size = s & (0xFF >> sizeLen)
  let unknown = size === (0xFF >> sizeLen)
  for (let i = 1; i < sizeLen; i++) {
    const x = src.u8(at + idLen + i)
    unknown &&= x === 0xFF
    size = size * 256 + x
  }
  const data = at + idLen + sizeLen
  return { id, data, end: unknown ? Infinity : data + size }
}

function* elements(src: Bytes, start: number, end: number): Generator<Element> {
  let pos = start
  while (pos < end && pos < src.size) {
    const e = element(src, pos)
    yield e
    if (e.end === Infinity)
      return
    pos = e.end
  }
}

function uintOf(src: Bytes, e: Element): number {
  let n = 0
  for (let p = e.data; p < e.end; p++)
    n = n * 256 + src.u8(p)
  return n
}

const MKV_CODECS: Record<string, Codec> = {
  'V_MPEG4/ISO/AVC': 'h264',
  'V_MPEGH/ISO/HEVC': 'hevc',
  'V_MPEGI/ISO/VVC': 'vvc',
  'V_AV1': 'av1',
  'V_VP8': 'vp8',
  'V_VP9': 'vp9',
  'V_MPEG4/ISO/SP': 'mpeg4',
  'V_MPEG4/ISO/ASP': 'mpeg4',
  'V_MPEG4/ISO/AP': 'mpeg4',
  'V_MPEG4/MS/V3': 'msmpeg4',
  'V_MPEG1': 'mpeg1',
  'V_MPEG2': 'mpeg2',
  'V_THEORA': 'theora',
  'V_PRORES': 'prores',
  'V_MJPEG': 'mjpeg',
}

function mkvTrack(src: Bytes, entry: Element): VideoTrack | null {
  let type = 0
  let codecId = ''
  let priv: Element | null = null
  for (const e of elements(src, entry.data, entry.end)) {
    if (e.id === MKV.TrackType)
      type = uintOf(src, e)
    else if (e.id === MKV.CodecID)
      codecId = src.str(e.data, e.end - e.data).replace(/\0+$/, '')
    else if (e.id === MKV.CodecPrivate)
      priv = e
  }
  if (type !== 1 && !(type === 0 && codecId.startsWith('V_')))
    return null
  const privBytes = (n: number) => (priv ? src.get(priv.data, Math.min(priv.end - priv.data, n)) : new Uint8Array())
  if (codecId === 'V_MS/VFW/FOURCC') {
    const bih = privBytes(20)
    const fourcc = bih.length >= 20 ? String.fromCharCode(...bih.subarray(16, 20)) : ''
    return { codec: fourccCodec(fourcc) ?? 'other', tag: fourcc ? `${codecId} ${fourcc}` : codecId }
  }
  if (codecId === 'V_QUICKTIME') {
    const desc = privBytes(8)
    const fourcc = desc.length >= 8 ? String.fromCharCode(...desc.subarray(4, 8)) : ''
    return { codec: mp4Codec(fourcc) ?? 'other', tag: fourcc ? `${codecId} ${fourcc}` : codecId }
  }
  if (codecId.startsWith('V_REAL/'))
    return { codec: 'realvideo', tag: codecId }
  const codec = MKV_CODECS[codecId] ?? 'other'
  const track: VideoTrack = { codec, tag: codecId }
  try {
    if (codec === 'hevc')
      Object.assign(track, readHvcc(privBytes(64), 'hvc1'))
    else if (codec === 'h264')
      Object.assign(track, readAvcc(privBytes(1024)))
  }
  catch (err) {
    if (!(err instanceof Missing))
      throw err
  }
  return track
}

function sniffMatroska(src: Bytes): Sniff {
  const head = element(src, 0)
  let container: Container = 'matroska'
  for (const e of elements(src, head.data, head.end)) {
    if (e.id === MKV.DocType && src.str(e.data, e.end - e.data).startsWith('webm'))
      container = 'webm'
  }
  const out: Sniff = { container }
  const tracks = (e: Element): VideoTrack | null => {
    for (const t of elements(src, e.data, e.end)) {
      if (t.id !== MKV.TrackEntry)
        continue
      const track = mkvTrack(src, t)
      if (track)
        return track
    }
    return null
  }
  try {
    const seg = element(src, head.end)
    if (seg.id !== MKV.Segment)
      return out
    let tracksAt: number | null = null
    let stoppedAt: number | null = null
    for (const e of elements(src, seg.data, seg.end)) {
      if (e.id === MKV.Tracks) {
        out.video = tracks(e)
        return out
      }
      if (e.id === MKV.SeekHead) {
        for (const s of elements(src, e.data, e.end)) {
          if (s.id !== MKV.Seek)
            continue
          let id = 0
          let at = -1
          for (const f of elements(src, s.data, s.end)) {
            if (f.id === MKV.SeekID)
              id = uintOf(src, f)
            else if (f.id === MKV.SeekPosition)
              at = uintOf(src, f)
          }
          if (id === MKV.Tracks && at >= 0)
            tracksAt = seg.data + at
        }
      }
      // The picture data: past where the tracks are listed.
      if (e.id === MKV.Cluster)
        break
      if (e.end === Infinity || !src.has(e.end, 8)) {
        stoppedAt = e.end === Infinity ? null : e.end
        break
      }
    }
    // The SeekHead says where the tracks are: there, if it was read.
    if (tracksAt !== null && src.has(tracksAt, 16)) {
      const e = element(src, tracksAt)
      if (e.id === MKV.Tracks) {
        out.video = tracks(e)
        return out
      }
    }
    const next = tracksAt ?? stoppedAt
    if (next !== null)
      out.readAt = next
  }
  catch (err) {
    if (!(err instanceof Missing))
      throw err
    out.readAt = err.at
  }
  return out
}

// ─── AVI ───────────────────────────────────────────────────────────────────

/** Video fourccs, as AVI (and Matroska's VFW tracks, and ASF) write them; upper-cased. */
const FOURCCS: [RegExp, Codec][] = [
  [/^(?:XVID|XVIX|DIVX|DX50|DIVF|MP4V|FMP4|3IV2|M4S2|MP4S|RMP4|BLZ0|DXGM|UMP4|SEDG|WV1F|GEOX)$/, 'mpeg4'],
  [/^(?:DIV3|DIV4|DIV5|DIV6|MP43|MP42|MPG4|AP41|COL1|DVX3|MP41)$/, 'msmpeg4'],
  [/^(?:H264|X264|AVC1|DAVC|VSSH|AVCX|H26L)$/, 'h264'],
  [/^(?:HEVC|HVC1|HEV1|H265|X265)$/, 'hevc'],
  [/^(?:WMV1|WMV2|WMV3|WMVP)$/, 'wmv'],
  [/^(?:WVC1|WMVA|WVP2)$/, 'vc1'],
  [/^(?:MJPG|AVRN|LJPG|JPEG|DMB1|MJPA|MJPB|IJPG)$/, 'mjpeg'],
  [/^(?:MPG1|PIM1|MPEG)$/, 'mpeg1'],
  [/^(?:MPG2|MPGV|EM2V|MMES|HDV.|MX[345][NP])$/, 'mpeg2'],
  [/^(?:H263|U263|M263|S263|I263|X263|VIV1)$/, 'h263'],
  [/^FLV1$/, 'h263'],
  [/^(?:VP6[0-2]|VP6F|VP6A|FLV4)$/, 'vp6'],
  [/^VP80$/, 'vp8'],
  [/^VP90$/, 'vp9'],
  [/^AV01$/, 'av1'],
  [/^CVID$/, 'cinepak'],
  [/^(?:DVSD|DV25|DV50|DVHD|CDVC|DVSL|DVH1|CDVH)$/, 'dv'],
  [/^(?:APCH|APCN|APCS|APCO|AP4H|AP4X)$/, 'prores'],
  [/^(?:AVDN|AVDH)$/, 'dnxhd'],
]

function fourccCodec(fourcc: string): Codec | null {
  const f = fourcc.toUpperCase()
  for (const [re, codec] of FOURCCS) {
    if (re.test(f))
      return codec
  }
  return null
}

/** The fourcc as written, trailing blanks and NULs off; "RGB" for uncompressed (0). */
function cleanFourcc(raw: string): string {
  if (raw === '\0\0\0\0')
    return 'RGB'
  return raw.replace(/[\0 ]+$/, '')
}

function sniffAvi(src: Bytes): Sniff {
  const out: Sniff = { container: 'avi' }
  const riffEnd = Math.min(src.size, 8 + src.u32le(4))
  // RIFF chunks: id, size (little-endian), data, padded to an even length.
  function* chunks(start: number, end: number): Generator<{ id: string, data: number, end: number, list?: string }> {
    let pos = start
    while (pos + 8 <= end) {
      const id = src.str(pos, 4)
      const size = src.u32le(pos + 4)
      if (!PRINTABLE.test(id))
        return
      const data = pos + 8
      yield id === 'LIST' ? { id, data: data + 4, end: data + size, list: src.str(data, 4) } : { id, data, end: data + size }
      pos = data + size + (size & 1)
    }
  }
  try {
    for (const c of chunks(12, riffEnd)) {
      if (c.list !== 'hdrl')
        continue
      out.video = null
      for (const s of chunks(c.data, c.end)) {
        if (s.list !== 'strl')
          continue
        let type = ''
        let handler = ''
        let compression = ''
        for (const x of chunks(s.data, s.end)) {
          if (x.id === 'strh') {
            type = src.str(x.data, 4)
            handler = src.str(x.data + 4, 4)
          }
          else if (x.id === 'strf' && type === 'vids') {
            compression = src.str(x.data + 16, 4)
          }
        }
        if (type !== 'vids')
          continue
        const fromStrf = cleanFourcc(compression)
        const fromStrh = cleanFourcc(handler)
        const codec = fourccCodec(fromStrf) ?? fourccCodec(fromStrh)
        const tag = (codec && fourccCodec(fromStrf) ? fromStrf : fromStrh) || fromStrf || '?'
        out.video = { codec: codec ?? 'other', tag }
        return out
      }
      return out
    }
  }
  catch (err) {
    if (!(err instanceof Missing))
      throw err
    out.readAt = err.at
  }
  return out
}

// ─── ASF / WMV ─────────────────────────────────────────────────────────────

const ASF_HEADER = [0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11, 0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C]
const ASF_STREAM_PROPERTIES = [0x91, 0x07, 0xDC, 0xB7, 0xB7, 0xA9, 0xCF, 0x11, 0x8E, 0xE6, 0x00, 0xC0, 0x0C, 0x20, 0x53, 0x65]
const ASF_VIDEO_MEDIA = [0xC0, 0xEF, 0x19, 0xBC, 0x4D, 0x5B, 0xCF, 0x11, 0xA8, 0xFD, 0x00, 0x80, 0x5F, 0x5C, 0x44, 0x2B]

function sniffAsf(src: Bytes): Sniff {
  const out: Sniff = { container: 'asf' }
  try {
    const end = Math.min(src.size, src.u64le(16))
    const count = src.u32le(24)
    let pos = 30
    for (let i = 0; i < count && pos + 24 <= end; i++) {
      const size = src.u64le(pos + 16)
      if (size < 24)
        break
      if (src.is(pos, ASF_STREAM_PROPERTIES) && src.is(pos + 24, ASF_VIDEO_MEDIA)) {
        // Type-specific data at +78: width, height, flags, format size, then a BITMAPINFOHEADER.
        const fourcc = cleanFourcc(src.str(pos + 78 + 11 + 16, 4))
        out.video = { codec: fourccCodec(fourcc) ?? 'other', tag: fourcc }
        return out
      }
      pos += size
    }
    out.video = null
  }
  catch (err) {
    if (!(err instanceof Missing))
      throw err
    out.readAt = err.at
  }
  return out
}

// ─── MPEG-PS / MPEG-TS ─────────────────────────────────────────────────────

/** An MPEG video elementary stream's sequence header: MPEG-2 when a sequence extension follows. */
function mpegVideoIn(b: Uint8Array): Codec | null {
  for (let i = 0; i + 4 < b.length; i++) {
    if (b[i] !== 0 || b[i + 1] !== 0 || b[i + 2] !== 1 || b[i + 3] !== 0xB3)
      continue
    // The extension (00 00 01 B5, id 1) comes straight after the sequence header and its matrices.
    for (let j = i + 12; j + 4 < Math.min(b.length, i + 12 + 160); j++) {
      if (b[j] === 0 && b[j + 1] === 0 && b[j + 2] === 1 && b[j + 3] === 0xB5 && (b[j + 4] >> 4) === 1)
        return 'mpeg2'
    }
    return 'mpeg1'
  }
  return null
}

function sniffMpegPs(src: Bytes): Sniff {
  const head = src.chunks[0].bytes
  const mpeg2Pack = (src.u8(4) & 0xC0) === 0x40
  const fromStream = mpegVideoIn(head.subarray(0, 1024 * 1024))
  // A program stream with no MPEG video header in its start: by its packs.
  const codec = fromStream ?? (mpeg2Pack ? 'mpeg2' : 'mpeg1')
  return { container: 'mpeg-ps', video: { codec, tag: codec === 'mpeg2' ? 'MPEG-2' : 'MPEG-1' } }
}

const TS_VIDEO: Record<number, Codec> = {
  0x01: 'mpeg1',
  0x02: 'mpeg2',
  0x10: 'mpeg4',
  0x1B: 'h264',
  0x24: 'hevc',
  0x33: 'vvc',
  0xEA: 'vc1',
  0x42: 'other', // AVS
}

/** The packet size and where the first one starts: 188 (TS), or 192 (M2TS, a timestamp before each). */
function tsLayout(src: Bytes): { size: number, first: number } | null {
  for (const [size, first] of [[188, 0], [192, 4], [204, 0]] as const) {
    if ([0, 1, 2].every(k => src.has(first + k * size) && src.u8(first + k * size) === 0x47))
      return { size, first }
  }
  return null
}

function sniffMpegTs(src: Bytes, layout: { size: number, first: number }): Sniff {
  const out: Sniff = { container: 'mpeg-ts' }
  const pmtPids = new Set<number>()
  const head = src.chunks[0]
  const packets = Math.floor((head.bytes.length - layout.first) / layout.size)
  for (let k = 0; k < packets; k++) {
    const p = head.at + layout.first + k * layout.size
    if (src.u8(p) !== 0x47)
      continue
    const pid = ((src.u8(p + 1) & 0x1F) << 8) | src.u8(p + 2)
    if (!(src.u8(p + 1) & 0x40) || (pid !== 0 && !pmtPids.has(pid)))
      continue
    const afc = (src.u8(p + 3) >> 4) & 3
    if (!(afc & 1))
      continue
    let q = p + 4 + (afc & 2 ? 1 + src.u8(p + 4) : 0)
    q += 1 + src.u8(q) // pointer field
    const table = src.u8(q)
    const sectionEnd = Math.min(q + 3 + (((src.u8(q + 1) & 0x0F) << 8) | src.u8(q + 2)) - 4, p + 188)
    if (pid === 0 && table === 0x00) {
      for (let e = q + 8; e + 4 <= sectionEnd; e += 4) {
        if (src.u16(e) !== 0)
          pmtPids.add(src.u16(e + 2) & 0x1FFF)
      }
    }
    else if (table === 0x02) {
      let e = q + 12 + (((src.u8(q + 10) & 0x0F) << 8) | src.u8(q + 11))
      out.video = null
      while (e + 5 <= sectionEnd) {
        const type = src.u8(e)
        const codec = TS_VIDEO[type]
        if (codec) {
          out.video = { codec, tag: `stream type 0x${hex2(type)}` }
          return out
        }
        e += 5 + (((src.u8(e + 3) & 0x0F) << 8) | src.u8(e + 4))
      }
      return out
    }
  }
  return out
}

// ─── FLV, Ogg, RealMedia ───────────────────────────────────────────────────

const FLV_CODECS: Record<number, [Codec, string]> = {
  2: ['h263', 'Sorenson Spark'],
  3: ['flashsv', 'Screen Video'],
  4: ['vp6', 'VP6'],
  5: ['vp6', 'VP6 alpha'],
  6: ['flashsv', 'Screen Video 2'],
  7: ['h264', 'AVC'],
  12: ['hevc', 'HEVC'],
}

function sniffFlv(src: Bytes): Sniff {
  const out: Sniff = { container: 'flv' }
  try {
    let pos = src.u32(5) + 4
    for (let n = 0; n < 64 && pos + 12 <= src.size; n++) {
      const type = src.u8(pos) & 0x1F
      const size = src.u24(pos + 1)
      if (type === 9 && size > 0) {
        const b = src.u8(pos + 11)
        if (b & 0x80) {
          // Enhanced RTMP: a fourcc after the first byte.
          const fourcc = src.str(pos + 12, 4)
          out.video = { codec: mp4Codec(fourcc) ?? 'other', tag: fourcc }
        }
        else {
          const [codec, tag] = FLV_CODECS[b & 0x0F] ?? ['other', `codec ${b & 0x0F}`]
          out.video = { codec, tag }
        }
        return out
      }
      pos += 11 + size + 4
    }
    // The header's flags say whether there is video at all.
    if (!(src.u8(4) & 0x01))
      out.video = null
  }
  catch (err) {
    if (!(err instanceof Missing))
      throw err
    out.readAt = err.at
  }
  return out
}

function sniffOgg(src: Bytes): Sniff {
  const out: Sniff = { container: 'ogg' }
  let pos = 0
  try {
    // The first page of every stream comes first (its BOS flag set).
    while (src.is(pos, [0x4F, 0x67, 0x67, 0x53]) && (src.u8(pos + 5) & 0x02)) {
      const segments = src.u8(pos + 26)
      let body = 0
      for (let i = 0; i < segments; i++)
        body += src.u8(pos + 27 + i)
      const packet = pos + 27 + segments
      if (src.is(packet, [0x80, 0x74, 0x68, 0x65, 0x6F, 0x72, 0x61])) {
        out.video = { codec: 'theora', tag: 'theora' }
        return out
      }
      if (src.is(packet + 1, [0x76, 0x69, 0x64, 0x65, 0x6F])) {
        out.video = { codec: 'other', tag: 'OGM video' }
        return out
      }
      pos = packet + body
    }
    out.video = null
  }
  catch (err) {
    if (!(err instanceof Missing))
      throw err
  }
  return out
}

function sniffRealMedia(src: Bytes): Sniff {
  const head = src.chunks[0].bytes
  for (let i = 0; i + 8 <= head.length; i++) {
    if (head[i] === 0x56 && src.str(i, 4) === 'VIDO')
      return { container: 'realmedia', video: { codec: 'realvideo', tag: src.str(i + 4, 4) } }
  }
  return { container: 'realmedia' }
}

// ─── All of them ───────────────────────────────────────────────────────────

/**
 * The container and video codec, from the file's head and any other chunks
 * read. `size` is the file's (where the last chunk ends, by default).
 */
export function sniffVideo(chunks: Chunk[] | Uint8Array, size?: number): Sniff {
  const list = chunks instanceof Uint8Array ? [{ at: 0, bytes: chunks }] : chunks
  const total = size ?? Math.max(0, ...list.map(c => c.at + c.bytes.length))
  const src = new Bytes(list, total)
  if (!src.has(0, 12))
    return { container: null }
  try {
    if (MP4_FIRST.has(src.str(4, 4)) && (src.u32(0) >= 8 || src.u32(0) === 1))
      return sniffMp4(src)
    if (src.u32(0) === MKV.EBML)
      return sniffMatroska(src)
    if (src.str(0, 4) === 'RIFF' && src.str(8, 4) === 'AVI ')
      return sniffAvi(src)
    if (src.is(0, ASF_HEADER))
      return sniffAsf(src)
    if (src.str(0, 3) === 'FLV' && src.u8(3) === 1)
      return sniffFlv(src)
    if (src.str(0, 4) === 'OggS')
      return sniffOgg(src)
    if (src.str(0, 4) === '.RMF')
      return sniffRealMedia(src)
    if (src.is(0, [0x00, 0x00, 0x01, 0xBA]))
      return sniffMpegPs(src)
    if (src.is(0, [0x00, 0x00, 0x01, 0xB3])) {
      const codec = mpegVideoIn(src.chunks[0].bytes) ?? 'mpeg2'
      return { container: 'mpeg-ps', video: { codec, tag: 'elementary stream' } }
    }
    const ts = tsLayout(src)
    if (ts)
      return sniffMpegTs(src, ts)
  }
  catch (err) {
    // Bytes that say one thing and then make no sense: no answer, not an error.
    if (!(err instanceof Missing) && !(err instanceof RangeError))
      throw err
  }
  return { container: null }
}

const HEAD_BYTES = 2 * 1024 * 1024
const MORE_BYTES = 4 * 1024 * 1024

/**
 * Sniff a file: its first 2 MB, then (up to a few times) 4 MB where the
 * index turned out to be, such as an MP4's moov at the end.
 */
export async function sniffBlob(blob: Blob): Promise<Sniff> {
  const read = async (at: number, n: number): Promise<Chunk> =>
    ({ at, bytes: new Uint8Array(await blob.slice(at, Math.min(blob.size, at + n)).arrayBuffer()) })
  const chunks = [await read(0, HEAD_BYTES)]
  let r = sniffVideo(chunks, blob.size)
  for (let i = 0; i < 3 && r.video === undefined && r.readAt !== undefined; i++) {
    const at = r.readAt
    if (at < 0 || at >= blob.size || chunks.some(c => at >= c.at && at < c.at + c.bytes.length - 64))
      break
    chunks.push(await read(at, MORE_BYTES))
    r = sniffVideo(chunks, blob.size)
  }
  // Still nothing in an MP4: its moov may sit at the very end, past a box the walk could not follow.
  if (r.video === undefined && r.container === 'mp4' && blob.size > HEAD_BYTES) {
    const tailAt = Math.max(0, blob.size - MORE_BYTES)
    if (!chunks.some(c => c.at === tailAt)) {
      chunks.push(await read(tailAt, MORE_BYTES))
      r = sniffVideo(chunks, blob.size)
    }
  }
  return r
}

// ─── Names, and whether it plays here ──────────────────────────────────────

/** Containers Chromium (the desktop app, Chrome, Android's WebView) does not open at all. */
const UNOPENED: ReadonlySet<Container> = new Set(['avi', 'asf', 'mpeg-ps', 'mpeg-ts', 'flv', 'realmedia'])

/** "an AVI file", "a WMV file": the container, for a sentence. */
const CONTAINER_ARTICLE: Partial<Record<Container, string>> = {
  'avi': 'an AVI',
  'asf': 'a WMV',
  'mpeg-ps': 'an MPEG',
  'mpeg-ts': 'an MPEG-TS',
  'flv': 'an FLV',
  'realmedia': 'a RealMedia',
}

const CONTAINER_NAME: Record<Container, string> = {
  'mp4': 'MP4',
  'matroska': 'MKV',
  'webm': 'WebM',
  'avi': 'AVI',
  'asf': 'WMV',
  'mpeg-ps': 'MPEG',
  'mpeg-ts': 'TS',
  'flv': 'FLV',
  'ogg': 'Ogg',
  'realmedia': 'RealMedia',
}

const CODEC_NAME: Record<Codec, [name: string, short: string]> = {
  h264: ['H.264', 'H.264'],
  hevc: ['HEVC (H.265)', 'HEVC'],
  av1: ['AV1', 'AV1'],
  vp8: ['VP8', 'VP8'],
  vp9: ['VP9', 'VP9'],
  vvc: ['VVC (H.266)', 'VVC'],
  mpeg4: ['MPEG-4 Part 2', 'MPEG-4'],
  msmpeg4: ['Microsoft MPEG-4', 'MS MPEG-4'],
  mpeg1: ['MPEG-1', 'MPEG-1'],
  mpeg2: ['MPEG-2', 'MPEG-2'],
  h263: ['H.263', 'H.263'],
  wmv: ['Windows Media Video', 'WMV'],
  vc1: ['VC-1', 'VC-1'],
  prores: ['Apple ProRes', 'ProRes'],
  mjpeg: ['Motion JPEG', 'MJPEG'],
  dnxhd: ['Avid DNxHD', 'DNxHD'],
  dv: ['DV', 'DV'],
  theora: ['Theora', 'Theora'],
  realvideo: ['RealVideo', 'RealVideo'],
  vp6: ['On2 VP6', 'VP6'],
  flashsv: ['Flash Screen Video', 'Flash'],
  cinepak: ['Cinepak', 'Cinepak'],
  other: ['', ''],
}

export interface CodecLabel {
  /** For a sentence: "HEVC (H.265), 10-bit 4:2:2", "Xvid (MPEG-4 Part 2)", "H.264 in an AVI file". */
  name: string
  /** For a badge: "HEVC", "Xvid", "WMV", "AVI". */
  short: string
}

function codecLabel(v: VideoTrack): CodecLabel {
  const tag = v.tag.toUpperCase()
  if (v.codec === 'mpeg4' && /XVID|XVIX/.test(tag))
    return { name: 'Xvid (MPEG-4 Part 2)', short: 'Xvid' }
  if (v.codec === 'mpeg4' && /DIVX|DX50|DIVF/.test(tag))
    return { name: 'DivX (MPEG-4 Part 2)', short: 'DivX' }
  if (v.codec === 'msmpeg4' && /DIV[3-6]|DVX3/.test(tag))
    return { name: 'DivX 3 (Microsoft MPEG-4)', short: 'DivX 3' }
  if (v.codec === 'h263' && /FLV1|SORENSON/.test(tag))
    return { name: 'Sorenson Spark (H.263)', short: 'Sorenson' }
  if (v.codec === 'wmv') {
    const version = { WMV1: ' 7', WMV2: ' 8', WMV3: ' 9' }[tag] ?? ''
    return { name: `Windows Media Video${version}`, short: 'WMV' }
  }
  if (v.codec === 'other') {
    const t = v.tag.replace(/^V_/, '')
    return { name: `the ${t} codec`, short: t.slice(0, 10) }
  }
  const [name, short] = CODEC_NAME[v.codec]
  const detail = [
    v.bitDepth && v.bitDepth > 8 ? `${v.bitDepth}-bit` : '',
    v.chroma && v.chroma !== 420 && v.chroma !== 400 ? `4:${String(v.chroma).slice(1, 2)}:${String(v.chroma).slice(2)}` : '',
  ].filter(Boolean).join(' ')
  return { name: detail ? `${name}, ${detail}` : name, short }
}

/**
 * The words for what a sniff found. Where the container is the trouble
 * (an AVI, a WMV, a TS) and the codec itself would play, it names the
 * container. Null when nothing was found.
 */
export function describeVideo(s: Sniff): CodecLabel | null {
  if (!s.video) {
    return s.container && UNOPENED.has(s.container)
      ? { name: `${CONTAINER_ARTICLE[s.container]} file`, short: CONTAINER_NAME[s.container] }
      : null
  }
  const label = codecLabel(s.video)
  if (s.container && UNOPENED.has(s.container) && ['h264', 'hevc', 'av1', 'vp8', 'vp9'].includes(s.video.codec)) {
    return { name: `${label.name} in ${CONTAINER_ARTICLE[s.container]} file`, short: CONTAINER_NAME[s.container] }
  }
  return label
}

/** Plays here: yes; no; or only through the graphics card's decoder ('gpu': HEVC). */
export type Playable = 'yes' | 'no' | 'gpu'

/** What Chromium does with it, from the table alone. */
export function playableHere(s: Sniff): Playable {
  if (s.container && UNOPENED.has(s.container))
    return 'no'
  const codec = s.video?.codec
  if (codec === 'h264' || codec === 'av1' || codec === 'vp8' || codec === 'vp9')
    return 'yes'
  if (codec === 'hevc')
    return 'gpu'
  return codec ? 'no' : 'yes'
}

/** The type canPlayType is asked about for HEVC, when the file gave no codec string. */
function hevcType(v: VideoTrack): string {
  if (v.codecString)
    return `video/mp4; codecs="${v.codecString.replace(/^hev1/, 'hvc1')}"`
  if (v.profile === 4 || (v.chroma && v.chroma !== 420) || (v.bitDepth ?? 8) > 10)
    return 'video/mp4; codecs="hvc1.4.10.L120.90"'
  return v.bitDepth === 10 ? 'video/mp4; codecs="hvc1.2.4.L120.90"' : 'video/mp4; codecs="hvc1.1.6.L120.90"'
}

/**
 * Whether this app can show the picture here. HEVC asks the browser
 * (canPlayType says "" without a decoder for that kind of HEVC); the rest
 * goes by the table. Null for HEVC with nothing to ask.
 */
export function canPlayHere(s: Sniff, canPlayType?: (type: string) => string): boolean | null {
  const p = playableHere(s)
  if (p !== 'gpu')
    return p === 'yes'
  if (!canPlayType || !s.video)
    return null
  try {
    return canPlayType(hevcType(s.video)) !== ''
  }
  catch {
    return null
  }
}

/** canPlayType of a <video>, where there is a document. */
export function browserCanPlayType(): ((type: string) => string) | undefined {
  if (typeof document === 'undefined')
    return undefined
  const v = document.createElement('video')
  return typeof v.canPlayType === 'function' ? t => v.canPlayType(t) : undefined
}
