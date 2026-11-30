import type { TopicInfo } from '~/lib/downloaded'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { isDownloadedIn, markFromJob, parseDownloaded } from '~/lib/downloaded'
import { KEYS } from '~/lib/persist'

/**
 * The posts downloaded, kept in localStorage (a data key, so Backup carries it). It is not the
 * in-memory `downloads` map of usePostDownload: "Clear done", Dismiss and a restart leave it alone.
 */
const stored = useLocalStorage<unknown>(KEYS.esDownloaded.key, {})
/** Read through parseDownloaded every time: a backup from another version may hold anything. */
export const downloadedMarks = computed(() => parseDownloaded(stored.value))

export function isDownloaded(topicId: number) {
  return isDownloadedIn(downloadedMarks.value, topicId)
}

/** A download job ended: mark its post when it finished. */
export function recordDownload(topicId: number | undefined, job: { phase: string }, files: readonly string[], at = Date.now(), info?: TopicInfo) {
  const next = markFromJob(downloadedMarks.value, topicId, job, files, at, info)
  if (next !== downloadedMarks.value)
    stored.value = next
}
