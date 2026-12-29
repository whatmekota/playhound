import type { ForumSend } from '~/lib/eroscripts'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blobPart } from '~/lib/android/folders'
import { gofileWt, iwaraSources, megaDownloadRequest, pixeldrainFsFiles, pmvhavenVideo, resolvesOnAndroid, soundgasmAudio, UA } from '~/lib/android/hosts'
import { setMediaBase } from '~/lib/android/nativeFile'
import { cookiesOf, forumProxyFetch, nativeFetch, proxyRequest } from '~/lib/android/net'
import { forumWrite, resetForumWriteBudget } from '~/lib/eroscripts'
import { rule34Links } from '../server/hostPages.mjs'

const BASE = 'http://127.0.0.1:41234/tok/'

describe('the resolvers, in the app', () => {
  it('computes Gofile\'s website token as the site does', async () => {
    const now = 1_700_000_000_000
    const expected = createHash('sha256').update(`${UA}::en-US::abc::${Math.floor(now / 1000 / 14400)}::12af056dacea0b`).digest('hex')
    expect(await gofileWt('abc', now)).toBe(expected)
  })

  it('reads Rule34Video\'s download links, best first, once each', () => {
    const html = `
      <a href="https://rule34video.com/get_file/1/a/b/123_480p.mp4/?download=true&amp;x=1">480p</a>
      <a href="https://rule34video.com/get_file/1/a/b/123_1080p.mp4/?download=true&amp;x=1">1080p</a>
      <a href="https://rule34video.com/get_file/1/a/b/123_480p.mp4/?download=true&amp;x=1">again</a>`
    expect(rule34Links(html).map(l => l.height)).toEqual([1080, 480])
    expect(rule34Links(html)[0].url).toContain('&x=1')
  })

  it('finds PMVHaven\'s original upload in the Nuxt payload', () => {
    const html = '<meta property="og:title" content="Song &amp; Dance - PMVHaven">"https:\\u002F\\u002Fbucket.example\\u002Fvideos\\u002Fx\\u002Fclip.mp4"'
    expect(pmvhavenVideo(html)).toEqual({ url: 'https://bucket.example/videos/x/clip.mp4', title: 'Song & Dance' })
    expect(pmvhavenVideo('<html></html>')).toBeNull()
  })

  it('finds the audio and its title on a Soundgasm page', () => {
    const html = '<div class="jp-title" aria-label="title">milking machine 2</div><script>$(this).jPlayer("setMedia", {\n  m4a: "https://media.soundgasm.net/sounds/e7cb2979578df2e343b6f9458e8045960c2d3b49.m4a"\n});</script>'
    expect(soundgasmAudio(html)).toEqual({ url: 'https://media.soundgasm.net/sounds/e7cb2979578df2e343b6f9458e8045960c2d3b49.m4a', title: 'milking machine 2' })
    expect(soundgasmAudio(html.replace(/<div[^>]*>[^<]*<\/div>/, ''), '/u/someone/a%20track')?.title).toBe('a track')
    expect(soundgasmAudio('<html></html>')).toBeNull()
    expect(resolvesOnAndroid('https://soundgasm.net/u/someone/a-track')).toBe(true)
  })

  it('orders Iwara\'s qualities and leaves out the preview', () => {
    const sources = iwaraSources([
      { name: '360', src: { view: '//cdn/360.mp4' } },
      { name: 'preview', src: { view: '//cdn/p.mp4' } },
      { name: 'Source', src: { view: '//cdn/src.mp4' } },
      { name: '540', src: { view: '//cdn/540.mp4' } },
    ])
    expect(sources.map(s => s.label)).toEqual(['Source', '540p', '360p'])
    expect(sources[0].target).toMatchObject({ url: 'https://cdn/src.mp4', headers: { Referer: 'https://www.iwara.tv/' } })
  })

  it('lists a Pixeldrain filesystem folder\'s videos', () => {
    const stat = { base_index: 0, path: [{ type: 'dir' }], children: [
      { type: 'file', name: 'a b.mp4', path: '/me/a b.mp4', file_size: 5 },
      { type: 'file', name: 'notes.txt', path: '/me/notes.txt' },
    ] }
    const items = pixeldrainFsFiles(stat)
    expect(items).toHaveLength(1)
    expect(items[0].sources[0].target).toMatchObject({ url: 'https://pixeldrain.com/api/filesystem/me/a%20b.mp4' })
  })

  it('asks MEGA for a download address the way megajs does', () => {
    expect(JSON.parse(megaDownloadRequest({ downloadId: 'abc' }).request)).toEqual({ a: 'g', g: 1, ssl: 2, p: 'abc' })
    const inFolder = megaDownloadRequest({ downloadId: ['folder', 'node'] })
    expect(inFolder.folder).toBe('folder')
    expect(JSON.parse(inFolder.request)).toMatchObject({ n: 'node' })
  })

  it('resolves its own hosts and leaves yt-dlp sites to the desktop app', () => {
    expect(resolvesOnAndroid('https://pixeldrain.com/u/abc')).toBe(true)
    expect(resolvesOnAndroid('https://mega.nz/file/x#y')).toBe(true)
    expect(resolvesOnAndroid('https://www.pornhub.com/view_video.php?viewkey=1')).toBe(false)
  })
})

