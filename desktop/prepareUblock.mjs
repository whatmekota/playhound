import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

// Only the build and development launchers download extension code. A release
// includes an unpacked, verified copy and never needs GitHub on first use.
const version = '1.77.4'
const digest = 'fe5c6ed9c6edfaf0dce1cff875b2629f647be40b8ac571c1a5f8fece8d22e5c4'
const archive = `uBlock0_${version}.chromium.zip`
const url = `https://github.com/gorhill/uBlock/releases/download/${version}/${archive}`
const staging = fileURLToPath(new URL('../.desktop/', import.meta.url))

export async function prepareUblock() {
  await fs.mkdir(staging, { recursive: true })
  const cache = path.join(staging, archive)
  let data = await fs.readFile(cache).catch(() => null)
  if (!data) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) })
    if (!res.ok)
      throw new Error(`uBlock Origin download failed (HTTP ${res.status})`)
    data = new Uint8Array(await res.arrayBuffer())
  }
  if (createHash('sha256').update(data).digest('hex') !== digest) {
    await fs.rm(cache, { force: true })
    throw new Error('uBlock Origin archive checksum mismatch')
  }
  await fs.writeFile(cache, data)
  const dest = path.join(staging, 'ublock')
  const temp = await fs.mkdtemp(path.join(staging, 'ublock-'))
  try {
    for (const [file, bytes] of Object.entries(unzipSync(data))) {
      if (file.endsWith('/'))
        continue
      const parts = file.split('/')
      if (parts.shift() !== 'uBlock0.chromium' || parts.some(p => !p || p === '..' || /[:\\]/.test(p)))
        throw new Error('Invalid uBlock Origin archive path')
      const target = path.join(temp, ...parts)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, bytes)
    }
    const page = path.join(temp, 'background.html')
    const html = await fs.readFile(page, 'utf8')
    const anchor = '<script src="js/vapi.js"></script>'
    if (!html.includes(anchor))
      throw new Error('Unexpected uBlock Origin background page')
    await fs.copyFile(new URL('./ublockCompat.js', import.meta.url), path.join(temp, 'playhound.js'))
    await fs.writeFile(page, html.replace(anchor, `${anchor}\n<script src="playhound.js"></script>`))
    await fs.writeFile(path.join(temp, 'PLAYHOUND.txt'), `uBlock Origin ${version} (GPLv3 or later). Source: https://github.com/gorhill/uBlock/tree/${version}\nPlayHound added playhound.js to background.html for Electron compatibility. See LICENSE.txt.\n`)
    await fs.rm(dest, { recursive: true, force: true })
    await fs.rename(temp, dest)
    return dest
  }
  finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}
