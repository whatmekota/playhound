/**
 * Zip archives too big to hold in one piece: a backup with plugins' files
 * (playmate keeps 3D models of tens of MB each) runs to hundreds of MB.
 *
 * As one JSON string that's past what a JS engine allows (a string tops out
 * at 2^29 − 24 characters on 64-bit V8, 2^28 − 16 on 32-bit, which an Android
 * WebView can be: "Invalid string length"), and one ArrayBuffer that size may
 * not be had on a phone either. So:
 *
 * - ZipWriter makes the archive as a Blob from parts: each file goes in as it
 *   is given (bytes, or a Blob, which stays where the browser keeps it), with
 *   its CRC-32 worked out a slice at a time. Nothing is compressed (a model or
 *   a sound hardly would be), so there is nothing to hold while it shrinks.
 * - openZip reads a Blob or File a file at a time (Blob.slice), never the
 *   whole archive: the central directory from the end, then each file's bytes
 *   when they're asked for, checked against their CRC. It also reads files a
 *   zip program compressed (deflate), in case a backup was unpacked and packed
 *   again.
 *
 * No zip64: sizes and offsets are 32-bit, so an archive stops short of 4 GB
 * and 65,535 files; ZipTooBig says so before anything is made. No encryption,
 * no spanning. src/plugins/zip.ts reads a plugin's (small) zip all at once.
 */

const LOC_SIG = 0x04034B50
const CEN_SIG = 0x02014B50
const EOCD_SIG = 0x06054B50
/** The most a 32-bit size or offset says. */
export const ZIP_MAX_BYTES = 0xFFFFFFFF
const MAX_FILES = 0xFFFF
/** A Blob is read this much at a time, for its CRC. */
const SLICE = 4 * 1024 * 1024
/** Bit 11: names are UTF-8. */
const UTF8_NAMES = 0x0800

// ─── Bytes of a Blob ─────────────────────────────────────────────────────────

/** A Blob's bytes; through FileReader where a Blob has no arrayBuffer() (older WebViews). */
export function blobBytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof blob.arrayBuffer === 'function')
    return blob.arrayBuffer().then(b => new Uint8Array(b))
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(blob)
  })
}

/** A Blob's text, as UTF-8. */
export async function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function')
    return blob.text()
  return new TextDecoder().decode(await blobBytes(blob))
}

// ─── CRC-32 ──────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++)
      c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

/** CRC-32 (the zip one) of `bytes`, carrying on from `crc`: 0 to start, a previous answer to continue. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc
  for (let i = 0; i < bytes.length; i++)
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8)
  return ~c >>> 0
}

// ─── Writing ─────────────────────────────────────────────────────────────────

/** The archive would pass what a zip without zip64 can say: 4 GB, or 65,535 files. */
export class ZipTooBig extends Error {
  constructor(what: 'bytes' | 'files') {
    super(what === 'bytes' ? 'The zip would be over 4 GB' : 'The zip would have more than 65,535 files')
    this.name = 'ZipTooBig'
  }
}

function dosTime(d: Date): number {
  return (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)
}

