import { describe, expect, it } from 'vitest'
import { pixeldrainItems, pixeldrainListing, pmvhavenVideo, rule34Failure, rule34Files } from '../server/hostPages.mjs'
import { linkFailure } from '../src/lib/linkFailure'

// What a host's page or API says, read the same way on the desktop and on Android.

/** A Nuxt payload as PMVHaven's pages carry it (devalue: objects hold indices into the one array). */
function nuxtPage(video: Record<string, unknown>) {
  const a: unknown[] = [['ShallowReactive', 1], { data: 2 }, {}]
  const ref = (v: unknown) => a.push(v) - 1
  const o: Record<string, number> = {}
  for (const [k, v] of Object.entries(video))
    o[k] = ref(v)
  a.push(o)
  return `<html><head></head><body><div id="__nuxt"></div><script type="application/json" data-nuxt-data="nuxt-app" id="__NUXT_DATA__">${JSON.stringify(a)}</script></body></html>`
}

describe('pMVHaven', () => {
  it('reads the video from the page\'s Nuxt payload: an older upload in its uploader\'s folder', () => {
    const html = nuxtPage({ _id: 'x1', title: '  Body Burning PMV ', videoUrl: 'https://video.pmvhavencloud.example/64a0c3/body-burning.mp4', height: 1080, fileSize: 512_000_000 })
    expect(pmvhavenVideo(html)).toEqual({ url: 'https://video.pmvhavencloud.example/64a0c3/body-burning.mp4', title: 'Body Burning PMV', height: 1080, size: 512_000_000 })
  })

  it('leaves out what the payload does not say', () => {
    expect(pmvhavenVideo(nuxtPage({ videoUrl: 'https://v.example/videos/a.mp4', title: '' }))).toEqual({ url: 'https://v.example/videos/a.mp4', title: null, height: 0, size: null })
  })

  it('falls back to the first /videos/ file on the page without a payload, its slashes unescaped', () => {
    const html = '<script>window.x={"src":"https:\\u002F\\u002Fcdn.example\\u002Fvideos\\u002Fclip_1080p.mp4"}</script>'
    expect(pmvhavenVideo(html)).toEqual({ url: 'https://cdn.example/videos/clip_1080p.mp4', title: null, height: 0, size: null })
  })

  it('finds nothing on a page without a video, or with a payload that is not JSON', () => {
    expect(pmvhavenVideo('<html><body>Not found</body></html>')).toBe(null)
    expect(pmvhavenVideo('<script id="__NUXT_DATA__">{broken</script>')).toBe(null)
    // A payload whose address is not https is not taken.
    expect(pmvhavenVideo(nuxtPage({ videoUrl: 'javascript:alert(1)' }))).toBe(null)
  })
})

