/**
 * Plugin storage in a backup file.
 *
 * What a plugin keeps with `ctx.storage` is a structured clone: besides what
 * JSON holds it can be an ArrayBuffer, a typed array, a Blob or File (a
 * plugin's own sounds), a Date, a Map or a Set. A backup is JSON, so each of
 * those is written as a tagged object, `{ $ph: 'bytes', … }`, and read back as
 * what it was. A plain object that has a `$ph` key of its own is wrapped as
 * well, so nothing a plugin stored is ever taken for a tag.
 *
 * What can't be written down (a folder handle, a crypto key) makes the whole
 * value unwritable: `encodeValue` throws, and the backup leaves that one entry
 * out rather than keep half of it.
 *
 * Since 2.4.7 a backup is a zip, and bytes of any size (a 3D model, a sound)
 * go in it as files of their own: given a ByteSink, `encodeValue` hands them
 * over and writes where they went instead, `{ $ph: 'file', path, of, … }`
 * (`of` is what they were: ArrayBuffer, a typed array's name, DataView, Blob
 * or File; or `json` for a whole value written as a file of its own because
 * it is big). Base64 is still written for small ones and always read, so a
 * .json backup from 2.4.6 reads as it did.
 */

import { blobBytes } from './zip'

const TAG = '$ph'

const VIEWS = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
} as const
type ViewName = keyof typeof VIEWS | 'DataView' | 'ArrayBuffer'

export class UnwritableValue extends Error {
  constructor(what: string) {
    super(`A ${what} can't go in a backup file`)
    this.name = 'UnwritableValue'
  }
}

// ─── Base64, a chunk at a time (a sound file is megabytes) ───────────────────

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK)
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(bin)
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++)
    out[i] = bin.charCodeAt(i)
  return out
}

