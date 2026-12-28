import type { ResolvedStream, StreamItem, StreamSource } from '../streamHosts'
import { pixeldrainItems, pixeldrainListing, pmvhavenVideo as pmvhavenData } from '../../../server/hostPages.mjs'
import { cookiesOf, nativeFetch, registerMega, registerStream } from './net'

/**
 * Links from a post, made playable in the Android app: the resolvers of
 * server/hosts.mjs, run in the page with nativeFetch in place of Node's
 * fetch, so nothing needs the desktop app's proxy. Each answers the same
 * shape as the proxy's /resolve, with every source already registered on
 * the app's loopback server (net.ts registerStream), so its `url` plays in
 * a <video> with the headers the host wants.
 *
 * Kept in step with server/hosts.mjs by hand; what is parsed out of a page
 * or an answer is in small functions of its own, with tests.
 *
 * yt-dlp is a desktop program: sites only it knows say so.
 */

/** A UA the hosts take; Gofile's website token is computed over it, so it goes on every request. */
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

const VIDEO = /\.(?:mp4|m4v|webm|mkv|mov|mp3|m4a|aac|ogg|opus|flac|wav)$/i
// Fewer than the desktop's 2000 on purpose: here every source is registered
// with the app's loopback server, one bridge call at a time, before the list
// shows (resolveHere), so a pack folder of a thousand videos would keep the
// phone busy for a long while first. 200 is plenty to pick from on a phone.
const MAX_ITEMS = 200

export class ResolveError extends Error {
  constructor(message: string, readonly code: string | null = null) {
    super(message)
  }
}

/** A source before it is registered: how to fetch it. */
export interface PendingSource {
  label: string
  height: number
  kind: 'file' | 'hls'
  target: { type: 'http', url: string, headers: Record<string, string>, name: string } | { type: 'mega', request: string, folder: string | null, key: Uint8Array, size: number, name: string }
}

export interface PendingItem {
  title: string
  size: number | null
  sources: PendingSource[]
}

const one = (title: string, sources: PendingSource[], size: number | null = null): PendingItem => ({ title, size, sources })
const byName = (a: PendingItem, b: PendingItem) => a.title.localeCompare(b.title, undefined, { numeric: true })

function get(url: string, headers: Record<string, string> = {}, init: RequestInit = {}) {
  return nativeFetch(url, { ...init, headers: { 'User-Agent': UA, ...headers } })
}

async function json(url: string, headers: Record<string, string> = {}, init: RequestInit = {}): Promise<any> {
  const res = await get(url, { Accept: 'application/json', ...headers }, init)
  const text = await res.text()
  try {
    return JSON.parse(text)
  }
  catch {
    throw new ResolveError(`${new URL(url).hostname} answered ${res.status} with a page, not data`)
  }
}

async function hex(algo: 'SHA-1' | 'SHA-256', text: string): Promise<string> {
  const d = await crypto.subtle.digest(algo, new TextEncoder().encode(text))
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('')
}

// ─── Pixeldrain ───────────────────────────────────────────────────────────────
const PD_HEADERS = { Referer: 'https://pixeldrain.com/', Origin: 'https://pixeldrain.com' }
const pdSource = (id: string, name: string): PendingSource => ({ label: 'Original', height: 0, kind: 'file', target: { type: 'http', url: `https://pixeldrain.com/api/file/${id}`, headers: PD_HEADERS, name } })

/** The files of a /d/ (filesystem) share, from its ?stat answer. */
const pdFsUrl = (p: string) => `https://pixeldrain.com/api/filesystem${String(p).split('/').map(encodeURIComponent).join('/')}`

/** A filesystem share's videos from its files (server/hostPages.mjs: a video kept per quality folder is one item). */
export function pixeldrainFsFiles(stat: any, more: any[] = []): PendingItem[] {
  return pixeldrainItems([...pixeldrainListing(stat).files, ...more], (f: any) => ({ type: 'http', url: pdFsUrl(f.path), headers: PD_HEADERS, name: f.name })) as PendingItem[]
}

/** Subfolders of a filesystem share looked in, at most (as server/hosts.mjs). */
const PD_DIRS = 24

