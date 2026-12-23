import { toast } from '~/composables/useToast'
import { deleteForGood } from '~/lib/fsDelete'

/**
 * Says which files could not be deleted. When it was the Recycle Bin that
 * refused them, offers the way out: a drive without a bin (a mapped network
 * drive, most often) can only delete for good, and that is a setting.
 */
export function reportDeleteFailure(r: { failed: readonly { name: string, error: string }[], toBin: boolean }) {
  const n = r.failed.length
  const files = `${n} file${n === 1 ? '' : 's'}`
  const detail = r.failed.map(f => `${f.name}: ${f.error}`).join('\n')
  if (!r.toBin) {
    toast.error(`Could not delete ${files}`, { detail })
    return
  }
  toast.error(`Could not move ${files} to the Recycle Bin`, {
    detail: `${detail}\nA drive without a bin (a network drive, for one) can only delete for good.`,
    duration: 12000,
    action: {
      label: 'Delete for good from now on',
      run: () => {
        deleteForGood.value = true
        toast('Deleting is for good now, with no Recycle Bin', { detail: 'Delete them again. Settings → Library switches it back.', duration: 8000 })
      },
    },
  })
}
