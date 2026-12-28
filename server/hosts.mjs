/**
 * Turn a link from a post into something playable.
 *
 * `resolve(url)` answers with
 *   { host, label, items: [{ title, size, sources: [{ label, height, kind, target }] }] }
 * where each item is one video (a folder link gives several), sources run best
 * first, kind is 'file' or 'hls', and target says how media.mjs fetches it.
 *
 * Hosts with their own resolver were each worked out against real links from
 * EroScripts posts; anything else goes to yt-dlp.
 */

import crypto from 'node:crypto'
import { API, File as MegaFile } from 'megajs'
import { pixeldrainItems, pixeldrainListing, pmvhavenVideo } from './hostPages.mjs'
import { cookiesOf, getJson, netFetch, UA } from './net.mjs'
import { describeError } from './routeChain.mjs'
import { extract as ytdlp } from './ytdlp.mjs'

// Audio files too: a scripted track plays like a video, with no picture.
const VIDEO = /\.(?:mp4|m4v|webm|mkv|mov|mp3|m4a|aac|ogg|opus|flac|wav)$/i
// A pack folder can hold well over a thousand videos; all of them are on offer.
const MAX_ITEMS = 2000

class ResolveError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

const one = (title, sources, size = null) => ({ title, size, sources })
const byName = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })

// ─── Pixeldrain ───────────────────────────────────────────────────────────────
const PD_HEADERS = { Referer: 'https://pixeldrain.com/', Origin: 'https://pixeldrain.com' }
/** Subfolders of a filesystem share looked in, at most. */
const PD_DIRS = 24
// With the SHA-256 Pixeldrain gives, for the check at the end of a download (downloads.mjs).
const pdSource = (id, name, sha256) => ({ label: 'Original', height: 0, kind: 'file', target: { type: 'http', url: `https://pixeldrain.com/api/file/${id}`, headers: PD_HEADERS, name, ...(/^[a-f\d]{64}$/i.test(sha256 ?? '') ? { hash: { algo: 'sha256', value: sha256, from: 'Pixeldrain' } } : {}) } })

async function pixeldrain(u) {
  const [, kind, id] = u.pathname.match(/^\/([uld]|api\/file)\/([\w-]+)/) ?? []
  if (kind === 'u' || kind === 'api/file') {
    const info = await netFetch(`https://pixeldrain.com/api/file/${id}/info`).then(r => r.json())
    if (!info?.name)
      throw new ResolveError('Pixeldrain: file not found')
    // A zip or a picture: resolve() says there is no video there.
    return VIDEO.test(info.name) ? [one(info.name, [pdSource(id, info.name, info.hash_sha256)], info.size)] : []
  }
  if (kind === 'l') {
    const list = await netFetch(`https://pixeldrain.com/api/list/${id}`).then(r => r.json())
    return (list.files ?? []).filter(f => VIDEO.test(f.name)).map(f => one(f.name, [pdSource(f.id, f.name, f.hash_sha256)], f.size))
  }
  if (kind === 'd') {
    // Filesystem shares: the folder (or the file) under /api/filesystem, and its subfolders two deep (a share often
    // keeps a video once per quality: "1080p/", "2160p/"), at most PD_DIRS of them.
    const stat = p => netFetch(`https://pixeldrain.com/api/filesystem${p.split('/').map(encodeURIComponent).join('/')}?stat`).then(r => r.json())
    const files = []
    let level = [decodeURIComponent(u.pathname.slice(2))]
    for (let depth = 0, asked = 0; depth < 3 && level.length; depth++) {
      const next = []
      for (const listing of await Promise.all(level.map(stat))) {
        const { files: here, dirs } = pixeldrainListing(listing)
        files.push(...here)
        if (depth < 2)
          next.push(...dirs.slice(0, Math.max(0, PD_DIRS - asked - next.length)))
      }
      asked += next.length
      level = next
    }
    return pixeldrainItems(files, f => ({ type: 'http', url: `https://pixeldrain.com/api/filesystem${f.path.split('/').map(encodeURIComponent).join('/')}`, headers: PD_HEADERS, name: f.name }))
  }
  throw new ResolveError('Pixeldrain: unknown link shape')
}

// ─── Gofile ───────────────────────────────────────────────────────────────────
// The website token is what gofile.io/js/wt.obf.js computes: a SHA-256 over the
// User-Agent, language, account token and a four-hour window, with a salt.
function gofileWt(token) {
  return crypto.createHash('sha256')
    .update(`${UA}::en-US::${token}::${Math.floor(Date.now() / 1000 / 14400)}::12af056dacea0b`)
    .digest('hex')
}