async function pixeldrain(u: URL): Promise<PendingItem[]> {
  const [, kind, id] = u.pathname.match(/^\/([uld]|api\/file)\/([\w-]+)/) ?? []
  if (kind === 'u' || kind === 'api/file') {
    const info = await json(`https://pixeldrain.com/api/file/${id}/info`)
    if (!info?.name)
      throw new ResolveError('Pixeldrain: file not found')
    // A zip or a picture: resolveHere() says there is no video there.
    return VIDEO.test(info.name) ? [one(info.name, [pdSource(id, info.name)], info.size)] : []
  }
  if (kind === 'l') {
    const list = await json(`https://pixeldrain.com/api/list/${id}`)
    return (list.files ?? []).filter((f: any) => VIDEO.test(f.name)).map((f: any) => one(f.name, [pdSource(f.id, f.name)], f.size))
  }
  if (kind === 'd') {
    // The folder, and its subfolders two deep (a share often keeps a video once per quality: "1080p/", "2160p/").
    const top = await json(`${pdFsUrl(decodeURIComponent(u.pathname.slice(2)))}?stat`)
    const more: any[] = []
    let level = pixeldrainListing(top).dirs.slice(0, PD_DIRS)
    let asked = level.length
    for (let depth = 1; depth < 3 && level.length; depth++) {
      const next: string[] = []
      for (const listing of await Promise.all(level.map(p => json(`${pdFsUrl(p)}?stat`)))) {
        const { files, dirs } = pixeldrainListing(listing)
        more.push(...files)
        if (depth < 2)
          next.push(...dirs.slice(0, Math.max(0, PD_DIRS - asked - next.length)))
      }
      asked += next.length
      level = next
    }
    return pixeldrainFsFiles(top, more)
  }
  throw new ResolveError('Pixeldrain: unknown link shape')
}

// ─── Gofile ───────────────────────────────────────────────────────────────────
/** What gofile.io/js/wt.obf.js computes (server/hosts.mjs gofileWt). */
export function gofileWt(token: string, now = Date.now(), ua = UA): Promise<string> {
  return hex('SHA-256', `${ua}::en-US::${token}::${Math.floor(now / 1000 / 14400)}::12af056dacea0b`)
}

const GOFILE_BUSY = 'Gofile is limiting visitors right now. Try again in a few minutes.'

/** Gofile's answer as data. A rate limit, or a page in its place (an HTML 429 from its front), says so plainly. */
async function gofileJson(url: string, headers: Record<string, string> = {}, init: RequestInit = {}): Promise<any> {
  const res = await get(url, { Accept: 'application/json', ...headers }, init)
  const text = await res.text()
  if (res.status === 429)
    throw new ResolveError(GOFILE_BUSY)
  try {
    return JSON.parse(text)
  }
  catch {
    throw new ResolveError(`Gofile answered ${res.status} with a page, not data`)
  }
}

// One guest account does for every link: Gofile limits how often one is made.
// Kept a few hours at most, besides being dropped when Gofile turns it down,
// so one it stopped taking for a reason we don't recognise never sticks.
const GOFILE_ACCOUNT_MS = 4 * 60 * 60_000
let gofileAccount: Promise<string> | null = null
let gofileAccountAt = 0
function gofileToken(): Promise<string> {
  if (gofileAccount && Date.now() - gofileAccountAt > GOFILE_ACCOUNT_MS)
    gofileAccount = null
  if (!gofileAccount) {
    gofileAccountAt = Date.now()
    const made: Promise<string> = gofileJson('https://api.gofile.io/accounts', {}, { method: 'POST' })
      .then((acc) => {
        if (!acc?.data?.token)
          throw new ResolveError(acc?.status === 'error-rateLimit' ? GOFILE_BUSY : 'Gofile would not hand out a guest token')
        return acc.data.token as string
      })
      .catch((err) => {
        // Only if no newer one has taken its place meanwhile.
        if (gofileAccount === made)
          gofileAccount = null
        throw err
      })
    gofileAccount = made
  }
  return gofileAccount
}

