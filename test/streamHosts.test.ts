import { describe, expect, it } from 'vitest'
import { sourcesFrom } from '../server/ytdlp.mjs'
import { crawledLinkTitle, detectStreamHost, friendlyResolveError, knownSize } from '../src/lib/streamHosts'

const id = (href: string) => detectStreamHost(href)?.id ?? null

describe('stream hosts', () => {
  it('knows the hosts playhound resolves itself', () => {
    expect(id('https://pixeldrain.com/u/V4cuSoQc')).toBe('pixeldrain')
    expect(id('https://pixeldrain.com/l/oW2dJrae')).toBe('pixeldrain')
    expect(id('https://pixeldrain.com/d/abc123')).toBe('pixeldrain')
    expect(id('https://gofile.io/d/mV4t8p')).toBe('gofile')
    expect(id('https://www.iwara.tv/video/canvVDQxSp574K/impregnate-me-hmv')).toBe('iwara')
    expect(id('https://www.iwara.tv/videos/canvVDQxSp574K')).toBe('iwara')
    expect(id('https://rule34video.com/video/3773837/duke-shiwa/')).toBe('rule34video')
    expect(id('https://rule34video.com/videos/3135969/boom-mlp-hmv/')).toBe('rule34video')
    expect(id('https://pmvhaven.com/video/furry-hmv_6a91a6139318cecabab8a769')).toBe('pmvhaven')
    expect(id('https://soundgasm.net/u/SofConMac/milking-machine-2')).toBe('soundgasm')
    expect(id('https://mega.nz/file/AbCdEf#key')).toBe('mega')
    expect(id('https://mega.nz/folder/AbCdEf#key')).toBe('mega')
    expect(id('https://mega.nz/#!AbCdEf!key')).toBe('mega')
    expect(id('https://mega.co.nz/#!AbCdEf!key')).toBe('mega')
    expect(id('https://mega.nz/embed/AbCdEf#key')).toBe('mega')
    expect(id('https://mega.nz/embed#!AbCdEf!key')).toBe('mega')
  })

  it('marks the sites that go through yt-dlp', () => {
    expect(detectStreamHost('https://x.com/someone/status/2085468445919875278')).toMatchObject({ id: 'twitter', ytdlp: true })
    expect(detectStreamHost('https://cn.pornhub.com/view_video.php?viewkey=abc')).toMatchObject({ id: 'pornhub', ytdlp: true })
    expect(id('https://hanime1.me/watch?v=12345')).toBe('hanime1')
    expect(id('https://rule34.xyz/post/4642595')).toBe('rule34xyz')
    expect(id('https://rule34.xxx/index.php?page=post&s=view&id=123')).toBe('rule34xxx')
    expect(id('https://bunkr.cr/f/tckQdmvJy39zG')).toBe('bunkr')
    expect(detectStreamHost('https://gofile.io/d/mV4t8p')?.ytdlp).toBe(false)
  })

  it('leaves profiles, shops and the forum itself alone', () => {
    expect(id('https://www.iwara.tv/profile/someone')).toBeNull()
    expect(id('https://pmvhaven.com/profile/6ac3f5d701e438c2b22082af')).toBeNull()
    expect(id('https://soundgasm.net/u/SofConMac')).toBeNull()
    expect(id('https://x.com/someone')).toBeNull()
    expect(id('https://www.patreon.com/someone')).toBeNull()
    expect(id('https://discord.gg/abc')).toBeNull()
    expect(id('https://discuss.eroscripts.com/t/x/1')).toBeNull()
    expect(id('not a link')).toBeNull()
    expect(id('ftp://pixeldrain.com/u/abc')).toBeNull()
  })
})