function isPlain(v: object): boolean {
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

// ─── Files in a backup zip ───────────────────────────────────────────────────

/** Where a value's bytes went: a file of its own in the backup zip. */
export interface FileRef {
  $ph: 'file'
  /** The file in the zip: `plugins/<id>/<n>.bin` (or `.json`). */
  path: string
  /** Its bytes. */
  size: number
  /** What it was: ArrayBuffer, DataView, a typed array's name, Blob, File; `json` for a whole value. */
  of: string
  /** A Blob's or File's type. */
  type?: string
  /** A File's name and time. */
  name?: string
  lastModified?: number
}

/**
 * Takes bytes for a file of their own and answers its path, or null to have
 * them written in place as base64 (a few bytes aren't worth a file).
 */
export type ByteSink = (data: Uint8Array | Blob) => Promise<string | null>

/** A file the value needs isn't in the backup (a backup.json taken out of its zip, or a damaged zip). */
export class MissingFile extends Error {
  constructor(path: string) {
    super(`${path} isn't in this backup`)
    this.name = 'MissingFile'
  }
}

export function isFileRef(v: unknown): v is FileRef {
  return !!v && typeof v === 'object' && (v as Record<string, unknown>)[TAG] === 'file' && typeof (v as FileRef).path === 'string'
}

/**
 * The files an encoded value points at, read the way decodeValue reads it:
 * a plugin's own object that happens to look like a pointer (wrapped as
 * `obj`) isn't one.
 */
export function fileRefs(v: unknown, out: FileRef[] = []): FileRef[] {
  if (v === null || typeof v !== 'object')
    return out
  if (Array.isArray(v)) {
    for (const x of v)
      fileRefs(x, out)
    return out
  }
  const o = v as Record<string, unknown>
  const tag = o[TAG]
  if (typeof tag !== 'string') {
    for (const x of Object.values(o))
      fileRefs(x, out)
    return out
  }
  switch (tag) {
    case 'file':
      if (isFileRef(o))
        out.push(o)
      return out
    case 'obj':
      if (o.v && typeof o.v === 'object' && !Array.isArray(o.v)) {
        for (const x of Object.values(o.v))
          fileRefs(x, out)
      }
      return out
    case 'map':
      return fileRefs(o.entries, out)
    case 'set':
      return fileRefs(o.values, out)
    case 'num':
    case 'bigint':
    case 'undef':
    case 'bytes':
    case 'blob':
    case 'date':
    case 'regexp':
      return out
    default:
      for (const x of Object.values(o))
        fileRefs(x, out)
      return out
  }
}

/**
 * About how many bytes a stored value takes in a backup: bytes and files as
 * they are, text by its length, the rest a little each. For the Backup
 * panel's sizes and for telling a large plugin file, not exact.
 */
export function valueSize(v: unknown, seen = new WeakSet<object>()): number {
  switch (typeof v) {
    case 'string':
      return v.length + 2
    case 'number':
      return 8
    case 'boolean':
      return 5
    case 'bigint':
      return v.toString().length
    case 'undefined':
    case 'function':
    case 'symbol':
      return 0
  }
  if (v === null)
    return 4
  const o = v as object
  if (seen.has(o))
    return 0
  seen.add(o)
  if (o instanceof ArrayBuffer)
    return o.byteLength
  if (ArrayBuffer.isView(o))
    return o.byteLength
  if (typeof Blob !== 'undefined' && o instanceof Blob)
    return o.size
  if (o instanceof Date)
    return 24
  let n = 2
  if (Array.isArray(o) || o instanceof Set) {
    for (const x of o)
      n += valueSize(x, seen) + 1
    return n
  }
  if (o instanceof Map) {
    for (const [k, x] of o)
      n += valueSize(k, seen) + valueSize(x, seen) + 2
    return n
  }
  for (const [k, x] of Object.entries(o))
    n += k.length + 4 + valueSize(x, seen)
  return n
}

// ─── Encode ──────────────────────────────────────────────────────────────────

/**
 * A stored value as plain JSON. Throws UnwritableValue for one that has no
 * written form. With a `sink`, bytes it takes go in a file of their own and
 * the value says where (FileRef); one part at a time, so only one file's
 * bytes are being read at once.
 */
export async function encodeValue(v: unknown, sink?: ByteSink): Promise<unknown> {
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return v
    case 'number':
      return Number.isFinite(v) ? v : { [TAG]: 'num', v: String(v) }
    case 'bigint':
      return { [TAG]: 'bigint', v: v.toString() }
    case 'undefined':
      return { [TAG]: 'undef' }
    case 'function':
    case 'symbol':
      throw new UnwritableValue(typeof v)
  }
  if (v === null)
    return null
  const o = v as object
  const each = async (list: Iterable<unknown>) => {
    const out: unknown[] = []
    for (const x of list)
      out.push(await encodeValue(x, sink))
    return out
  }
  if (Array.isArray(o))
    return each(o)
  if (o instanceof ArrayBuffer || ArrayBuffer.isView(o)) {
    const kind = (o instanceof ArrayBuffer ? 'ArrayBuffer' : o instanceof DataView ? 'DataView' : o.constructor.name) as ViewName
    if (kind !== 'ArrayBuffer' && kind !== 'DataView' && !(kind in VIEWS))
      throw new UnwritableValue(o.constructor.name)
    const bytes = o instanceof ArrayBuffer ? new Uint8Array(o) : new Uint8Array(o.buffer, o.byteOffset, o.byteLength)
    const path = sink ? await sink(bytes) : null
    if (path)
      return { [TAG]: 'file', path, size: bytes.byteLength, of: kind } satisfies FileRef
    return { [TAG]: 'bytes', kind, b64: bytesToBase64(bytes) }
  }
  if (typeof Blob !== 'undefined' && o instanceof Blob) {
    const file = typeof File !== 'undefined' && o instanceof File ? o : null
    const about = { type: o.type, ...(file ? { name: file.name, lastModified: file.lastModified } : {}) }
    const path = sink ? await sink(o) : null
    if (path)
      return { [TAG]: 'file', path, size: o.size, of: file ? 'File' : 'Blob', ...about } satisfies FileRef
    return { [TAG]: 'blob', type: about.type, b64: bytesToBase64(await blobBytes(o)), ...(file ? { name: about.name, lastModified: about.lastModified } : {}) }
  }
  if (o instanceof Date)
    return { [TAG]: 'date', ms: Number.isNaN(o.getTime()) ? null : o.getTime() }
  if (o instanceof RegExp)
    return { [TAG]: 'regexp', source: o.source, flags: o.flags }
  if (o instanceof Map) {
    const entries: unknown[] = []
    for (const [k, x] of o)
      entries.push([await encodeValue(k, sink), await encodeValue(x, sink)])
    return { [TAG]: 'map', entries }
  }
  if (o instanceof Set)
    return { [TAG]: 'set', values: await each(o) }
  if (!isPlain(o))
    throw new UnwritableValue(o.constructor?.name ?? 'value')
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(o))
    out[k] = await encodeValue(x, sink)
  return TAG in out ? { [TAG]: 'obj', v: out } : out
}