async function gofile(u: URL, retried = false): Promise<PendingItem[]> {
  const id = u.pathname.match(/^\/d\/([\w-]+)/)?.[1]
  if (!id)
    throw new ResolveError('Gofile: unknown link shape')
  const account = gofileToken()
  const token = await account
  const headers = { 'Authorization': `Bearer ${token}`, 'X-Website-Token': await gofileWt(token), 'X-BL': 'en-US' }
  const items: PendingItem[] = []
  async function walk(folderId: string, depth: number) {
    const res = await gofileJson(`https://api.gofile.io/contents/${folderId}`, headers)
    // At any depth: half a folder would look like all of it.
    if (res.status === 'error-rateLimit')
      throw new ResolveError(GOFILE_BUSY)
    if (res.status !== 'ok') {
      if (depth > 0)
        return
      // The account has lapsed: one new one, once. Another link may have
      // replaced it already; that newer one stays.
      if (!retried && /token|auth/i.test(res.status)) {
        if (gofileAccount === account)
          gofileAccount = null
        items.push(...await gofile(u, true))
        return
      }
      throw new ResolveError(res.status === 'error-notFound' ? 'Gofile: deleted or expired' : `Gofile: ${res.status}`)
    }
    // A link can be to one file rather than a folder.
    for (const c of res.data.type === 'file' ? [res.data] : Object.values<any>(res.data.children ?? {})) {
      if (c.type === 'file' && VIDEO.test(c.name) && c.link)
        items.push(one(c.name, [{ label: 'Original', height: 0, kind: 'file', target: { type: 'http', url: c.link, headers: { Cookie: `accountToken=${token}` }, name: c.name } }], c.size))
      else if (c.type === 'folder' && depth < 2)
        await walk(c.id, depth + 1)
    }
  }
  await walk(id, 0)
  return items.sort(byName)
}

// ─── Iwara ────────────────────────────────────────────────────────────────────
/** The X-Version header Iwara's file list wants: SHA-1 of "<file id>_<expires>_<salt>". */
export function iwaraXVersion(fileUrl: string): Promise<string> {
  const f = new URL(fileUrl)
  return hex('SHA-1', `${f.pathname.split('/').pop()}_${f.searchParams.get('expires')}_5nFp9kmbNnHdAFhaqMvt`)
}

/** Iwara's file list as sources, best first; the preview is left out. */
export function iwaraSources(list: any[]): PendingSource[] {
  return list
    .filter(s => s.name !== 'preview' && s.src?.view)
    .map(s => ({ s, height: s.name === 'Source' ? 99999 : Number.parseInt(s.name) || 0 }))
    .sort((a, b) => b.height - a.height)
    .map(({ s, height }) => ({
      label: s.name === 'Source' ? 'Source' : `${s.name}p`,
      height,
      kind: 'file' as const,
      target: { type: 'http' as const, url: `https:${s.src.view}`, headers: { Referer: 'https://www.iwara.tv/' }, name: 'x.mp4' },
    }))
}

async function iwara(u: URL): Promise<PendingItem[]> {
  const id = u.pathname.match(/^\/videos?\/([\w-]+)/)?.[1]
  if (!id)
    throw new ResolveError('Iwara: not a video link')
  const info = await json(`https://api.iwara.tv/video/${id}`)
  if (!info?.fileUrl)
    throw new ResolveError(info?.message === 'errors.privateVideo' ? 'Iwara: private video' : info?.message === 'errors.notFound' ? 'Iwara: video removed' : `Iwara: ${info?.message ?? 'no file (its API may have turned the app away)'}`)
  const list = await json(info.fileUrl, { 'X-Version': await iwaraXVersion(info.fileUrl), 'Referer': 'https://www.iwara.tv/' })
  if (!Array.isArray(list))
    throw new ResolveError('Iwara refused the file list')
  return [one(info.title ?? id, iwaraSources(list))]
}

// ─── Rule34Video ──────────────────────────────────────────────────────────────
/** As server/hosts.mjs: numbered characters, decimal (&#39;) or hex (&#x27;); one past Unicode stays as written. */
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+|x[\da-f]+);/gi, (m, n: string) => {
      const code = /^x/i.test(n) ? Number.parseInt(n.slice(1), 16) : Number(n)
      return code > 0x10FFFF ? m : String.fromCodePoint(code)
    })
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

export const metaTitle = (html: string) => decodeEntities(html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/)?.[1] ?? html.match(/<title>([^<]+)/)?.[1] ?? '').trim()

