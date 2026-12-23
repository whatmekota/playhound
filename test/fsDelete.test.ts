import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const trash = vi.fn(async (_paths: string[]) => ({ failed: [] as { path: string, error: string }[] }))
vi.mock('../src/lib/browserApi', () => ({ desktop: { files: { trash: (p: string[]) => trash(p) } } }))

async function load() {
  return await import('../src/lib/fsDelete')
}

function item(name: string, removed: string[], path = `Z:\\lib\\${name}`) {
  return { name, path, remove: async () => void removed.push(name) }
}

describe('deleting files', () => {
  beforeEach(() => {
    trash.mockClear()
    trash.mockImplementation(async () => ({ failed: [] }))
  })
  afterEach(async () => {
    (await load()).deleteForGood.value = false
  })

  it('goes to the bin in the desktop app when every path is known', async () => {
    const { deleteFiles, deletesToBin } = await load()
    const removed: string[] = []
    const items = [item('a.mp4', removed), item('a.funscript', removed)]
    expect(deletesToBin(items)).toBe(true)
    const r = await deleteFiles(items)
    expect(r).toEqual({ failed: [], toBin: true })
    expect(trash).toHaveBeenCalledWith(['Z:\\lib\\a.mp4', 'Z:\\lib\\a.funscript'])
    expect(removed).toEqual([])
  })

  it('reports what the bin refused, and never deletes those for good by itself', async () => {
    const { deleteFiles } = await load()
    const removed: string[] = []
    trash.mockImplementation(async paths => ({ failed: paths.map(path => ({ path, error: 'no bin on this drive' })) }))
    const r = await deleteFiles([item('a.mp4', removed)])
    expect(r.toBin).toBe(true)
    expect(r.failed).toEqual([{ name: 'a.mp4', error: 'no bin on this drive', index: 0 }])
    expect(removed).toEqual([])
  })

  it('deletes for good, skipping the bin, once the setting is on', async () => {
    const { deleteFiles, deleteForGood, deletesToBin } = await load()
    deleteForGood.value = true
    const removed: string[] = []
    const items = [item('a.mp4', removed), item('b.mp4', removed)]
    expect(deletesToBin(items)).toBe(false)
    const r = await deleteFiles(items)
    expect(r).toEqual({ failed: [], toBin: false })
    expect(trash).not.toHaveBeenCalled()
    expect(removed).toEqual(['a.mp4', 'b.mp4'])
  })
})
