/**
 * VR names for headset players. DeoVR (and HereSphere, SkyBox, the phvr
 * plugin's DeoVR and HereSphere feeds) tells a VR video's shape from tags in
 * its file name: `_180_LR` is 180° with the eyes side by side, `_360_TB` 360°
 * with one eye over the other, `_MKX200` a 200° fisheye. A VR video named
 * without one plays flat there. These say which videos need a tag, which
 * one, and why: the VR view set for the video in playhound, else the shape
 * of its frame (read from the file when the library has not yet).
 *
 * Pure but for readVideoSize, which reads a file's header through a ByteSource.
 */
import type { ByteSource } from './mp4Audio'
import type { VrLayout } from './vrFormat'
import { extOf } from './fsRename'
import { readMoovBytes } from './mp4Audio'
import { looksSbsBySize, looksTbBySize } from './vrFormat'

/** Words in a name that tell a player the picture's shape (each between non-letters, case ignored). */
const SHAPE_WORDS = new Set([
  '180',
  '180x180',
  'vr180',
  '360',
  '360x180',
  '3dh',
  '3dv',
  'mkx200',
  'mkx220',
  'vrca220',
  'rf52',
  'fisheye',
  'fisheye180',
  'fisheye190',
  'fisheye200',
  'fisheye220',
])

/** Whether a file name already says a VR shape a player reads ("_180_LR", "_3dh", "_MKX200"). "_SBS" alone does not: it says nothing of 180 or 360. */
export function hasVrTag(name: string): boolean {
  const base = name.split(/[\\/]/).pop()!
  const stem = base.slice(0, base.length - extOf(base).length)
  return stem.toLowerCase().split(/[^a-z0-9]+/).some(w => SHAPE_WORDS.has(w))
}

/**
 * DeoVR's tag for a layout and a format (an id from VR_FORMATS): `_180_LR`,
 * `_180_TB`, `_360_TB`, `_360` (one 360° picture), `_MKX200`. A fisheye tag
 * means side by side to the players; another layout is added to it.
 */
export function vrTag(layout: VrLayout, format: string): string {
  const fisheye: Record<string, string> = { fe180: '_FISHEYE180', fe190: '_RF52', fe200: '_MKX200', fe220: '_MKX220' }
  if (fisheye[format])
    return fisheye[format] + (layout === 'tb' ? '_TB' : layout === 'mono' ? '_MONO' : '')
  if (format === 'eq360')
    return layout === 'sbs' ? '_360_LR' : layout === 'tb' ? '_360_TB' : '_360'
  return layout === 'tb' ? '_180_TB' : layout === 'mono' ? '_180_MONO' : '_180_LR'
}

export interface VrNameFix {
  /** What goes after the name: "_180_LR". */
  tag: string
  /** Why, in a few words: "8192×4096: two eyes side by side". */
  why: string
}

/** What the user set for a video's VR view in playhound (playerStore.vrChoiceOf). */
export interface VrChoiceLike {
  on?: boolean
  layout?: VrLayout
  format?: string
}

/**
 * The tag a video's name needs for a headset player, or null when it needs
 * none: it has one, it isn't VR, or nothing says so. The VR view the user
 * set for it comes first (off: not VR, whatever its shape); then the shape:
 * a big 2:1 frame is 180° side by side, a big square one 360° top-bottom, a
 * 1:2 one 180° top-bottom. A flat frame, or no size known, says nothing.
 */
export function vrNameFix(name: string, size: { width: number, height: number } | null, choice?: VrChoiceLike | null): VrNameFix | null {
  if (hasVrTag(name) || choice?.on === false)
    return null
  if (choice?.on && (choice.layout || choice.format))
    return { tag: vrTag(choice.layout ?? 'sbs', choice.format ?? 'eq180'), why: 'the VR view you set for it' }
  const w = size?.width ?? 0
  const h = size?.height ?? 0
  if (w > 0 && h > 0) {
    const tb = looksTbBySize(w, h)
    if (tb)
      return { tag: tb === 'eq360' ? '_360_TB' : '_180_TB', why: `${w}×${h}: two eyes one over the other` }
    if (looksSbsBySize(w, h))
      return { tag: '_180_LR', why: `${w}×${h}: two eyes side by side` }
  }
  if (choice?.on)
    return { tag: '_180_LR', why: 'its VR view is on' }
  return null
}

/** "Clip_180_LR.mp4" for "Clip.mp4" and "_180_LR". */
export function taggedName(name: string, tag: string): string {
  const ext = extOf(name)
  return name.slice(0, name.length - ext.length) + tag + ext
}

// ─── The picture's size, from an MP4 / MOV's index ───────────────────────────

interface Box { type: string, start: number, end: number }

function boxesIn(b: Uint8Array, start: number, end: number): Box[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const out: Box[] = []
  let p = start
  while (p + 8 <= end) {
    let size = dv.getUint32(p)
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7])
    let head = 8
    if (size === 1) {
      if (p + 16 > end)
        break
      size = dv.getUint32(p + 8) * 2 ** 32 + dv.getUint32(p + 12)
      head = 16
    }
    else if (size === 0) {
      size = end - p
    }
    if (size < head || p + size > end)
      break
    out.push({ type, start: p + head, end: p + size })
    p += size
  }
  return out
}

/**
 * The first video track's picture size, from bytes holding a moov box (an
 * ftyp before it is fine): its track header's, else its sample entry's.
 * Null when there is no video track.
 */
export function moovVideoSize(bytes: Uint8Array): { width: number, height: number } | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const moov = boxesIn(bytes, 0, bytes.length).find(b => b.type === 'moov')
  if (!moov)
    return null
  for (const trak of boxesIn(bytes, moov.start, moov.end).filter(b => b.type === 'trak')) {
    const inTrak = boxesIn(bytes, trak.start, trak.end)
    const mdia = inTrak.find(b => b.type === 'mdia')
    if (!mdia)
      continue
    const inMdia = boxesIn(bytes, mdia.start, mdia.end)
    const hdlr = inMdia.find(b => b.type === 'hdlr')
    if (!hdlr || hdlr.start + 12 > hdlr.end || String.fromCharCode(...bytes.subarray(hdlr.start + 8, hdlr.start + 12)) !== 'vide')
      continue
    const tkhd = inTrak.find(b => b.type === 'tkhd')
    if (tkhd) {
      const at = tkhd.start + (bytes[tkhd.start] === 1 ? 88 : 76)
      if (at + 8 <= tkhd.end) {
        const width = Math.round(dv.getUint32(at) / 65536)
        const height = Math.round(dv.getUint32(at + 4) / 65536)
        if (width > 0 && height > 0)
          return { width, height }
      }
    }
    // The sample entry's own size: minf > stbl > stsd > the first entry.
    const minf = inMdia.find(b => b.type === 'minf')
    const stbl = minf && boxesIn(bytes, minf.start, minf.end).find(b => b.type === 'stbl')
    const stsd = stbl && boxesIn(bytes, stbl.start, stbl.end).find(b => b.type === 'stsd')
    const entry = stsd && boxesIn(bytes, stsd.start + 8, stsd.end)[0]
    if (entry && entry.start + 28 <= entry.end) {
      const width = dv.getUint16(entry.start + 24)
      const height = dv.getUint16(entry.start + 26)
      if (width > 0 && height > 0)
        return { width, height }
    }
  }
  return null
}

/** A video file's picture size from its index (MP4 / MOV), or null when it can't be read that way. */
export async function readVideoSize(src: ByteSource): Promise<{ width: number, height: number } | null> {
  const bytes = await readMoovBytes(src)
  return bytes ? moovVideoSize(bytes) : null
}
