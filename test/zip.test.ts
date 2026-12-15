import { Buffer } from 'node:buffer'
import { deflateRawSync, crc32 as nodeCrc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { crc32, looksLikeZip, openZip, ZipDamaged, ZipMissing, ZipTooBig, ZipWriter } from '~/lib/zip'
import { unzip } from '~/plugins/zip'

const enc = new TextEncoder()
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer())
/** The same bytes? (A deep equal of a big array is slow.) */
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))
/** Bytes that aren't all the same, so a CRC or an offset that's wrong shows. */
function noise(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n)
  let x = seed
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0
    out[i] = x >>> 24
  }
  return out
}

describe('crc32', () => {
  it('is the zip one, and carries on across pieces', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xCBF43926)
    expect(crc32(new Uint8Array())).toBe(0)
    const data = noise(100_000)
    expect(crc32(data)).toBe(nodeCrc32(data))
    expect(crc32(data.subarray(30_000), crc32(data.subarray(0, 30_000)))).toBe(crc32(data))
  })
})

describe('zipWriter and openZip', () => {
  it('write files of bytes, Blobs and pieces that any zip reader reads back, names and CRCs and all', async () => {
    const big = noise(300_000, 7)
    const zip = new ZipWriter()
    await zip.add('backup.json', [enc.encode('{"a":'), enc.encode('1}')])
    await zip.add('plugins/playmate/0.bin', big)
    await zip.add('plugins/phsounds/0.bin', new Blob([noise(5000, 3) as Uint8Array<ArrayBuffer>]))
    await zip.add('naïve ü.txt', enc.encode('utf-8 name'))
    await zip.add('empty', new Uint8Array())
    expect(zip.count).toBe(5)
    const blob = zip.finish()
    expect(blob.type).toBe('application/zip')
    expect(blob.size).toBe(zip.size)

    // The plugin reader, written separately, agrees.
    const all = await unzip(await bytesOf(blob))
    expect(all.map(e => e.path)).toEqual(['backup.json', 'plugins/playmate/0.bin', 'plugins/phsounds/0.bin', 'naïve ü.txt', 'empty'])
    expect(same(all[1].data, big)).toBe(true)

    const read = await openZip(blob)
    expect([...read.items.keys()]).toEqual(all.map(e => e.path))
    expect(await read.text('backup.json')).toBe('{"a":1}')
    expect(same(await read.bytes('plugins/playmate/0.bin'), big)).toBe(true)
    expect(await read.bytes('plugins/phsounds/0.bin')).toEqual(noise(5000, 3))
    expect(await read.text('naïve ü.txt')).toBe('utf-8 name')
    expect((await read.bytes('empty')).length).toBe(0)
    const item = read.items.get('plugins/playmate/0.bin')!
    expect([item.method, item.size, item.packed, item.crc]).toEqual([0, big.length, big.length, nodeCrc32(big)])
    expect(looksLikeZip((await bytesOf(blob)).subarray(0, 4))).toBe(true)
    expect(looksLikeZip(enc.encode('{"_app"'))).toBe(false)
  })

  it('read a file at a time from the Blob, never the whole archive', async () => {
    const zip = new ZipWriter()
    await zip.add('a.bin', noise(200_000, 1))
    await zip.add('b.bin', noise(200_000, 2))
    await zip.add('small.txt', enc.encode('hi'))
    const real = zip.finish()
    const reads: number[] = []
    const watched = {
      size: real.size,
      type: real.type,
      slice: (start?: number, end?: number) => {
        const part = real.slice(start, end)
        reads.push(part.size)
        return part
      },
    } as unknown as Blob

    const read = await openZip(watched)
    // The end record and the directory: well under one file's size.
    expect(reads.reduce((s, n) => s + n, 0)).toBeLessThan(70_000)
    reads.length = 0
    expect(await read.text('small.txt')).toBe('hi')
    expect(reads.reduce((s, n) => s + n, 0)).toBeLessThan(100)
    reads.length = 0
    await read.bytes('b.bin')
    expect(reads.reduce((s, n) => s + n, 0)).toBeLessThan(200_100)
  })

  it('refuse a damaged file, and say when one is missing', async () => {
    const zip = new ZipWriter()
    await zip.add('a.bin', noise(1000))
    await zip.add('b.bin', noise(1000, 9))
    const bytes = await bytesOf(zip.finish())
    bytes[30 + 'a.bin'.length + 500] ^= 0xFF
    const read = await openZip(new Blob([bytes]))
    await expect(read.bytes('a.bin')).rejects.toBeInstanceOf(ZipDamaged)
    expect(await read.bytes('b.bin')).toEqual(noise(1000, 9))
    await expect(read.bytes('c.bin')).rejects.toBeInstanceOf(ZipMissing)
    await expect(openZip(new Blob(['not a zip at all']))).rejects.toThrow('Not a zip')
    // Cut short: the directory is gone.
    await expect(openZip(new Blob([bytes.subarray(0, bytes.length - 40)]))).rejects.toThrow()
  })

  it('read files a zip program compressed', async () => {
    const data = enc.encode('{"_app":"playhound"} '.repeat(200))
    const packed = new Uint8Array(deflateRawSync(data))
    const name = enc.encode('backup.json')
    const loc = new DataView(new ArrayBuffer(30))
    loc.setUint32(0, 0x04034B50, true)
    loc.setUint16(8, 8, true)
    loc.setUint32(14, nodeCrc32(data), true)
    loc.setUint32(18, packed.length, true)
    loc.setUint32(22, data.length, true)
    loc.setUint16(26, name.length, true)
    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014B50, true)
    cen.setUint16(10, 8, true)
    cen.setUint32(16, nodeCrc32(data), true)
    cen.setUint32(20, packed.length, true)
    cen.setUint32(24, data.length, true)
    cen.setUint16(28, name.length, true)
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054B50, true)
    end.setUint16(8, 1, true)
    end.setUint16(10, 1, true)
    end.setUint32(12, 46 + name.length, true)
    end.setUint32(16, 30 + name.length + packed.length, true)
    const blob = new Blob([loc.buffer, name, packed, cen.buffer, name, end.buffer])
    const read = await openZip(blob)
    expect(read.items.get('backup.json')?.method).toBe(8)
    // Unpacked by Node's own stream here: compared as text, the arrays are of another realm.
    expect(await read.text('backup.json')).toBe(new TextDecoder().decode(data))
  })

  it('stop short of what a zip can say, before anything of the file goes in', async () => {
    const zip = new ZipWriter(4096)
    await zip.add('a.bin', noise(2000))
    await expect(zip.add('b.bin', noise(2000))).rejects.toBeInstanceOf(ZipTooBig)
    expect(zip.count).toBe(1)
    await zip.add('c.bin', noise(500))
    const read = await openZip(zip.finish())
    expect([...read.items.keys()]).toEqual(['a.bin', 'c.bin'])
    expect(zip.size).toBeLessThanOrEqual(4096)
    await expect(zip.add('a.bin', new Uint8Array(1))).rejects.toThrow('already')
  })
})
