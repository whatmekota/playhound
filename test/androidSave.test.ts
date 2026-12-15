import { describe, expect, it, vi } from 'vitest'

// The Android app's Save as screen and its writer, faked.
const { saveAs, writes, closed } = vi.hoisted(() => ({
  saveAs: vi.fn(async (_o: { name: string, mime: string }) => ({ uri: 'content://doc/1', name: 'playhound-backup-2026-12-15.zip' } as { cancelled?: boolean, uri?: string, name?: string })),
  writes: [] as Blob[],
  closed: { n: 0 },
}))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({ saveAs }) }))
vi.mock('~/lib/android/folders', () => ({
  AndroidWritable: class {
    async write(b: Blob) {
      writes.push(b)
    }

    async close() {
      closed.n++
    }

    async abort() {}
  },
  PhFolders: { remove: async () => {} },
}))

const { saveFileAs } = await import('~/lib/android/app')

describe('saving a backup on the phone', () => {
  it('asks for a .zip as a zip, then writes it a few MB at a time', async () => {
    const size = 20 * 1024 * 1024 + 1
    const blob = new Blob([new Uint8Array(size)], { type: 'application/zip' })
    expect(await saveFileAs(blob, 'playhound-backup-2026-12-15.zip')).toEqual({ name: 'playhound-backup-2026-12-15.zip' })
    expect(saveAs).toHaveBeenCalledWith({ name: 'playhound-backup-2026-12-15.zip', mime: 'application/zip' })
    expect(writes.map(w => w.size)).toEqual([8 * 1024 * 1024, 8 * 1024 * 1024, 4 * 1024 * 1024 + 1])
    expect(closed.n).toBe(1)
  })

  it('writes nothing when the user backs out', async () => {
    writes.length = 0
    saveAs.mockResolvedValueOnce({ cancelled: true })
    expect(await saveFileAs(new Blob(['x']), 'a.zip')).toBeNull()
    expect(writes).toEqual([])
  })
})
