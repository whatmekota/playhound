import type { VideoEntry } from '../src/stores/libraryStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { restoreUpcoming } from '../src/components/inspectors/queueUndo'
import { useQueueStore } from '../src/stores/queueStore'

function entry(name: string): VideoEntry {
  return { file: new File(['x'], name), name, basename: name.replace(/\.[^.]+$/, '') } as VideoEntry
}

const names = ['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4', 'e.mp4']
const shape = (q: ReturnType<typeof useQueueStore>) => q.upcoming.map(i => ({ uid: i.uid, name: i.entry.name, manual: i.manual }))

describe('undo for the queue panel', () => {
  let queue: ReturnType<typeof useQueueStore>
  beforeEach(() => {
    setActivePinia(createPinia())
    queue = useQueueStore()
    queue.setShuffle(false)
    const list = names.map(entry)
    queue.setQueue(list, list[0])
    // One queued by hand, in the middle, so the mark is seen to survive.
    queue.enqueue(entry('mine.mp4'))
    queue.moveUpcoming(queue.upcoming.length - 1, 2)
  })

  it('puts one removed row back in its slot with its uid and its mark', () => {
    const before = shape(queue)
    const item = { ...queue.upcoming[2] }
    queue.remove(item.uid)
    expect(queue.upcoming).toHaveLength(before.length - 1)
    restoreUpcoming(queue, [{ item, index: 2 }])
    expect(shape(queue)).toEqual(before)
    expect(queue.upcoming[2].manual).toBe(true)
  })

  it('puts several rows removed one after another back where each was', () => {
    const before = shape(queue)
    const removed = []
    for (const index of [3, 0, 1]) {
      const item = { ...queue.upcoming[index] }
      queue.remove(item.uid)
      removed.push({ item, index })
    }
    restoreUpcoming(queue, removed)
    expect(shape(queue)).toEqual(before)
  })

  it('puts a cleared list back whole, ahead of anything queued since', () => {
    const before = shape(queue)
    const removed = queue.upcoming.map((item, index) => ({ item: { ...item }, index }))
    queue.clearUpcoming()
    expect(queue.upcoming).toHaveLength(0)
    queue.enqueue(entry('later.mp4'))
    restoreUpcoming(queue, removed)
    expect(shape(queue).slice(0, before.length)).toEqual(before)
    expect(queue.upcoming.at(-1)?.entry.name).toBe('later.mp4')
    // What plays now is untouched.
    expect(queue.current?.name).toBe('a.mp4')
  })
})