function dosDate(d: Date): number {
  return (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
}

/**
 * A zip made a file at a time, stored (no compression), as a Blob. A file's
 * bytes are handed over as they are: a Blob stays a Blob (on disk, where the
 * browser keeps a big one), and bytes go into a Blob of their own straight
 * away, so what the page holds is one file at most, never the archive.
 */
export class ZipWriter {
  private parts: BlobPart[] = []
  private central: Uint8Array[] = []
  private centralBytes = 0
  private offset = 0
  private names = new Set<string>()
  private time: number
  private date: number

  /** `limit`: the biggest the archive may be (4 GB; lower only in tests). */
  constructor(private limit = ZIP_MAX_BYTES, when = new Date()) {
    this.time = dosTime(when)
    this.date = dosDate(when)
  }

  /** How big the archive is so far, with its directory. */
  get size(): number {
    return this.offset + this.centralBytes + 22
  }

  /** How many files it holds. */
  get count(): number {
    return this.names.size
  }

  /**
   * Add a file: its bytes, in one piece or several. Throws ZipTooBig when
   * the archive would pass its limit, before anything of it goes in.
   */
  async add(path: string, data: Uint8Array | Blob | (Uint8Array | Blob)[]): Promise<void> {
    if (this.names.has(path))
      throw new Error(`${path} is in the zip already`)
    if (this.names.size >= MAX_FILES)
      throw new ZipTooBig('files')
    const chunks = Array.isArray(data) ? data : [data]
    const name = new TextEncoder().encode(path)
    let size = 0
    for (const c of chunks)
      size += c instanceof Blob ? c.size : c.byteLength
    // This file, its line in the directory, and the directory's end, all inside the limit.
    if (this.offset + 30 + name.length + size + this.centralBytes + 46 + name.length + 22 > this.limit)
      throw new ZipTooBig('bytes')

    let crc = 0
    const parts: BlobPart[] = []
    for (const c of chunks) {
      if (c instanceof Blob) {
        for (let at = 0; at < c.size; at += SLICE)
          crc = crc32(await blobBytes(c.slice(at, at + SLICE)), crc)
        parts.push(c)
      }
      else {
        crc = crc32(c, crc)
        parts.push(new Blob([c as Uint8Array<ArrayBuffer>]))
      }
    }

    const local = new Uint8Array(30 + name.length)
    const l = new DataView(local.buffer)
    l.setUint32(0, LOC_SIG, true)
    l.setUint16(4, 10, true) // version needed: 1.0, stored
    l.setUint16(6, UTF8_NAMES, true)
    l.setUint16(8, 0, true) // stored
    l.setUint16(10, this.time, true)
    l.setUint16(12, this.date, true)
    l.setUint32(14, crc, true)
    l.setUint32(18, size, true)
    l.setUint32(22, size, true)
    l.setUint16(26, name.length, true)
    l.setUint16(28, 0, true)
    local.set(name, 30)

    const cen = new Uint8Array(46 + name.length)
    const c = new DataView(cen.buffer)
    c.setUint32(0, CEN_SIG, true)
    c.setUint16(4, 20, true) // made by: 2.0
    c.setUint16(6, 10, true)
    c.setUint16(8, UTF8_NAMES, true)
    c.setUint16(10, 0, true)
    c.setUint16(12, this.time, true)
    c.setUint16(14, this.date, true)
    c.setUint32(16, crc, true)
    c.setUint32(20, size, true)
    c.setUint32(24, size, true)
    c.setUint16(28, name.length, true)
    // extra, comment, disk, attributes: all 0
    c.setUint32(42, this.offset, true)
    cen.set(name, 46)

    this.parts.push(new Blob([local]), ...parts)
    this.central.push(cen)
    this.centralBytes += cen.length
    this.offset += local.length + size
    this.names.add(path)
  }

  /** The archive, done. */
  finish(type = 'application/zip'): Blob {
    const end = new Uint8Array(22)
    const e = new DataView(end.buffer)
    e.setUint32(0, EOCD_SIG, true)
    e.setUint16(8, this.names.size, true)
    e.setUint16(10, this.names.size, true)
    e.setUint32(12, this.centralBytes, true)
    e.setUint32(16, this.offset, true)
    return new Blob([...this.parts, ...this.central.map(c => c as Uint8Array<ArrayBuffer>), end], { type })
  }
}

// ─── Reading ─────────────────────────────────────────────────────────────────

/** A file in an archive, as its directory tells it. */
export interface ZipItem {
  path: string
  /** 0 stored, 8 deflated. */
  method: number
  crc: number
  /** Its bytes, unpacked. */
  size: number
  /** Its bytes in the archive. */
  packed: number
  /** Where its local header starts. */
  offset: number
}

/** A file's bytes don't match what the archive says of them: cut short or changed. */
export class ZipDamaged extends Error {
  constructor(path: string) {
    super(`${path} is damaged in the zip`)
    this.name = 'ZipDamaged'
  }
}

/** A file the archive doesn't have. */
export class ZipMissing extends Error {
  constructor(path: string) {
    super(`${path} isn't in the zip`)
    this.name = 'ZipMissing'
  }
}

export interface ZipArchive {
  /** Its files (folders left out), by path with forward slashes. */
  readonly items: ReadonlyMap<string, ZipItem>
  /** One file's bytes, checked against its CRC. */
  bytes: (path: string) => Promise<Uint8Array<ArrayBuffer>>
  /** One file as UTF-8 text. */
  text: (path: string) => Promise<string>
}

/** Does this start like a zip (a local header, or the end of an empty one)? */
export function looksLikeZip(head: Uint8Array): boolean {
  if (head.length < 4)
    return false
  const sig = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, true)
  return sig === LOC_SIG || sig === EOCD_SIG
}

