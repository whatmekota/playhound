import type { VideoEntry } from '~/stores/libraryStore'
import { shallowRef } from 'vue'

/**
 * The video whose scripts are being deleted, and the takes ticked to start
 * with (lib/scriptTakes keys). DeleteScriptsModal is mounted once
 * (pages/index.vue), so the Scripts panel and any list's menu can open it.
 */
export const deleteScriptsFor = shallowRef<{ entry: VideoEntry, keys: string[] } | null>(null)
