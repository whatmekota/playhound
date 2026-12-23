import { useLocalStorage } from '@vueuse/core'
import { desktop } from './browserApi'
import { KEYS } from './persist'

/**
 * Settings → Library: delete for good even where there is a Recycle Bin. For
 * drives that have none (a mapped network drive), where the bin refuses every file.
 */
export const deleteForGood = useLocalStorage<boolean>(KEYS.deleteForGood.key, false)

/** A file to delete: its name, where it is on disk ('' when not known), and how to remove it for good. */
export interface DeleteItem {
  name: string
  path: string
  remove: () => Promise<void>
}

export interface DeleteResult {
  /** What could not be deleted: its name, why, and where it was in the list given. */
  failed: { name: string, error: string, index: number }[]
  /** Into the Recycle Bin / Trash (true), or deleted for good. */
  toBin: boolean
}

/** Whether deleting these goes to the Recycle Bin: the desktop app, knowing where every one is, unless the user chose deleting for good. */
export function deletesToBin(items: readonly Pick<DeleteItem, 'path'>[]): boolean {
  return !deleteForGood.value && !!desktop?.files?.trash && items.every(i => !!i.path)
}

/**
 * Delete files: to the Recycle Bin / Trash when the desktop app knows where
 * they all are, otherwise straight off the disk (the browser and the phone
 * have no bin to offer). Shared by the Organizer and the library.
 */
export async function deleteFiles(items: readonly DeleteItem[]): Promise<DeleteResult> {
  const failed: DeleteResult['failed'] = []
  if (deletesToBin(items)) {
    const paths = items.map(i => i.path)
    const res = await desktop!.files!.trash(paths)
    if (res.error !== undefined) {
      failed.push(...items.map((i, index) => ({ name: i.name, error: res.error!, index })))
    }
    else {
      for (const f of res.failed) {
        const index = paths.indexOf(f.path)
        failed.push({ name: items[index]?.name ?? f.path, error: f.error, index })
      }
    }
    return { failed, toBin: true }
  }
  for (const [index, i] of items.entries()) {
    try {
      await i.remove()
    }
    catch (err: any) {
      failed.push({ name: i.name, error: err?.message ?? String(err), index })
    }
  }
  return { failed, toBin: false }
}
