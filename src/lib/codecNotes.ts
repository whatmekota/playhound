import type { VideoEntry } from '~/stores/libraryStore'
import { shallowReactive } from 'vue'
import { browserCanPlayType, canPlayHere, describeVideo, sniffBlob } from './codecSniff'

/**
 * For library cards whose thumbnail could not be made (the crossed-out
 * camera): the codec, read from the file, when it is one this app can't
 * play here. "WMV", "Can't play Windows Media Video 9 here, convert to
 * H.264". Read lazily, one file at a time, and only for those cards.
 */

export interface CodecNote {
  /** On the card: "WMV", "HEVC", "AVI". */
  short: string
  /** Its tooltip. */
  tip: string
}

/** By entry name; null once read and found to be nothing to say (it plays, or it did not say). */
export const codecNotes = shallowReactive(new Map<string, CodecNote | null>())

const queue: VideoEntry[] = []
const queued = new Set<string>()
let running = false

/** Read `entry`'s codec, once, if it has not been. */
export function noteCodec(entry: VideoEntry): void {
  if (entry.remote || entry.kind === 'audio' || codecNotes.has(entry.name) || queued.has(entry.name))
    return
  queued.add(entry.name)
  queue.push(entry)
  void pump()
}

async function pump() {
  if (running)
    return
  running = true
  try {
    for (let entry = queue.pop(); entry; entry = queue.pop()) {
      queued.delete(entry.name)
      codecNotes.set(entry.name, await noteFor(entry.file))
    }
  }
  finally {
    running = false
  }
}

export async function noteFor(file: Blob): Promise<CodecNote | null> {
  try {
    const s = await sniffBlob(file)
    const label = describeVideo(s)
    if (!label || canPlayHere(s, browserCanPlayType()) !== false)
      return null
    return { short: label.short, tip: `Can't play ${label.name} here, convert to H.264` }
  }
  catch {
    return null
  }
}
