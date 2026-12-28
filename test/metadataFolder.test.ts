import { beforeEach, describe, expect, it } from 'vitest'
import { collectHandleFiles, rememberPath } from '~/lib/browserApi'
import {
  flushMetadataFolders,
  forgetMetadata,
  keptFor,
  metadataFolderOn,
  moveMetadata,
  noteSpecs,
  readPreview,
  readThumb,
  resetMetadataFolders,
  savePreview,
  saveThumb,
  setMetadataRoots,
  specsFor,
} from '~/lib/metadataFolder'

/** A folder in memory, with as much of FileSystemDirectoryHandle as the library uses. */
class MemDir {
  kind = 'directory' as const
  dirs = new Map<string, MemDir>()
  files = new Map<string, { data: Blob, mtime: number }>()
  writes = 0
  constructor(public name: string, public perm: 'granted' | 'prompt' = 'granted') {}
  async getDirectoryHandle(name: string, o?: { create?: boolean }) {
    let d = this.dirs.get(name)
    if (!d) {
      if (!o?.create)
        throw new DOMException('not found', 'NotFoundError')
      d = new MemDir(name, this.perm)
      this.dirs.set(name, d)
    }
    return d
  }

  async getFileHandle(name: string, o?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!o?.create)
        throw new DOMException('not found', 'NotFoundError')
      this.files.set(name, { data: new Blob([]), mtime: 1 })
    }
    return {
      kind: 'file',
      name,
      getFile: async () => {
        const f = this.files.get(name)!
        return new File([f.data], name, { lastModified: f.mtime })
      },
      createWritable: async () => {
        const parts: BlobPart[] = []
        return {
          write: async (d: BlobPart) => { parts.push(d) },
          close: async () => {
            this.writes++
            this.files.set(name, { data: new Blob(parts), mtime: Date.now() })
          },
        }
      },
    }
  }

  async removeEntry(name: string) {
    this.files.delete(name)
  }

  async queryPermission() {
    return this.perm
  }

  async* values() {
    for (const d of this.dirs.values())
      yield d
    for (const name of this.files.keys())
      yield await this.getFileHandle(name)
  }

  async text(path: string): Promise<string | null> {
    const parts = path.split('/')
    const d = parts.slice(0, -1).reduce<MemDir | undefined>((at, p) => at?.dirs.get(p), this)
    const f = d?.files.get(parts[parts.length - 1])
    return f ? f.data.text() : null
  }
}

/** A video in the library folder `Lib`, as the walk records it. */
function video(rel: string, size = 1000, mtime = 5000): File {
  const f = new File([new Uint8Array(size)], rel.split('/').pop()!, { lastModified: mtime })
  rememberPath(f, `Lib/${rel}`)
  return f
}

const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='

let lib: MemDir
beforeEach(() => {
  resetMetadataFolders()
  metadataFolderOn.value = true
  lib = new MemDir('Lib')
  setMetadataRoots(label => (label === 'Lib' ? lib as unknown as FileSystemDirectoryHandle : null))
})

/** Another computer, or the next start: nothing in memory, the same folder. */
function freshStart() {
  resetMetadataFolders()
}