/** The page's download links, one per quality, best first. */
export function rule34Links(html: string): { url: string, height: number }[] {
  const links = [...html.matchAll(/href="(https:\/\/rule34video\.com\/get_file\/[^"]+?\.mp4\/\?[^"]*download=true[^"]*)"/g)].map(m => m[1].replace(/&amp;/g, '&'))
  return [...new Set(links)]
    .map(url => ({ url, height: Number(url.match(/_(\d{3,4})p?\.mp4/)?.[1] ?? 0) }))
    .sort((a, b) => b.height - a.height)
}

async function rule34video(u: URL): Promise<PendingItem[]> {
  const page = await get(u.href)
  if (page.status === 404)
    throw new ResolveError('Rule34Video: video removed')
  const cookie = cookiesOf(page)
  const html = await page.text()
  const sources: PendingSource[] = rule34Links(html).map(({ url, height }) => ({
    label: height ? `${height}p` : 'Video',
    height,
    kind: 'file',
    target: { type: 'http', url, headers: { Cookie: cookie, Referer: u.href }, name: 'x.mp4' },
  }))
  if (!sources.length)
    throw new ResolveError('Rule34Video: no download links on the page')
  return [one(metaTitle(html), sources)]
}

// ─── PMVHaven ─────────────────────────────────────────────────────────────────
/** The original upload's URL in the page's Nuxt payload ("/" written as /). */
/** The video on a PMVHaven page (server/hostPages.mjs reads its Nuxt payload): file, title, and height and size where it says. */
export function pmvhavenVideo(html: string): { url: string, title: string, height?: number, size?: number } | null {
  const found = pmvhavenData(html)
  if (!found)
    return null
  return {
    url: found.url,
    title: found.title ?? metaTitle(html.replace(/\\u002F/g, '/')).replace(/ - PMVHaven$/, ''),
    ...(found.height ? { height: found.height } : {}),
    ...(found.size ? { size: found.size } : {}),
  }
}

async function pmvhaven(u: URL): Promise<PendingItem[]> {
  const found = pmvhavenVideo(await (await get(u.href)).text())
  if (!found)
    throw new ResolveError('PMVHaven: no video on the page')
  return [one(found.title, [{ label: 'Original', height: found.height ?? 0, kind: 'file', target: { type: 'http', url: found.url, headers: { Referer: 'https://pmvhaven.com/' }, name: 'x.mp4' } }], found.size ?? null)]
}

// ─── Soundgasm ────────────────────────────────────────────────────────────────
/** The audio on a Soundgasm page: its .m4a from the player setup, and the title from the player's title box. */
export function soundgasmAudio(html: string, path = ''): { url: string, title: string } | null {
  const url = html.match(/m4a:\s*"(https:\/\/media\.soundgasm\.net\/[^"]+?\.m4a)"/)?.[1]
  if (!url)
    return null
  const title = (html.match(/<div class="jp-title"[^>]*>([^<]+)/)?.[1] ?? '').replace(/&amp;/g, '&').trim()
  return { url, title: title || decodeURIComponent(path.split('/').pop() || 'soundgasm') }
}

async function soundgasm(u: URL): Promise<PendingItem[]> {
  const found = soundgasmAudio(await (await get(u.href)).text(), u.pathname)
  if (!found)
    throw new ResolveError('Soundgasm: no audio on the page')
  return [one(found.title, [{ label: 'Original', height: 0, kind: 'file', target: { type: 'http', url: found.url, headers: {}, name: 'x.m4a' } }])]
}

