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
 */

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

/** A Blob's bytes; through FileReader where a Blob has no arrayBuffer() (older WebViews, jsdom). */
function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function')
    return blob.arrayBuffer().then(b => new Uint8Array(b))
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(blob)
  })
}

function isPlain(v: object): boolean {
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

// ─── Encode ──────────────────────────────────────────────────────────────────

/** A stored value as plain JSON. Throws UnwritableValue for one that has no written form. */
export async function encodeValue(v: unknown): Promise<unknown> {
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
  if (Array.isArray(o))
    return Promise.all(o.map(encodeValue))
  if (o instanceof ArrayBuffer)
    return { [TAG]: 'bytes', kind: 'ArrayBuffer', b64: bytesToBase64(new Uint8Array(o)) }
  if (ArrayBuffer.isView(o)) {
    const kind = (o instanceof DataView ? 'DataView' : o.constructor.name) as ViewName
    if (kind !== 'DataView' && !(kind in VIEWS))
      throw new UnwritableValue(o.constructor.name)
    return { [TAG]: 'bytes', kind, b64: bytesToBase64(new Uint8Array(o.buffer, o.byteOffset, o.byteLength)) }
  }
  if (typeof Blob !== 'undefined' && o instanceof Blob) {
    const file = typeof File !== 'undefined' && o instanceof File ? o : null
    return {
      [TAG]: 'blob',
      type: o.type,
      b64: bytesToBase64(await blobBytes(o)),
      ...(file ? { name: file.name, lastModified: file.lastModified } : {}),
    }
  }
  if (o instanceof Date)
    return { [TAG]: 'date', ms: Number.isNaN(o.getTime()) ? null : o.getTime() }
  if (o instanceof RegExp)
    return { [TAG]: 'regexp', source: o.source, flags: o.flags }
  if (o instanceof Map)
    return { [TAG]: 'map', entries: await Promise.all([...o].map(async ([k, x]) => [await encodeValue(k), await encodeValue(x)])) }
  if (o instanceof Set)
    return { [TAG]: 'set', values: await Promise.all([...o].map(encodeValue)) }
  if (!isPlain(o))
    throw new UnwritableValue(o.constructor?.name ?? 'value')
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(o))
    out[k] = await encodeValue(x)
  return TAG in out ? { [TAG]: 'obj', v: out } : out
}

// ─── Decode ──────────────────────────────────────────────────────────────────

/** What encodeValue wrote, back as it was. Anything it didn't write comes back as plain JSON. */
export function decodeValue(v: unknown): unknown {
  if (v === null || typeof v !== 'object')
    return v
  if (Array.isArray(v))
    return v.map(decodeValue)
  const o = v as Record<string, unknown>
  const tag = o[TAG]
  if (typeof tag !== 'string')
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decodeValue(x)]))
  switch (tag) {
    case 'num':
      return Number(o.v)
    case 'bigint':
      return typeof o.v === 'string' && /^-?\d+$/.test(o.v) ? BigInt(o.v) : null
    case 'undef':
      return undefined
    case 'bytes': {
      const bytes = base64ToBytes(String(o.b64 ?? ''))
      const kind = o.kind as ViewName
      if (kind === 'ArrayBuffer')
        return bytes.buffer
      if (kind === 'DataView')
        return new DataView(bytes.buffer)
      const View = VIEWS[kind as keyof typeof VIEWS]
      return View ? new View(bytes.buffer) : bytes
    }
    case 'blob': {
      const bytes = base64ToBytes(String(o.b64 ?? ''))
      const type = typeof o.type === 'string' ? o.type : ''
      if (typeof o.name === 'string' && typeof File !== 'undefined')
        return new File([bytes as BlobPart], o.name, { type, lastModified: typeof o.lastModified === 'number' ? o.lastModified : undefined })
      return new Blob([bytes as BlobPart], { type })
    }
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
      return new Map(Array.isArray(o.entries) ? o.entries.filter(Array.isArray).map(([k, x]) => [decodeValue(k), decodeValue(x)]) : [])
    case 'set':
      return new Set(Array.isArray(o.values) ? o.values.map(decodeValue) : [])
    case 'obj':
      return o.v && typeof o.v === 'object' && !Array.isArray(o.v)
        ? Object.fromEntries(Object.entries(o.v).map(([k, x]) => [k, decodeValue(x)]))
        : {}
    default:
      // Not one of ours (a newer playhound's tag, or a hand-edited file): as written.
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decodeValue(x)]))
  }
}