describe('the library\'s _metadata folder', () => {
  it('keeps a video\'s length and size in index.json, and gives them back only for the same file', async () => {
    const clip = video('sub/Clip.mp4')
    noteSpecs(clip, { duration: 1234.5678, width: 8192, height: 4096 })
    await flushMetadataFolders()
    const index = JSON.parse((await lib.text('_metadata/index.json'))!)
    expect(index.videos['sub/Clip.mp4']).toEqual({ size: 1000, mtime: 5000, duration: 1234.568, width: 8192, height: 4096 })

    freshStart()
    expect(await specsFor(video('sub/Clip.mp4'))).toEqual({ duration: 1234.568, width: 8192, height: 4096 })
    // Changed in place (another size or date): read again from the file.
    expect(await specsFor(video('sub/Clip.mp4', 2000))).toBeNull()
    expect(await specsFor(video('sub/Clip.mp4', 1000, 6000))).toBeNull()
    // A dropped file, not from a library folder: nothing.
    expect(await specsFor(new File(['x'], 'Loose.mp4'))).toBeNull()
  })

  it('keeps card pictures and preview sheets beside the videos, with how they were taken', async () => {
    const clip = video('Clip_180_LR.mp4')
    saveThumb(clip, JPEG, { oneEye: true, from: 'hot' })
    savePreview(clip, new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), { v: 1, cols: 10, rows: 2, frameW: 160, frameH: 90, interval: 30, count: 14 })
    await flushMetadataFolders()
    const thumbs = [...lib.dirs.get('_metadata')!.dirs.get('thumbs')!.files.keys()]
    expect(thumbs).toHaveLength(1)
    expect(thumbs[0]).toMatch(/^Clip_180_LR~[0-9a-f]{8}\.jpg$/)

    freshStart()
    const again = video('Clip_180_LR.mp4')
    const thumb = await readThumb(again)
    expect(thumb?.dataUrl).toBe(JPEG)
    expect(thumb?.info).toMatchObject({ oneEye: true, from: 'hot' })
    const sheet = await readPreview(again)
    expect([...new Uint8Array(await sheet!.blob.arrayBuffer())]).toEqual([1, 2, 3])
    expect(sheet!.info).toMatchObject({ cols: 10, rows: 2, count: 14, interval: 30 })
  })

  it('keeps what another computer wrote to the same folder', async () => {
    noteSpecs(video('A.mp4'), { duration: 60 })
    await flushMetadataFolders()
    // The other computer started before A was written, and learns B.
    freshStart()
    const other = video('B.mp4')
    noteSpecs(other, { duration: 90, width: 1920, height: 1080 })
    await flushMetadataFolders()
    const index = JSON.parse((await lib.text('_metadata/index.json'))!)
    expect(Object.keys(index.videos).sort()).toEqual(['A.mp4', 'B.mp4'])
  })

  it('writes nothing where playhound may not change files without asking, or when turned off', async () => {
    const readOnly = new MemDir('Lib', 'prompt')
    lib = readOnly
    noteSpecs(video('Clip.mp4'), { duration: 60 })
    saveThumb(video('Clip.mp4'), JPEG)
    await flushMetadataFolders()
    expect(readOnly.dirs.size).toBe(0)

    lib = new MemDir('Lib')
    freshStart()
    metadataFolderOn.value = false
    noteSpecs(video('Clip.mp4'), { duration: 60 })
    await flushMetadataFolders()
    expect(lib.dirs.size).toBe(0)
  })

  it('follows a rename, and forgets a deleted video with its pictures', async () => {
    const before = video('Clip.mp4')
    noteSpecs(before, { duration: 60, width: 4096, height: 2048 })
    saveThumb(before, JPEG)
    await flushMetadataFolders()
    const after = video('Clip_180_LR.mp4')
    moveMetadata(before, after)
    await flushMetadataFolders()
    let index = JSON.parse((await lib.text('_metadata/index.json'))!)
    expect(Object.keys(index.videos)).toEqual(['Clip_180_LR.mp4'])
    expect(await readThumb(after)).not.toBeNull()

    forgetMetadata(after)
    await flushMetadataFolders()
    index = JSON.parse((await lib.text('_metadata/index.json'))!)
    expect(index.videos).toEqual({})
    expect(lib.dirs.get('_metadata')!.dirs.get('thumbs')!.files.size).toBe(0)
  })

  it('writes the index once for many changes close together', async () => {
    for (let i = 0; i < 50; i++)
      noteSpecs(video(`V${i}.mp4`), { duration: i + 1 })
    await flushMetadataFolders()
    expect(lib.dirs.get('_metadata')!.writes).toBe(1)
  })

  it('says what it holds, so pictures made before it kept them are copied once', async () => {
    const clip = video('Clip.mp4')
    expect(await keptFor(clip, 'thumb')).toBe(false)
    saveThumb(clip, JPEG)
    await flushMetadataFolders()
    expect(await keptFor(clip, 'thumb')).toBe(true)
    expect(await keptFor(clip, 'preview')).toBe(false)
    // Not from a library folder: nothing to copy.
    expect(await keptFor(new File(['x'], 'Loose.mp4'), 'thumb')).toBe(true)
  })

  it('is never listed as part of the library', async () => {
    noteSpecs(video('Clip.mp4'), { duration: 60 })
    saveThumb(video('Clip.mp4'), JPEG)
    await flushMetadataFolders()
    lib.files.set('Clip.mp4', { data: new Blob(['v']), mtime: 1 })
    const files = await collectHandleFiles(lib, 'Lib')
    expect(files.map(f => f.name)).toEqual(['Clip.mp4'])
  })
})
