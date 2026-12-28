import { describe, expect, it } from 'vitest'
import { downloadsSummary, jobProgress, listOrder, summaryShort, summaryText } from '~/lib/downloadJobs'

const job = (phase: 'scripts' | 'video' | 'queued' | 'paused' | 'done' | 'error', extra: object = {}) => ({ phase, received: 0, total: null, startedAt: 0, ...extra })

describe('the Downloads list', () => {
  it('puts the running ones first, then what failed and what finished, the latest on top', () => {
    const list = listOrder([
      job('done', { id: 'old done', endedAt: 10 }),
      job('video', { id: 'second', startedAt: 5 }),
      job('error', { id: 'failed', endedAt: 20 }),
      job('done', { id: 'new done', endedAt: 30 }),
      job('scripts', { id: 'first', startedAt: 1 }),
    ])
    expect(list.map(j => j.id)).toEqual(['first', 'second', 'failed', 'new done', 'old done'])
  })

  it('lists those waiting their turn in the queue\'s order, whenever they started', () => {
    const list = listOrder([
      job('queued', { id: 'third', startedAt: 1, queuePosition: 3 }),
      job('queued', { id: 'first', startedAt: 9, queuePosition: 1 }),
      job('video', { id: 'running', startedAt: 5 }),
      job('queued', { id: 'second', startedAt: 2, queuePosition: 2 }),
    ])
    expect(list.map(j => j.id)).toEqual(['running', 'first', 'second', 'third'])
  })

  it('tells how far a download is only where its size is known', () => {
    expect(jobProgress(job('video', { received: 50, total: 200 }))).toBe(0.25)
    expect(jobProgress(job('video', { received: 50 }))).toBeNull()
    expect(jobProgress(job('video', { received: 50, total: 200, packaging: true }))).toBeNull()
    expect(jobProgress(job('done'))).toBe(1)
    expect(jobProgress(job('error', { received: 50, total: 200 }))).toBeNull()
  })

  it('sums up what the indicator shows', () => {
    const s = downloadsSummary([
      job('video', { received: 100, total: 400 }),
      job('scripts', { total: 600 }),
      job('video', { received: 70 }),
      job('error'),
      job('done'),
      job('done'),
    ])
    expect(s).toEqual({ running: 3, queued: 0, paused: 0, failed: 1, done: 2, progress: 0.1, speed: 0, downloaded: 170 })
    // What is kept counts too: a paused one's bytes on disk, a finished one's size.
    expect(downloadsSummary([job('paused', { written: 300, received: 900 }), job('done', { total: 1000 })]).downloaded).toBe(1300)
    expect(summaryText(s)).toBe('3 downloading, 1 failed')
    expect(summaryShort(s)).toBe('10%')
    // No size anywhere: a count, and the ring turns.
    const unknown = downloadsSummary([job('video', { received: 5 })])
    expect(unknown.progress).toBeNull()
    expect(summaryShort(unknown)).toBe('1')
    expect(summaryShort(downloadsSummary([job('error'), job('done')]))).toBe('1 failed')
    expect(summaryText(downloadsSummary([job('done')]))).toBe('1 finished')
    expect(summaryShort(downloadsSummary([job('done')]))).toBe('')
  })
})
