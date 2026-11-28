import { afterEach, describe, expect, it, vi } from 'vitest'

const android = vi.hoisted(() => ({ on: false }))
vi.mock('~/lib/android/detect', () => ({
  get isAndroidApp() {
    return android.on
  },
}))

const phone = vi.hoisted(() => ({
  saveFileAs: vi.fn(),
  shareFile: vi.fn(async () => {}),
}))
vi.mock('~/lib/android/app', () => phone)

const { saveFile, mimeFor } = await import('~/lib/saveFile')

function fakeHandle(name: string) {
  const written: unknown[] = []
  return {
    written,
    handle: {
      name,
      createWritable: async () => ({
        write: async (b: unknown) => void written.push(b),
        close: async () => {},
      }),
    },
  }
}

describe('saveFile', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    android.on = false
    phone.saveFileAs.mockReset()
    phone.shareFile.mockClear()
  })

  it('writes through the save dialog where there is one', async () => {
    const { handle, written } = fakeHandle('mine.json')
    const pick = vi.fn(async () => handle)
    vi.stubGlobal('showSaveFilePicker', pick)
    const r = await saveFile('{}', 'backup.json', { id: 'x' })
    expect(r).toMatchObject({ kind: 'saved', name: 'mine.json' })
    expect(written).toHaveLength(1)
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({
      suggestedName: 'backup.json',
      id: 'x',
      types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
    }))
  })

  it('says cancelled when the dialog is closed, and downloads nothing', async () => {
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => {
      throw new DOMException('closed', 'AbortError')
    }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    expect(await saveFile('{}', 'a.json')).toEqual({ kind: 'cancelled' })
    expect(click).not.toHaveBeenCalled()
  })

  it('falls back to a download without a dialog, or with dialog: false', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    URL.createObjectURL ??= () => 'blob:x'
    URL.revokeObjectURL ??= () => {}
    expect(await saveFile('{}', 'a.json')).toEqual({ kind: 'download', name: 'a.json' })
    const pick = vi.fn()
    vi.stubGlobal('showSaveFilePicker', pick)
    expect(await saveFile('{}', 'b.json', { dialog: false })).toEqual({ kind: 'download', name: 'b.json' })
    expect(pick).not.toHaveBeenCalled()
    expect(click).toHaveBeenCalledTimes(2)
  })

  it('uses Android\'s Save as screen in the app, and nothing on cancel', async () => {
    android.on = true
    phone.saveFileAs.mockResolvedValueOnce({ name: 'backup (1).json' }).mockResolvedValueOnce(null)
    expect(await saveFile('{}', 'backup.json')).toEqual({ kind: 'saved', name: 'backup (1).json' })
    expect(await saveFile('{}', 'backup.json')).toEqual({ kind: 'cancelled' })
    const blob = phone.saveFileAs.mock.calls[0][0] as Blob
    expect(blob.type).toBe('application/json')
    expect(phone.shareFile).not.toHaveBeenCalled()
  })

  it('shares instead on a phone with no Save as screen, and passes other errors on', async () => {
    android.on = true
    phone.saveFileAs.mockRejectedValueOnce(Object.assign(new Error('none'), { code: 'UNAVAILABLE' }))
    expect(await saveFile('x', 'clip.funscript')).toEqual({ kind: 'shared', name: 'clip.funscript' })
    expect(phone.shareFile).toHaveBeenCalledOnce()
    phone.saveFileAs.mockRejectedValueOnce(new Error('disk full'))
    await expect(saveFile('x', 'clip.funscript')).rejects.toThrow('disk full')
  })

  it('knows the types of what the app saves', () => {
    expect(mimeFor('a.funscript')).toBe('application/json')
    expect(mimeFor('card.PNG')).toBe('image/png')
    expect(mimeFor('notes')).toBe('text/plain')
  })
})
