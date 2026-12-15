import { describe, expect, it } from 'vitest'
import { decodeValue, encodeValue, fileRefs, MissingFile, UnwritableValue, valueSize } from '~/lib/backupValues'

/** Through the file: encoded, written as JSON, read back, decoded. */
const roundTrip = async (v: unknown) => decodeValue(JSON.parse(JSON.stringify(await encodeValue(v))))

describe('plugin values in a backup file', () => {
  it('keep what JSON can\'t: bytes, typed arrays, maps, sets and odd numbers', async () => {
    const floats = new Float32Array([0.5, -2, 3.25])
    const back = await roundTrip({
      list: [1, undefined, 'x'],
      floats,
      view: new Uint8Array([9, 8, 7, 6]).subarray(1, 3),
      map: new Map<unknown, unknown>([['a', 1], [2, new Set(['b'])]]),
      big: 12345678901234567890n,
      nan: Number.NaN,
      inf: -Infinity,
      re: /ab+c/gi,
    }) as Record<string, any>
    expect(back.list).toEqual([1, undefined, 'x'])
    expect(back.floats).toBeInstanceOf(Float32Array)
    expect([...back.floats]).toEqual([0.5, -2, 3.25])
    // Only the bytes the view covers, not the rest of its buffer.
    expect([...back.view]).toEqual([8, 7])
    expect(back.map.get(2)).toEqual(new Set(['b']))
    expect(back.big).toBe(12345678901234567890n)
    expect(Number.isNaN(back.nan)).toBe(true)
    expect(back.inf).toBe(-Infinity)
    expect(back.re.source).toBe('ab+c')
    expect(back.re.flags).toBe('gi')
  })

  it('never take a plugin\'s own `$ph` key for a tag', async () => {
    const v = { $ph: 'bytes', b64: 'AAAA', kind: 'ArrayBuffer', nested: { $ph: 'date' } }
    expect(await roundTrip(v)).toEqual(v)
  })

  it('refuse what has no written form, so that entry is left out whole', async () => {
    class Handle { kind = 'directory' }
    await expect(encodeValue({ dir: new Handle() })).rejects.toBeInstanceOf(UnwritableValue)
    await expect(encodeValue([() => 1])).rejects.toBeInstanceOf(UnwritableValue)
  })
})

describe('plugin values with files of their own (a zip backup)', () => {
  /** A sink keeping what it's handed, as the zip would, for anything over `min` bytes. */
  function sinkOver(min: number) {
    const kept = new Map<string, Uint8Array<ArrayBuffer>>()
    const sink = async (data: Uint8Array | Blob) => {
      const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data.slice()
      if (bytes.length < min)
        return null
      const path = `plugins/x/${kept.size}.bin`
      kept.set(path, bytes as Uint8Array<ArrayBuffer>)
      return path
    }
    return { kept, sink }
  }

  it('hand bytes to the sink and point at them; a few bytes stay as base64', async () => {
    const { kept, sink } = sinkOver(4)
    const value = {
      model: new Uint8Array([1, 2, 3, 4, 5, 6]).buffer,
      view: new Int16Array([7, -8, 9]),
      tiny: new Uint8Array([1]),
      file: new File([new Uint8Array([9, 9, 9, 9, 9])], 'a.wav', { type: 'audio/wav', lastModified: 4 }),
      inMap: new Map([['k', new Uint8Array(10)]]),
    }
    const encoded = JSON.parse(JSON.stringify(await encodeValue(value, sink)))
    expect(encoded.model).toEqual({ $ph: 'file', path: 'plugins/x/0.bin', size: 6, of: 'ArrayBuffer' })
    expect(encoded.view).toEqual({ $ph: 'file', path: 'plugins/x/1.bin', size: 6, of: 'Int16Array' })
    expect(encoded.tiny.$ph).toBe('bytes')
    expect(encoded.file).toEqual({ $ph: 'file', path: 'plugins/x/2.bin', size: 5, of: 'File', type: 'audio/wav', name: 'a.wav', lastModified: 4 })
    expect(fileRefs(encoded).map(r => r.path)).toEqual(['plugins/x/0.bin', 'plugins/x/1.bin', 'plugins/x/2.bin', 'plugins/x/3.bin'])

    const back = decodeValue(encoded, kept) as Record<string, any>
    expect([...new Uint8Array(back.model)]).toEqual([1, 2, 3, 4, 5, 6])
    expect(back.view).toBeInstanceOf(Int16Array)
    expect([...back.view]).toEqual([7, -8, 9])
    expect([...back.tiny]).toEqual([1])
    expect(back.file).toBeInstanceOf(File)
    expect([back.file.name, back.file.type, back.file.lastModified, back.file.size]).toEqual(['a.wav', 'audio/wav', 4, 5])
    expect(back.inMap.get('k')).toEqual(new Uint8Array(10))
  })

  it('never take a plugin\'s own object that looks like a pointer for one', async () => {
    const own = { $ph: 'file', path: 'plugins/x/0.bin', of: 'ArrayBuffer' }
    const encoded = JSON.parse(JSON.stringify(await encodeValue({ own })))
    expect(fileRefs(encoded)).toEqual([])
    expect(decodeValue(encoded, new Map())).toEqual({ own })
  })

  it('throw MissingFile for a file that isn\'t there', async () => {
    expect(() => decodeValue({ $ph: 'file', path: 'plugins/x/9.bin', of: 'ArrayBuffer', size: 1 })).toThrow(MissingFile)
  })

  it('measure about what a value takes in a backup', () => {
    expect(valueSize(new ArrayBuffer(1000))).toBe(1000)
    expect(valueSize(new Blob(['abc']))).toBe(3)
    expect(valueSize({ a: new Uint8Array(500), b: 'x'.repeat(100) })).toBeGreaterThan(600)
    const loop: Record<string, unknown> = {}
    loop.self = loop
    expect(valueSize(loop)).toBeLessThan(20)
  })
})