describe('pixeldrain shares', () => {
  const target = (f: any) => ({ type: 'http', url: `https://pixeldrain.example/api/filesystem${f.path}` })
  const file = (path: string, size: number) => ({ type: 'file', path, name: path.split('/').pop(), file_size: size })

  it('lists a folder\'s files and its subfolders to look in', () => {
    const stat = { path: [{ type: 'dir', path: '/abc' }], base_index: 0, children: [file('/abc/Clip.mp4', 10), { type: 'dir', path: '/abc/1080p', name: '1080p' }] }
    expect(pixeldrainListing(stat)).toEqual({ files: [file('/abc/Clip.mp4', 10)], dirs: ['/abc/1080p'] })
    // A link to one file in it: that file.
    expect(pixeldrainListing({ path: [{ type: 'dir', path: '/abc' }, file('/abc/Clip.mp4', 10)], base_index: 1 })).toEqual({ files: [file('/abc/Clip.mp4', 10)], dirs: [] })
    expect(pixeldrainListing(null)).toEqual({ files: [], dirs: [] })
  })

  it('makes one video kept per quality folder one item, the best quality first', () => {
    const items = pixeldrainItems([
      file('/abc/1080p/Clip.mp4', 1_000),
      file('/abc/2160p/Clip.mp4', 4_000),
      file('/abc/4k/Other.mp4', 9_000),
      file('/abc/720p/Clip.mp4', 500),
      file('/abc/1080p/Other.mp4', 2_000),
      file('/abc/Loose.webm', 300),
      file('/abc/readme.txt', 5),
    ], target)
    expect(items.map(i => [i.title, i.size, i.sources.map((s: any) => s.label)])).toEqual([
      ['Clip.mp4', 4_000, ['2160p', '1080p', '720p']],
      ['Other.mp4', 9_000, ['2160p', '1080p']],
      ['Loose.webm', 300, ['Original']],
    ])
    expect(items[0]!.sources[0]).toMatchObject({ height: 2160, kind: 'file', size: 4_000, target: { url: 'https://pixeldrain.example/api/filesystem/abc/2160p/Clip.mp4' } })
  })

  it('keeps videos of the same name in different folders apart', () => {
    const items = pixeldrainItems([file('/abc/Part A/1080p/Clip.mp4', 1), file('/abc/Part B/1080p/Clip.mp4', 2)], target)
    expect(items).toHaveLength(2)
  })

  it('takes a folder named like a quality only as a quality: 8k is 4320p, 2k 1440p', () => {
    const items = pixeldrainItems([file('/abc/8k/V.mp4', 8), file('/abc/2k/V.mp4', 2)], target)
    expect(items[0]!.sources.map((s: any) => s.height)).toEqual([4320, 1440])
  })
})

describe('rule34video', () => {
  const file = (q: string) => `https://rule34video.com/get_file/1/a/7/7_${q}.mp4/?t=1`
  const page = `<a href="${file('480p')}&amp;download=true">480p</a><a href="${file('1080p')}&amp;download=true">1080p</a>`
  const embed = `<link href="https://rule34video.com/video/7/clip/" rel="canonical"/> video_url: '${file('360')}&embed=true',`
  const site = (pages: Record<string, string>, status = 404) => {
    const asked: string[] = []
    return {
      asked,
      open: async (url: string) => {
        asked.push(url)
        return { status: pages[url] ? 200 : status, html: pages[url] ?? '', cookie: `from=${asked.length}` }
      },
    }
  }
  const FULL = 'https://rule34video.com/video/7/clip/'
  const EMBED = 'https://rule34video.com/embed/7'

  it('reads the page once when it has the links, www. or not', async () => {
    const s = site({ [FULL]: page })
    const r = await rule34Files(new URL('https://www.rule34video.com/video/7/clip/'), s.open)
    expect(r.files?.map(f => f.height)).toEqual([1080, 480])
    expect(s.asked).toEqual([FULL])
  })

  it('finds the full address of a link without its title part', async () => {
    const s = site({ [EMBED]: embed, [FULL]: page })
    const r = await rule34Files(new URL('https://rule34video.com/video/7'), s.open)
    expect(r).toMatchObject({ referer: FULL, cookie: 'from=3' })
    expect(r.files?.[0].height).toBe(1080)
  })

  it('takes the embed page\'s own file when the page gives none', async () => {
    const r = await rule34Files(new URL(FULL), site({ [EMBED]: embed }, 403).open)
    expect(r.files).toEqual([{ url: `${file('360')}&embed=true`, height: 360 }])
  })

  it('tells a removed video from a site that turned us away', async () => {
    const why = async (status: number) => rule34Failure(await rule34Files(new URL(FULL), site({}, status).open) as any)
    expect(linkFailure(await why(404))).toBe('gone')
    expect(linkFailure(await why(403))).toBe('unreachable')
    expect(linkFailure(await why(502))).toBe('unreachable')
    expect(linkFailure(await why(429))).toBe('limited')
    expect(linkFailure(rule34Failure({ removed: false, status: 200 }))).toBe('error')
  })
})