describe('nativeFetch', () => {
  let seen: { url: string, init: RequestInit }[] = []

  beforeEach(() => {
    setMediaBase(BASE)
    seen = []
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    setMediaBase(null)
  })

  function answer(res: Response) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      return res
    }))
  }

  it('describes the request to the server\'s "p" route', () => {
    const p = proxyRequest(BASE, 'https://x.example/a?b=1', 'POST', { Referer: 'https://y/', Cookie: 'é=1' }, true)
    expect(p.url).toBe(`${BASE}p?u=${encodeURIComponent('https://x.example/a?b=1')}`)
    expect(p.headers['X-Ph-Method']).toBe('POST')
    expect(p.headers['X-Ph-Jar']).toBe('1')
    expect(JSON.parse(decodeURIComponent(p.headers['X-Ph-Headers']))).toEqual({ Referer: 'https://y/', Cookie: 'é=1' })
  })

  it('hands back the answer with where it ended and the cookies it set', async () => {
    answer(new Response('hi', { status: 200, headers: {
      'Content-Type': 'text/plain',
      'X-Ph-Url': encodeURIComponent('https://x.example/landed'),
      'X-Ph-Set-Cookie': encodeURIComponent(JSON.stringify(['a=1; Path=/', 'b=2'])),
    } }))
    const res = await nativeFetch('https://x.example/start', { headers: { Referer: 'https://r/' } })
    expect(await res.text()).toBe('hi')
    expect(res.url).toBe('https://x.example/landed')
    expect(res.redirected).toBe(true)
    expect(res.headers.get('x-ph-url')).toBeNull()
    expect(cookiesOf(res)).toBe('a=1; b=2')
    expect(seen[0].init.method).toBe('GET')
  })

  it('fails as fetch does when the server could not get through', async () => {
    answer(new Response(JSON.stringify({ error: 'Could not find x.example' }), { status: 502, headers: { 'X-Ph-Error': '1' } }))
    await expect(nativeFetch('https://x.example/')).rejects.toThrow(TypeError)
  })

  it('makes the local proxy\'s forum and Pixeldrain requests', async () => {
    answer(new Response('{}'))
    await forumProxyFetch('http://localhost:7071/latest.json', { headers: { 'X-ES-Cookie': '_t=abc' } })
    await forumProxyFetch('http://localhost:7071/t/x/1.json')
    await forumProxyFetch('http://localhost:7071/pd/AbC123')
    const u = (i: number) => decodeURIComponent(new URL(seen[i].url).searchParams.get('u')!)
    const h = (i: number) => JSON.parse(decodeURIComponent((seen[i].init.headers as Record<string, string>)['X-Ph-Headers']))
    expect(u(0)).toBe('https://discuss.eroscripts.com/latest.json')
    expect(h(0).Cookie).toBe('_t=abc')
    expect((seen[0].init.headers as Record<string, string>)['X-Ph-Jar']).toBeUndefined()
    // No pasted cookie: the app's own session.
    expect((seen[1].init.headers as Record<string, string>)['X-Ph-Jar']).toBe('1')
    expect(u(2)).toBe('https://pixeldrain.com/api/file/AbC123?download')
  })

  it('makes a forum write with its method, body and CSRF token, and no more than a like or a bookmark', async () => {
    answer(new Response('{}'))
    await forumProxyFetch('http://localhost:7071/bookmarks/7.json', { method: 'DELETE', headers: { 'X-CSRF-Token': 'tok', 'X-ES-Cookie': '_t=abc; _forum_session=s' } })
    await forumProxyFetch('http://localhost:7071/bookmarks.json', { method: 'POST', body: 'bookmarkable_id=5', headers: { 'X-CSRF-Token': 'tok', 'Content-Type': 'application/x-www-form-urlencoded' } })
    const own = (i: number) => seen[i].init.headers as Record<string, string>
    const h = (i: number) => JSON.parse(decodeURIComponent(own(i)['X-Ph-Headers']))
    expect(own(0)['X-Ph-Method']).toBe('DELETE')
    expect(decodeURIComponent(new URL(seen[0].url).searchParams.get('u')!)).toBe('https://discuss.eroscripts.com/bookmarks/7.json')
    expect(h(0)['X-CSRF-Token']).toBe('tok')
    expect(h(0).Cookie).toBe('_t=abc; _forum_session=s')
    expect(h(0).Origin).toBe('https://discuss.eroscripts.com')
    expect(own(1)['X-Ph-Method']).toBe('POST')
    expect(seen[1].init.method).toBe('POST')
    expect(new TextDecoder().decode(seen[1].init.body as ArrayBuffer)).toBe('bookmarkable_id=5')
    expect(own(1)['X-Ph-Jar']).toBe('1')
    const calls = seen.length
    await expect(forumProxyFetch('http://localhost:7071/posts.json', { method: 'POST', body: 'a=1' })).rejects.toThrow(TypeError)
    await expect(forumProxyFetch('http://localhost:7071/pd/AbC123', { method: 'DELETE' })).rejects.toThrow(TypeError)
    expect(seen).toHaveLength(calls)
  })

  const own = (i: number) => seen[i].init.headers as Record<string, string>
  const sent = (i: number) => JSON.parse(decodeURIComponent(own(i)['X-Ph-Headers'])) as Record<string, string>

  it('sends a like as a PUT with no body, as the forum\'s own page does', async () => {
    answer(new Response('{}'))
    await forumProxyFetch('http://localhost:7071/discourse-reactions/posts/1001/custom-reactions/heart/toggle.json', {
      method: 'PUT',
      headers: { 'X-CSRF-Token': 'tok', 'X-Requested-With': 'XMLHttpRequest' },
    })
    // The page asks the app's server with a GET (no body to carry); the real method rides in X-Ph-Method.
    expect(seen[0].init.method).toBe('GET')
    expect(seen[0].init.body).toBeUndefined()
    expect(own(0)['X-Ph-Method']).toBe('PUT')
    expect(decodeURIComponent(new URL(seen[0].url).searchParams.get('u')!)).toBe('https://discuss.eroscripts.com/discourse-reactions/posts/1001/custom-reactions/heart/toggle.json')
    expect(sent(0)).toMatchObject({ 'Origin': 'https://discuss.eroscripts.com', 'Referer': 'https://discuss.eroscripts.com/', 'X-CSRF-Token': 'tok' })
    expect(own(0)['X-Ph-Jar']).toBe('1')
  })

  it('hands the forum\'s 429 and its Retry-After back, so the write backs off', async () => {
    answer(new Response('{"extras":{"wait_seconds":30}}', { status: 429, headers: { 'Retry-After': '30' } }))
    const res = await forumProxyFetch('http://localhost:7071/bookmarks.json', { method: 'POST', body: 'bookmarkable_id=5', headers: { 'X-CSRF-Token': 'tok' } })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('30')
  })

  describe('a like through forumWrite', () => {
    const path = '/discourse-reactions/posts/1/custom-reactions/heart/toggle.json'
    /** The app's server: the CSRF answer sets _forum_session (as X-Ph-Set-Cookie), then the like answers. */
    function server() {
      const csrf = new Response(JSON.stringify({ csrf: 'tok' }), { headers: { 'X-Ph-Set-Cookie': encodeURIComponent(JSON.stringify(['_forum_session=s1; path=/; HttpOnly'])) } })
      let n = 0
      vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
        seen.push({ url, init })
        return n++ === 0 ? csrf : new Response('{"current_user_reaction":{"id":"heart"}}')
      }))
    }
    const send: ForumSend = (method, p, init) => forumProxyFetch(`http://localhost:7071${p}`, { method, ...init })

    it('uses the app\'s own session when no cookie was pasted', async () => {
      resetForumWriteBudget()
      server()
      await forumWrite(send, 'PUT', path)
      expect(seen.map((_, i) => own(i)['X-Ph-Method'])).toEqual(['GET', 'PUT'])
      expect(seen.map((_, i) => own(i)['X-Ph-Jar'])).toEqual(['1', '1'])
      expect(seen.map((_, i) => sent(i).Cookie)).toEqual([undefined, undefined])
      expect(sent(1)['X-CSRF-Token']).toBe('tok')
    })

    it('uses the pasted cookie plus the session the CSRF answer set, and not the app\'s jar', async () => {
      resetForumWriteBudget()
      server()
      await forumWrite(send, 'PUT', path, undefined, '_t=abc')
      expect(seen.map((_, i) => own(i)['X-Ph-Jar'])).toEqual([undefined, undefined])
      expect(sent(0).Cookie).toBe('_t=abc')
      expect(sent(1).Cookie).toBe('_t=abc; _forum_session=s1')
    })
  })
})

describe('writing into folders', () => {
  it('takes what a writable stream is handed', async () => {
    expect(await blobPart('text')).toBe('text')
    expect(await blobPart({ type: 'write', data: 'x' })).toBe('x')
    await expect(blobPart({ type: 'seek', position: 3 })).rejects.toThrow()
  })
})