/** Deflated bytes (zip method 8) unpacked, with the browser's own DecompressionStream. */
export async function inflate(raw: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(raw)
      c.close()
    },
  }).pipeThrough(new DecompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>).getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done)
      break
    parts.push(value)
    size += value.length
  }
  const out = new Uint8Array(size)
  let p = 0
  for (const part of parts) {
    out.set(part, p)
    p += part.length
  }
  return out
}

/**
 * Open an archive without reading it: its directory now (from the end of
 * the Blob), each file's bytes when asked for.
 */
export async function openZip(blob: Blob): Promise<ZipArchive> {
  // The end record sits in the last 22 bytes plus up to 64 KiB of comment.
  const tailAt = Math.max(0, blob.size - 22 - 0xFFFF)
  const tail = await blobBytes(blob.slice(tailAt))
  const tv = new DataView(tail.buffer)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd < 0)
    throw new Error('Not a zip file')
  const count = tv.getUint16(eocd + 10, true)
  const dirSize = tv.getUint32(eocd + 12, true)
  const dirAt = tv.getUint32(eocd + 16, true)
  if (dirAt === ZIP_MAX_BYTES || dirSize === ZIP_MAX_BYTES)
    throw new Error('This zip is too big to read here (zip64)')
  if (dirAt + dirSize > blob.size)
    throw new Error('Damaged zip (cut short)')

  const dir = await blobBytes(blob.slice(dirAt, dirAt + dirSize))
  const dv = new DataView(dir.buffer)
  const decoder = new TextDecoder()
  const items = new Map<string, ZipItem>()
  let p = 0
  for (let n = 0; n < count; n++) {
    if (p + 46 > dir.length || dv.getUint32(p, true) !== CEN_SIG)
      throw new Error('Damaged zip (central directory)')
    const flags = dv.getUint16(p + 8, true)
    const method = dv.getUint16(p + 10, true)
    const crc = dv.getUint32(p + 16, true)
    const packed = dv.getUint32(p + 20, true)
    const size = dv.getUint32(p + 24, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const offset = dv.getUint32(p + 42, true)
    const path = decoder.decode(dir.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/')
    p += 46 + nameLen + extraLen + commentLen
    if (path.endsWith('/') || flags & 1)
      continue
    items.set(path, { path, method, crc, size, packed, offset })
  }

  async function bytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
    const item = items.get(path)
    if (!item)
      throw new ZipMissing(path)
    const head = await blobBytes(blob.slice(item.offset, item.offset + 30))
    const hv = new DataView(head.buffer)
    if (head.length < 30 || hv.getUint32(0, true) !== LOC_SIG)
      throw new ZipDamaged(path)
    const start = item.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
    const raw = await blobBytes(blob.slice(start, start + item.packed))
    if (raw.length !== item.packed)
      throw new ZipDamaged(path)
    let data: Uint8Array<ArrayBuffer>
    if (item.method === 0)
      data = raw
    else if (item.method === 8)
      data = await inflate(raw).catch(() => { throw new ZipDamaged(path) })
    else
      throw new Error(`${path}: compression method ${item.method} is not supported`)
    if (data.length !== item.size || crc32(data) !== item.crc)
      throw new ZipDamaged(path)
    return data
  }

  return {
    items,
    bytes,
    text: async path => new TextDecoder().decode(await bytes(path)),
  }
}