describe('friendlyResolveError', () => {
  it('puts MEGA\'s error codes in words', () => {
    expect(friendlyResolveError('ENOENT (-9): Object (typically, node or user) not found. Wrong password?')).toMatch(/gone from MEGA/)
    expect(friendlyResolveError('EOVERQUOTA (-17): Request over quota')).toMatch(/transfer limit/)
    expect(friendlyResolveError('EWHATEVER (-99)')).toBe('MEGA refused the link (error -99).')
  })

  it('explains an expired MEGA link and one without its key', () => {
    expect(friendlyResolveError('EEXPIRED (-8): The upload target URL you are trying to access has expired.')).toMatch(/expired/)
    expect(friendlyResolveError('Invalid URL: no hash')).toMatch(/no key/)
  })

  it('leaves other errors alone', () => {
    expect(friendlyResolveError('Pixeldrain: no video there')).toBe('Pixeldrain: no video there')
  })
})

describe('yt-dlp formats', () => {
  it('plays YouTube\'s picture-only HLS from its master playlist, which has the sound', () => {
    const v = (height: number) => ({ protocol: 'm3u8_native', vcodec: 'avc1', acodec: 'none', height, url: `v${height}`, manifest_url: 'master' })
    expect(sourcesFrom([{ protocol: 'https', vcodec: 'none', acodec: 'mp4a', url: 'a' }, v(720), v(1080)]))
      .toMatchObject([{ label: 'Auto, up to 1080p', kind: 'hls', target: { type: 'hls', url: 'master' } }])
    // Variants with sound in them (Pornhub): one source each, best first.
    const p = (height: number) => ({ protocol: 'm3u8_native', vcodec: 'avc1', height, url: `p${height}`, manifest_url: 'master' })
    expect(sourcesFrom([p(480), p(720)]).map(s => s.target.url)).toEqual(['p720', 'p480'])
  })

  it('keeps a size the site gives, and not yt-dlp\'s guess from the bitrate', () => {
    const f = (height: number, sizes: object) => ({ protocol: 'https', vcodec: 'avc1', acodec: 'mp4a', height, url: `f${height}`, ...sizes })
    expect(sourcesFrom([f(1080, { filesize: 734_003_200 }), f(720, { filesize_approx: 400_000_000 })]).map(s => s.size)).toEqual([734_003_200, null])
  })

  it('says what YouTube\'s bot check means', () => {
    expect(friendlyResolveError('ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies-from-browser')).toContain('sign in first')
  })
})

describe('link titles from the forum\'s crawler', () => {
  it('keeps a real name, and drops what only names the host', () => {
    expect(crawledLinkTitle('Bouncy Ride v2.mp4 ~ pixeldrain')).toBe('Bouncy Ride v2')
    expect(crawledLinkTitle('Mega Milk Compilation')).toBe('Mega Milk Compilation')
    for (const generic of ['Gofile — Cloud Storage Made Simple', '89.99 MB file on MEGA', 'MEGA', 'Just a moment...'])
      expect(crawledLinkTitle(generic)).toBeNull()
    expect(crawledLinkTitle('Iwara', { label: 'Iwara' })).toBeNull()
  })
})

describe('a video\'s size before it downloads', () => {
  const src = (size: number | null = null) => ({ label: 'Original', height: 0, size, kind: 'file' as const, url: 'u' })
  it('is the file\'s, from a host that names it (Pixeldrain, Gofile, MEGA)', () => {
    expect(knownSize({ title: 'clip.mp4', size: 1_288_490_189, sources: [src()] }, src())).toBe(1_288_490_189)
  })

  it('is the picked quality\'s own when there are several', () => {
    const item = { title: 'clip', size: 999, sources: [src(500), src(null)] }
    expect(knownSize(item, item.sources[0])).toBe(500)
    // Not the file's size for another quality.
    expect(knownSize(item, item.sources[1])).toBeNull()
  })

  it('is nothing when the host doesn\'t say', () => {
    expect(knownSize({ title: 'iwara', size: null, sources: [src()] }, src())).toBeNull()
    expect(knownSize({ title: 'x', size: 0, sources: [src()] }, src())).toBeNull()
    expect(knownSize(undefined, null)).toBeNull()
  })
})