// ─── Decode ──────────────────────────────────────────────────────────────────

/** Bytes as the kind of thing they were stored as: an ArrayBuffer, a DataView or a typed array. */
function asKind(bytes: Uint8Array<ArrayBuffer>, kind: unknown): unknown {
  // Its own buffer, exactly its bytes, for the views made on it.
  const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()
  if (kind === 'ArrayBuffer')
    return own.buffer
  if (kind === 'DataView')
    return new DataView(own.buffer)
  const View = VIEWS[kind as keyof typeof VIEWS]
  return View ? new View(own.buffer) : own
}

/** Bytes as a Blob, or a File when it had a name. */
function asBlob(bytes: Uint8Array<ArrayBuffer>, o: Record<string, unknown>): Blob {
  const type = typeof o.type === 'string' ? o.type : ''
  if (typeof o.name === 'string' && typeof File !== 'undefined')
    return new File([bytes as BlobPart], o.name, { type, lastModified: typeof o.lastModified === 'number' ? o.lastModified : undefined })
  return new Blob([bytes as BlobPart], { type })
}

/**
 * What encodeValue wrote, back as it was. Anything it didn't write comes back
 * as plain JSON. `files` holds the bytes of the files the value points at
 * (fileRefs), read from the zip beforehand; one that isn't there throws
 * MissingFile.
 */
export function decodeValue(v: unknown, files?: ReadonlyMap<string, Uint8Array<ArrayBuffer>>): unknown {
  const decode = (x: unknown) => decodeValue(x, files)
  if (v === null || typeof v !== 'object')
    return v
  if (Array.isArray(v))
    return v.map(decode)
  const o = v as Record<string, unknown>
  const tag = o[TAG]
  if (typeof tag !== 'string')
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decode(x)]))
  switch (tag) {
    case 'file': {
      const bytes = files?.get(String(o.path))
      if (!bytes)
        throw new MissingFile(String(o.path))
      if (o.of === 'json')
        return decode(JSON.parse(new TextDecoder().decode(bytes)))
      if (o.of === 'Blob' || o.of === 'File')
        return asBlob(bytes, o.of === 'File' ? o : { type: o.type })
      return asKind(bytes, o.of)
    }
    case 'num':
      return Number(o.v)
    case 'bigint':
      return typeof o.v === 'string' && /^-?\d+$/.test(o.v) ? BigInt(o.v) : null
    case 'undef':
      return undefined
    case 'bytes':
      return asKind(base64ToBytes(String(o.b64 ?? '')), o.kind)
    case 'blob':
      return asBlob(base64ToBytes(String(o.b64 ?? '')), o)
    case 'date':
      return new Date(typeof o.ms === 'number' ? o.ms : Number.NaN)
    case 'regexp':
      try {
        return new RegExp(String(o.source ?? ''), String(o.flags ?? ''))
      }
      catch {
        return null
      }
    case 'map':
      return new Map(Array.isArray(o.entries) ? o.entries.filter(Array.isArray).map(([k, x]) => [decode(k), decode(x)]) : [])
    case 'set':
      return new Set(Array.isArray(o.values) ? o.values.map(decode) : [])
    case 'obj':
      return o.v && typeof o.v === 'object' && !Array.isArray(o.v)
        ? Object.fromEntries(Object.entries(o.v).map(([k, x]) => [k, decode(x)]))
        : {}
    default:
      // Not one of ours (a newer playhound's tag, or a hand-edited file): as written.
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decode(x)]))
  }
}
