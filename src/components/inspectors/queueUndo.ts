import type { QueueItem, useQueueStore } from '~/stores/queueStore'

type Queue = ReturnType<typeof useQueueStore>

/** An item taken out of Up next, and the slot it was in at that moment. */
export interface RemovedFromQueue {
  item: QueueItem
  index: number
}

/**
 * Put items back into Up next as they were: the same slot, the same uid (so a row keeps its
 * identity), and the same "queued by you" mark.
 *
 * The store only appends, so each one is appended, given back what it had, and moved to its
 * slot. `removed` is in the order the items were taken out; putting them back last-first makes
 * each recorded slot right again. A whole list cleared at once (slots 0, 1, 2…) is appended in
 * one go instead: it is already in order.
 */
export function restoreUpcoming(queue: Queue, removed: readonly RemovedFromQueue[]) {
  if (!removed.length)
    return
  const cleared = removed.every((r, i) => r.index === i)
  if (cleared) {
    const before = queue.upcoming.length
    queue.enqueue(removed.map(r => r.item.entry))
    const added = queue.upcoming.slice(before)
    added.forEach((it, i) => {
      it.uid = removed[i].item.uid
      it.manual = removed[i].item.manual
    })
    // Anything queued since stays after what was there before it.
    if (before > 0) {
      for (let i = 0; i < removed.length; i++)
        queue.moveUpcoming(before + i, i)
    }
    return
  }
  for (let k = removed.length - 1; k >= 0; k--) {
    const { item, index } = removed[k]
    queue.enqueue(item.entry)
    const last = queue.upcoming.length - 1
    const added = queue.upcoming[last]
    added.uid = item.uid
    added.manual = item.manual
    queue.moveUpcoming(last, Math.min(index, last))
  }
}
