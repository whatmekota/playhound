import { describe, expect, it } from 'vitest'
import { decodeValue, encodeValue, UnwritableValue } from '~/lib/backupValues'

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