const GOFILE_BUSY = 'Gofile is limiting visitors right now. Try again in a few minutes.'

/** Gofile's answer as data. A rate limit, or a page in its place (an HTML 429 from its front), says so plainly. */
async function gofileJson(url, init) {
  const res = await netFetch(url, init)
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
let gofileAccount = null
let gofileAccountAt = 0
function gofileToken() {
  if (gofileAccount && Date.now() - gofileAccountAt > GOFILE_ACCOUNT_MS)
    gofileAccount = null
  if (!gofileAccount) {
    gofileAccountAt = Date.now()
    const made = gofileJson('https://api.gofile.io/accounts', { method: 'POST' })
      .then((acc) => {
        if (!acc?.data?.token)
          throw new ResolveError(acc?.status === 'error-rateLimit' ? GOFILE_BUSY : 'Gofile would not hand out a guest token')
        return acc.data.token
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

async function gofile(u, retried = false) {
  const id = u.pathname.match(/^\/d\/([\w-]+)/)?.[1]
  if (!id)
    throw new ResolveError('Gofile: unknown link shape')
  const account = gofileToken()
  const token = await account
  const headers = { 'Authorization': `Bearer ${token}`, 'X-Website-Token': gofileWt(token), 'X-BL': 'en-US' }
  const items = []
  async function walk(folderId, depth) {
    const res = await gofileJson(`https://api.gofile.io/contents/${folderId}`, { headers })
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
    for (const c of res.data.type === 'file' ? [res.data] : Object.values(res.data.children ?? {})) {
      if (c.type === 'file' && VIDEO.test(c.name) && c.link) {
        const hash = /^[a-f\d]{32}$/i.test(c.md5 ?? '') ? { hash: { algo: 'md5', value: c.md5, from: 'Gofile' } } : {}
        items.push(one(c.name, [{ label: 'Original', height: 0, kind: 'file', target: { type: 'http', url: c.link, headers: { Cookie: `accountToken=${token}` }, name: c.name, ...hash } }], c.size))
      }
      else if (c.type === 'folder' && depth < 2) {
        await walk(c.id, depth + 1)
      }
    }
  }
  await walk(id, 0)
  return items.sort(byName)
}

// ─── Iwara ────────────────────────────────────────────────────────────────────
// The file list wants X-Version: SHA-1 of "<file id>_<expires>_<salt>", the
// same scheme yt-dlp uses. The API sits behind Cloudflare; getJson copes.
async function iwara(u) {
  const id = u.pathname.match(/^\/videos?\/([\w-]+)/)?.[1]
  if (!id)
    throw new ResolveError('Iwara: not a video link')
  const { data: info } = await getJson(`https://api.iwara.tv/video/${id}`)
  if (!info?.fileUrl)
    throw new ResolveError(info?.message === 'errors.privateVideo' ? 'Iwara: private video' : info?.message === 'errors.notFound' ? 'Iwara: video removed' : `Iwara: ${info?.message ?? 'no file'}`)
  const f = new URL(info.fileUrl)
  const xv = crypto.createHash('sha1').update(`${f.pathname.split('/').pop()}_${f.searchParams.get('expires')}_5nFp9kmbNnHdAFhaqMvt`).digest('hex')
  const { data: list } = await getJson(info.fileUrl, { 'X-Version': xv, 'Referer': 'https://www.iwara.tv/' })
  if (!Array.isArray(list))
    throw new ResolveError('Iwara refused the file list')
  const sources = list
    .filter(s => s.name !== 'preview' && s.src?.view)
    .map(s => ({ s, height: s.name === 'Source' ? 99999 : Number.parseInt(s.name) || 0 }))
    .sort((a, b) => b.height - a.height)
    .map(({ s, height }) => ({
      label: s.name === 'Source' ? 'Source' : `${s.name}p`,
      height,
      kind: 'file',
      target: { type: 'http', url: `https:${s.src.view}`, headers: { Referer: 'https://www.iwara.tv/' }, name: 'x.mp4' },
    }))
  return [one(info.title ?? id, sources)]
}

// ─── Rule34Video ──────────────────────────────────────────────────────────────
// The page lists a download link per quality; they only work with the session
// cookie the page itself set.
// Numbered characters, decimal (&#39;) or hex (&#x27;); one past Unicode stays as written.
function decodeEntities(s) {
  return s
    .replace(/&#(\d+|x[\da-f]+);/gi, (m, n) => {
      const code = /^x/i.test(n) ? Number.parseInt(n.slice(1), 16) : Number(n)
      return code > 0x10FFFF ? m : String.fromCodePoint(code)
    })
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}
const metaTitle = html => decodeEntities(html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/)?.[1] ?? html.match(/<title>([^<]+)/)?.[1] ?? '').trim()

async function rule34video(u) {
  const page = await netFetch(u.href)
  const cookie = cookiesOf(page)
  const html = await page.text()
  if (page.status === 404)
    throw new ResolveError('Rule34Video: video removed')
  const links = [...html.matchAll(/href="(https:\/\/rule34video\.com\/get_file\/[^"]+?\.mp4\/\?[^"]*download=true[^"]*)"/g)].map(m => m[1].replace(/&amp;/g, '&'))
  const sources = [...new Set(links)].map((url) => {
    const height = Number(url.match(/_(\d{3,4})p?\.mp4/)?.[1] ?? 0)
    return { label: height ? `${height}p` : 'Video', height, kind: 'file', target: { type: 'http', url, headers: { Cookie: cookie, Referer: u.href }, name: 'x.mp4' } }
  }).sort((a, b) => b.height - a.height)
  if (!sources.length)
    throw new ResolveError('Rule34Video: no download links on the page')
  return [one(metaTitle(html), sources)]
}

// ─── PMVHaven ─────────────────────────────────────────────────────────────────
// The original upload sits on their S3 bucket; its URL is in the page's Nuxt
// payload with "/" escaped as /.
async function pmvhaven(u) {
  const res = await netFetch(u.href)
  const html = await res.text()
  if (res.status === 404)
    throw new ResolveError('PMVHaven: video removed')
  const found = pmvhavenVideo(html)
  if (!found)
    throw new ResolveError(`PMVHaven: no video on the page${res.ok ? '' : ` (it answered ${res.status})`}`)
  const title = found.title ?? metaTitle(html.replace(/\\u002F/g, '/')).replace(/ - PMVHaven$/, '')
  return [one(title, [{ label: 'Original', height: found.height, kind: 'file', target: { type: 'http', url: found.url, headers: { Referer: 'https://pmvhaven.com/' }, name: 'x.mp4' } }], found.size)]
}

// ─── Soundgasm ────────────────────────────────────────────────────────────────
// Audio. The page names its .m4a in a plain `m4a: "…"` line of its player
// setup, and the title in the player's title box; the file needs no referer.
async function soundgasm(u) {
  const html = await netFetch(u.href).then(r => r.text())
  const url = html.match(/m4a:\s*"(https:\/\/media\.soundgasm\.net\/[^"]+?\.m4a)"/)?.[1]
  if (!url)
    throw new ResolveError('Soundgasm: no audio on the page')
  const title = (html.match(/<div class="jp-title"[^>]*>([^<]+)/)?.[1] ?? '').replace(/&amp;/g, '&').trim() || decodeURIComponent(u.pathname.split('/').pop() ?? 'soundgasm')
  return [one(title, [{ label: 'Original', height: 0, kind: 'file', target: { type: 'http', url, headers: {}, name: 'x.m4a' } }])]
}

// ─── MEGA ─────────────────────────────────────────────────────────────────────
// The key is in the link; megajs decrypts as it streams. Folders are walked
// for their videos. Anonymous MEGA has a transfer quota per IP.
const megaApi = new API(false, { fetch: (url, init) => netFetch(url, init) })

/**
 * A MEGA link as megajs reads it. megajs takes only mega.nz and mega.co.nz
 * as the host, and refused www.mega.nz and mega.io links ("Invalid URL:
 * wrong hostname"), so those looked offline although the file was there.
 * An embedded player's link is the file's: /embed/ID#key is /file/ID#key,
 * and the old /embed#!ID!key is /#!ID!key.
 */
export function megaLink(href) {
  const u = new URL(href)
  u.protocol = 'https:'
  u.hostname = 'mega.nz'
  u.port = ''
  if (u.pathname.startsWith('/embed/'))
    u.pathname = `/file/${u.pathname.slice('/embed/'.length)}`
  else if (u.pathname === '/embed' || u.pathname === '/embed/')
    u.pathname = '/'
  return u
}

async function mega(link) {
  const u = megaLink(link.href)
  // A link can point at one file or subfolder inside a folder. megajs reads
  // "/file/<id>" after the key itself, but not "/folder/<id>".
  const sub = /\/folder\/([\w-]+)$/.exec(u.hash)?.[1]
  const root = sub
    ? MegaFile.fromURL(u.href.slice(0, -`/folder/${sub}`.length), { api: megaApi, loadedFile: sub })
    : MegaFile.fromURL(u.href, { api: megaApi })
  const node = await root.loadAttributes()
  const files = []
  const walk = (f) => {
    if (f.directory)
      f.children?.forEach(walk)
    else if (VIDEO.test(f.name ?? ''))
      files.push(f)
  }
  walk(node)
  return files.map(f => one(f.name, [{ label: 'Original', height: 0, kind: 'file', target: { type: 'mega', file: f } }], f.size)).sort(byName)
}

// ─── Dispatch ─────────────────────────────────────────────────────────────────
const HOSTS = [
  { re: /(?:^|\.)pixeldrain\.(?:com|net)$/, id: 'pixeldrain', label: 'Pixeldrain', fn: pixeldrain },
  { re: /(?:^|\.)gofile\.io$/, id: 'gofile', label: 'Gofile', fn: gofile },
  { re: /(?:^|\.)iwara\.tv$/, id: 'iwara', label: 'Iwara', fn: iwara },
  { re: /(?:^|\.)rule34video\.com$/, id: 'rule34video', label: 'Rule34Video', fn: rule34video },
  { re: /(?:^|\.)pmvhaven\.com$/, id: 'pmvhaven', label: 'PMVHaven', fn: pmvhaven },
  { re: /(?:^|\.)mega\.(?:nz|io|co\.nz)$/, id: 'mega', label: 'MEGA', fn: mega },
  { re: /(?:^|\.)soundgasm\.net$/, id: 'soundgasm', label: 'Soundgasm', fn: soundgasm },
]

export async function resolve(href) {
  let u
  try {
    u = new URL(href)
  }
  catch {
    throw new ResolveError('Not a link')
  }
  if (!/^https?:$/.test(u.protocol))
    throw new ResolveError('Only http(s) links')
  const host = HOSTS.find(h => h.re.test(u.hostname))
  if (host) {
    let found
    try {
      found = await host.fn(u)
    }
    catch (err) {
      throw unreachable(err, host.label)
    }
    const items = found.slice(0, MAX_ITEMS)
    if (!items.length)
      throw new ResolveError(`${host.label}: no video there`)
    return { host: host.id, label: host.label, items }
  }
  // Everything else: yt-dlp knows far more sites than we ever will.
  const { title, sources } = await ytdlpRouted(u.href)
  return { host: 'ytdlp', label: u.hostname.replace(/^www\./, ''), items: [one(title ?? u.hostname, sources)] }
}

/**
 * A host that could not be reached, said so: fetch's bare "fetch failed"
 * meant nothing on screen, and a MEGA link behind a resolver that hides MEGA
 * looked like a dead file. Every other error is the host's answer, kept.
 */
function unreachable(err, label) {
  if (err?.code === 'ROUTES_FAILED' || err instanceof ResolveError)
    return err
  if (err instanceof TypeError || /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(`${err?.message} ${err?.cause?.code ?? ''}`))
    return new ResolveError(`Could not reach ${label}: ${describeError(err?.cause ?? err)}. If it is blocked where you are, set up a proxy or DNS over HTTPS in Settings → Network.`)
  return err
}

/** yt-dlp's complaints that mean the way failed, not the page: worth another way. */
const YTDLP_NETWORK = /timed out|connection (?:refused|reset|aborted)|getaddrinfo|name or service|nodename nor servname|unable to download (?:webpage|api)|tunnel connection failed|proxy|ssl|certificate|network is unreachable|HTTP Error (?:403|5\d\d)/i

/** yt-dlp, through the ways yt-dlp's sites go (routes.mjs) while routes are on; as before otherwise. */
async function ytdlpRouted(href) {
  // Loaded here, not at the top: the resolvers themselves need none of it.
  const { chainFor, chainOn, routesFailed } = await import('./routes.mjs')
  if (!chainOn())
    return ytdlp(href)
  const { answer, attempts } = await chainFor('ytdlp').run(
    level => ytdlp(href, { proxy: level ? (level.proxy ?? '') : undefined }),
    // yt-dlp takes a while on a good day: each way gets longer than a request would.
    { levelMs: 90_000, singleMs: 120_000, retryable: err => err?.code !== 'needs-ytdlp' && YTDLP_NETWORK.test(err?.message ?? '') },
  )
  if (!answer)
    throw routesFailed('ytdlp', attempts)
  return answer
}

export { ResolveError }
