import { beforeEach, describe, expect, it, vi } from 'vitest'
import { describeReason } from '~/lib/hideRules'

// The index persists to IndexedDB, which jsdom does not have; a Map stands in.
const rows = new Map<number, any>()
const all = vi.fn(async () => [...rows.values()])
vi.mock('~/lib/idb', () => ({
  topicDb: {
    getMany: async (ids: number[]) => ids.map(id => rows.get(id)),
    putMany: async (rs: any[]) => { rs.forEach(r => rows.set(r.id, structuredClone(r))) },
    all: () => all(),
  },
}))
const toastError = vi.fn()
vi.mock('~/composables/useToast', () => ({ toast: { error: (...a: unknown[]) => toastError(...a) } }))

const t1 = { id: 1, title: 'Slow tease', slug: 's', tags: ['solo'], category_id: 10, creator: 'Ann' }
const t2 = { id: 2, title: 'Fast pack', slug: 'f', tags: ['vr'], category_id: 11, creator: 'Bob' }

let h: typeof import('~/composables/useHiddenTopics')

// A fresh module each test: the rules live in module-level state.
beforeEach(async () => {
  rows.clear()
  toastError.mockClear()
  localStorage.clear()
  vi.resetModules()
  const { indexTopics } = await import('~/lib/topicIndex')
  h = await import('~/composables/useHiddenTopics')
  await indexTopics([t1, t2])
  await h.loadHidden()
  all.mockClear()
})

describe('hidden topics', () => {
  it('a hidden topic leaves the list and shows in Hidden with its reason', async () => {
    await h.hideTopic(t1)
    expect(h.visibleTopics([t1, t2]).map(t => t.id)).toEqual([2])
    expect(h.hiddenTopics.value.map(x => [x.topic.id, x.reason])).toEqual([[1, { by: 'hand' }]])
  })

  it('undo brings a topic back', async () => {
    await h.hideTopic(t1)
    await h.unhideTopic(t1)
    expect(h.visibleTopics([t1, t2]).map(t => t.id)).toEqual([1, 2])
    expect(h.hiddenTopics.value).toEqual([])
  })

  it('hides every topic from a hidden creator, and deleting the rule shows them again', () => {
    h.addHideRule('creator', 'bob')
    expect(h.visibleTopics([t1, t2]).map(t => t.id)).toEqual([1])
    expect(h.hiddenTopics.value.map(x => describeReason(x.reason))).toEqual(['rule: creator bob'])
    h.removeHideRule({ kind: 'creator', value: 'bob' })
    expect(h.visibleTopics([t1, t2])).toHaveLength(2)
  })

  it('show anyway brings back one topic a rule hides and leaves the rule', async () => {
    h.addHideRule('tag', 'vr')
    await h.unhideTopic(t2)
    expect(h.isHidden(t2)).toBe(false)
    expect(h.hideRules.value.rules).toHaveLength(1)
  })

  it('keeps the rules in storage for the next start', async () => {
    h.addHideRule('word', 'tease')
    // The write to storage is batched by the storage ref: wait for it.
    await vi.waitFor(() => expect(localStorage.getItem('ph:eroscripts.hideRules')).not.toBeNull())
    expect(JSON.parse(localStorage.getItem('ph:eroscripts.hideRules')!).rules[0]).toMatchObject({ kind: 'word', value: 'tease' })
  })

  it('hiding and showing a topic does not read the whole index again', async () => {
    await h.hideTopic(t1)
    await h.unhideTopic(t1)
    await h.hideTopic(t2)
    expect(all).not.toHaveBeenCalled()
    expect(h.hiddenTopics.value.map(x => x.topic.id)).toEqual([2])
  })

  it('says so when the index cannot be read, and keeps the lists it has', async () => {
    await h.hideTopic(t1)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    all.mockRejectedValueOnce(new Error('blocked'))
    await h.loadHidden()
    expect(toastError).toHaveBeenCalledOnce()
    expect(h.hiddenTopics.value.map(x => x.topic.id)).toEqual([1])
  })
})
