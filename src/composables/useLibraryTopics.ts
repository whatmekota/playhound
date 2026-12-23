import type { DownloadedMap } from '~/lib/downloaded'
import type { VideoEntry } from '~/stores/libraryStore'
import { computed } from 'vue'
import { downloadedMarks } from '~/composables/useDownloaded'
import { topicOfUrl } from '~/lib/eroscripts'
import { useLibraryStore } from '~/stores/libraryStore'

/** What of a library video says which thread it came from. */
type Linked = Pick<VideoEntry, 'name' | 'scriptMeta' | 'userMeta'>

/**
 * Topic id → the library videos that came from that thread. A video counts when its saved link
 * (or its script's own) points at the thread, or when it is named like a file a download of that
 * post saved here (a download leaves the link alone on a video that already had another).
 * Pure: the library and the download marks go in.
 */
export function topicsInLibrary<V extends Linked>(videos: readonly V[], marks: DownloadedMap = {}): Map<number, V[]> {
  const out = new Map<number, V[]>()
  const add = (id: number, v: V) => {
    const list = out.get(id)
    if (!list)
      out.set(id, [v])
    else if (!list.includes(v))
      list.push(v)
  }
  /** Saved file name, lower case → the topics whose download saved it. */
  const byFile = new Map<string, number[]>()
  for (const [id, m] of Object.entries(marks)) {
    for (const f of m.files) {
      const k = f.toLowerCase()
      byFile.set(k, [...(byFile.get(k) ?? []), Number(id)])
    }
  }
  for (const v of videos) {
    // The link as the video's info shows it (entryInfo.ts effectiveMeta): the saved one wins over the script's.
    const id = topicOfUrl({ ...v.scriptMeta, ...v.userMeta }.url ?? '')?.id
    if (id != null)
      add(id, v)
    for (const other of byFile.get(v.name.toLowerCase()) ?? [])
      add(other, v)
  }
  return out
}

/**
 * The same over the open library, shared by everything that marks topics. It knows a video only
 * once its saved info is loaded (thumbs.ts loadUserMeta), which the EroScripts view asks for.
 */
// (Not written as one line: the composables' auto-import reads `, word` after an export as another export.)
function openLibraryTopics() {
  const marks = downloadedMarks.value
  return topicsInLibrary(useLibraryStore().videos, marks)
}
export const libraryTopics = computed(openLibraryTopics)

/** The library videos that came from this thread, or null. */
export function inLibrary(topicId: number) {
  return libraryTopics.value.get(topicId) ?? null
}
