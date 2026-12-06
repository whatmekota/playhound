import type { VideoEntry } from '~/stores/libraryStore'
import { shallowRef } from 'vue'

/**
 * The videos whose shared info is being edited. BulkInfoModal is mounted
 * once (pages/index.vue), so any list's menu or selection bar can open it.
 */
export const bulkInfoFor = shallowRef<VideoEntry[] | null>(null)
