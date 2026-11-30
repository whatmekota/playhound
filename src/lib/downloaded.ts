import type { TopicRecord } from './topicIndex'

/**
 * Which EroScripts posts the user has downloaded. Kept as its own small map, not on
 * the topic index, so a post that was never listed (opened from Saved, a link) is marked too and
 * the mark does not depend on the index. Only names are kept, never folders. Pure: the map goes in
 * and comes out; storage is useDownloaded.
 */
export interface DownloadMark {
  /** When the last download of this post finished (ms). */
  at: number
  /** The saved file names (video and scripts), no paths. */
  files: string[]
}

/** By topic id as text (JSON keys). */
export type DownloadedMap = Record<string, DownloadMark>

const baseName = (f: string) => f.split(/[\\/]/).pop() ?? ''

/** What storage held (maybe nothing, maybe from another version) as marks; bad entries are dropped. */
export function parseDownloaded(raw: unknown): DownloadedMap {
  const out: DownloadedMap = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return out
  for (const [id, m] of Object.entries(raw)) {
    const v = m as Partial<DownloadMark> | null
    if (!/^\d+$/.test(id) || typeof v?.at !== 'number' || !Number.isFinite(v.at))
      continue
    out[id] = {
      at: v.at,
      files: Array.isArray(v.files) ? v.files.filter((f): f is string => typeof f === 'string') : [],
    }
  }
  return out
}

/** A finished download of `topicId`: marked, with the files it saved joined to those of earlier ones. */
export function markDownloaded(map: DownloadedMap, topicId: number, files: readonly string[], at: number): DownloadedMap {
  const old = map[String(topicId)]
  return { ...map, [String(topicId)]: { at, files: [...new Set([...(old?.files ?? []), ...files.map(baseName)])] } }
}

/** Only a job that finished marks its post: a failed or cancelled one leaves the map as it was. */
export function markFromJob(map: DownloadedMap, topicId: number | undefined, job: { phase: string }, files: readonly string[], at: number): DownloadedMap {
  return topicId !== undefined && job.phase === 'done' ? markDownloaded(map, topicId, files, at) : map
}

export const isDownloadedIn = (map: DownloadedMap, topicId: number) => String(topicId) in map

/** Records with the mark laid on, ready for the Downloaded filter. */
export function withDownloaded<T extends TopicRecord>(records: readonly T[], map: DownloadedMap): T[] {
  return records.map(r => ({ ...r, downloaded: isDownloadedIn(map, r.id) }))
}