// ─── MEGA ─────────────────────────────────────────────────────────────────────
// megajs reads the link (and its key) and the folder tree; the app asks
// MEGA for a file's download address when it is played and decrypts as it
// streams (net/NetRoutes.kt), so the server gets the request for that
// address and the file's key.
async function mega(u: URL): Promise<PendingItem[]> {
  const { API, File: MegaFile } = await import('megajs')
  const api = new API(false, { fetch: ((url: string, init: RequestInit) => nativeFetch(url, init)) as any })
  // As server/hosts.mjs: a link can point at one file or subfolder inside a folder.
  const sub = /\/folder\/([\w-]+)$/.exec(u.hash)?.[1]
  const root = sub
    ? MegaFile.fromURL(u.href.slice(0, -`/folder/${sub}`.length), { api, loadedFile: sub } as any)
    : MegaFile.fromURL(u.href, { api })
  const node = await root.loadAttributes()
  const files: any[] = []
  const walk = (f: any) => {
    if (f.directory)
      f.children?.forEach(walk)
    else if (VIDEO.test(f.name ?? ''))
      files.push(f)
  }
  walk(node)
  return files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).slice(0, MAX_ITEMS).map((f) => {
    const { request, folder } = megaDownloadRequest(f)
    return one(f.name, [{ label: 'Original', height: 0, kind: 'file', target: { type: 'mega', request, folder, key: f.key, size: f.size, name: f.name } }], f.size)
  })
}

/**
 * The API request for a MEGA file's download address, as megajs's
 * download() makes it: by node, or by node in a shared folder (asked under
 * the folder's handle), else by the public link's id.
 */
export function megaDownloadRequest(f: { nodeId?: string, downloadId?: string | string[] }): { request: string, folder: string | null } {
  const req: Record<string, unknown> = { a: 'g', g: 1, ssl: 2 }
  let folder: string | null = null
  if (f.nodeId) {
    req.n = f.nodeId
  }
  else if (Array.isArray(f.downloadId)) {
    folder = f.downloadId[0]
    req.n = f.downloadId[1]
  }
  else {
    req.p = f.downloadId
  }
  return { request: JSON.stringify(req), folder }
}

// ─── Dispatch ─────────────────────────────────────────────────────────────────
const HOSTS: { re: RegExp, id: string, label: string, fn: (u: URL) => Promise<PendingItem[]> }[] = [
  { re: /(?:^|\.)pixeldrain\.(?:com|net)$/, id: 'pixeldrain', label: 'Pixeldrain', fn: pixeldrain },
  { re: /(?:^|\.)gofile\.io$/, id: 'gofile', label: 'Gofile', fn: gofile },
  { re: /(?:^|\.)iwara\.tv$/, id: 'iwara', label: 'Iwara', fn: iwara },
  { re: /(?:^|\.)rule34video\.com$/, id: 'rule34video', label: 'Rule34Video', fn: rule34video },
  { re: /(?:^|\.)pmvhaven\.com$/, id: 'pmvhaven', label: 'PMVHaven', fn: pmvhaven },
  { re: /(?:^|\.)mega\.(?:nz|io)$/, id: 'mega', label: 'MEGA', fn: mega },
  { re: /(?:^|\.)soundgasm\.net$/, id: 'soundgasm', label: 'Soundgasm', fn: soundgasm },
]

/** Hosts the app resolves itself; anything else would need yt-dlp. */
export function resolvesOnAndroid(href: string): boolean {
  try {
    return HOSTS.some(h => h.re.test(new URL(href).hostname))
  }
  catch {
    return false
  }
}

export const YTDLP_DESKTOP_ONLY = 'This site needs yt-dlp, which only runs in the desktop app. Play it there, or download it and add it to the library.'

/** /resolve, done in the app. */
export async function resolveHere(href: string): Promise<ResolvedStream> {
  let u: URL
  try {
    u = new URL(href)
  }
  catch {
    throw new ResolveError('Not a link')
  }
  if (!/^https?:$/.test(u.protocol))
    throw new ResolveError('Only http(s) links')
  const host = HOSTS.find(h => h.re.test(u.hostname))
  if (!host)
    throw new ResolveError(YTDLP_DESKTOP_ONLY, 'desktop-only')
  const pending = (await host.fn(u)).slice(0, MAX_ITEMS)
  if (!pending.length)
    throw new ResolveError(`${host.label}: no video there`)
  const items: StreamItem[] = []
  for (const it of pending) {
    const sources: StreamSource[] = []
    for (const s of it.sources) {
      const t = s.target
      const url = t.type === 'mega'
        ? await registerMega(t.request, t.folder, t.key, t.size, t.name)
        : await registerStream(t.url, t.headers, s.kind, t.name)
      sources.push({ label: s.label, height: s.height, size: it.size, kind: s.kind, url })
    }
    items.push({ title: it.title, size: it.size, sources })
  }
  return { host: host.id, label: host.label, items }
}
