/**
 * Reading what a host's page or API gives back, for the resolvers: the
 * desktop proxy's (hosts.mjs) and the Android app's (src/lib/android/hosts.ts)
 * alike. No Node modules, no fetching: what to fetch stays with each resolver.
 */

/** A playable file's name. */
const VIDEO = /\.(?:mp4|m4v|webm|mkv|mov|mp3|m4a|aac|ogg|opus|flac|wav)$/i

/**
 * The video on a PMVHaven page: its file, title, height and size, or null.
 *
 * The page carries its data as a Nuxt payload (devalue: one JSON array whose
 * objects hold indices into it); the video's own object is the one with a
 * videoUrl. Newer uploads keep the file under /videos/, older ones under
 * their uploader's folder ("<id>/<name>.mp4"), so the address can't be told
 * by its path. Without the payload, the first /videos/…mp4 on the page.
 * @param {string} html
 * @returns {{ url: string, title: string | null, height: number, size: number | null } | null} The video, or null when the page has none.
 */
export function pmvhavenVideo(html) {
  const data = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1]
  if (data) {
    try {
      const a = JSON.parse(data)
      const at = i => (typeof i === 'number' ? a[i] : i)
      const o = Array.isArray(a) ? a.find(x => x && typeof x === 'object' && !Array.isArray(x) && 'videoUrl' in x) : null
      const url = o ? at(o.videoUrl) : null
      if (typeof url === 'string' && /^https:\/\//.test(url)) {
        const title = at(o.title)
        return {
          url,
          title: typeof title === 'string' && title.trim() ? title.trim() : null,
          height: Number(at(o.height)) || 0,
          size: Number(at(o.fileSize)) || null,
        }
      }
    }
    catch {}
  }
  const url = html.replace(/\\u002F/g, '/').match(/https:\/\/[^"\s]+?\/videos\/[^"\s]+?\.mp4(?=")/)?.[0]
  return url ? { url, title: null, height: 0, size: null } : null
}

/** A folder name that is a quality: "1080p", "2160P", "4k". */
const QUALITY_DIR = /^(?:(\d{3,4})p|([248])k)$/i

/**
 * Where a Pixeldrain share's subfolders go next, from one folder's ?stat:
 * its files, and its subfolders to look in (each by its path).
 * @param {any} stat
 * @returns {{ files: any[], dirs: string[] }} Its files, and its subfolders' paths.
 */
export function pixeldrainListing(stat) {
  const node = stat?.path?.[stat.base_index ?? (stat.path?.length ?? 1) - 1]
  if (node?.type !== 'dir')
    return { files: [node].filter(f => f?.type === 'file'), dirs: [] }
  const children = Array.isArray(stat.children) ? stat.children : []
  return { files: children.filter(f => f.type === 'file'), dirs: children.filter(f => f.type === 'dir').map(f => f.path) }
}

/**
 * A Pixeldrain share's videos as items. A video kept once per quality folder
 * ("1080p/Clip.mp4", "2160p/Clip.mp4") is one item with a source per quality,
 * the best first; anything else is an item of its own.
 * @param {any[]} files Filesystem nodes: { path, name, file_size }.
 * @param {(f: any) => any} target What a source fetches for a file.
 */
export function pixeldrainItems(files, target) {
  const videos = files.filter(f => f?.type !== 'dir' && VIDEO.test(String(f?.name ?? '')))
  const groups = new Map()
  const items = []
  for (const f of videos) {
    const parts = String(f.path ?? f.name).split('/').filter(Boolean)
    const q = parts.length > 1 ? QUALITY_DIR.exec(parts[parts.length - 2]) : null
    const height = q ? (q[1] ? Number(q[1]) : { 2: 1440, 4: 2160, 8: 4320 }[q[2]]) : 0
    const source = { label: q ? `${height}p` : 'Original', height, kind: 'file', size: f.file_size ?? null, target: target(f) }
    if (!q) {
      items.push({ title: f.name, size: f.file_size ?? null, sources: [source] })
      continue
    }
    // The same name in the folder above the quality folders: one video.
    const key = `${parts.slice(0, -2).join('/')}\n${f.name}`
    let item = groups.get(key)
    if (!item) {
      item = { title: f.name, size: null, sources: [] }
      groups.set(key, item)
      items.push(item)
    }
    item.sources.push(source)
  }
  for (const item of groups.values()) {
    item.sources.sort((a, b) => b.height - a.height)
    item.size = item.sources[0]?.size ?? null
  }
  return items
}

const RULE34 = 'https://rule34video.com'
const rule34Height = url => Number(url.match(/_(\d{3,4})p?\.mp4/)?.[1] ?? 0)

/**
 * The files on a Rule34Video page, best first: its download links, one per
 * quality, or, where it has none (the embed page), what its player plays.
 * @param {string} html
 * @returns {{ url: string, height: number }[]} The files, none when the page has none.
 */
export function rule34Links(html) {
  const files = re => [...new Set([...html.matchAll(re)].map(m => m[1].replace(/&amp;/g, '&')))]
    .map(url => ({ url, height: rule34Height(url) }))
    .sort((a, b) => b.height - a.height)
  const links = files(/href="(https:\/\/(?:www\.)?rule34video\.com\/get_file\/[^"]+?\.mp4\/\?[^"]*download=true[^"]*)"/g)
  return links.length ? links : files(/\bvideo_(?:alt_)?url\d*:\s*'(?:function\/0\/)?(https:\/\/(?:www\.)?rule34video\.com\/get_file\/[^']+?\.mp4\/[^']*)'/g)
}

/**
 * A Rule34Video link's files. The site only knows a video's page by its full
 * address: without the title part, or with www. in front, it answers with an
 * error. The embed page needs just the number and names the full address, so
 * a page that gave nothing is looked up there, and the embed page's own file
 * is the last resort.
 * @param {URL} u
 * @param {(url: string) => Promise<{ status: number, html: string, cookie: string }>} open Fetches a page.
 * @returns {Promise<{ files: { url: string, height: number }[], html: string, cookie: string, referer: string } | { files: null, removed: boolean, status: number }>} The files with the page they are on, or why there are none.
 */
export async function rule34Files(u, open) {
  const first = `${RULE34}${u.pathname}${u.search}`
  const found = (page, referer) => ({ files: rule34Links(page.html), html: page.html, cookie: page.cookie, referer })
  const page = await open(first)
  const direct = found(page, first)
  if (direct.files.length)
    return direct
  const id = u.pathname.match(/^\/(?:videos?|embed)\/(\d+)/)?.[1]
  const embedUrl = `${RULE34}/embed/${id}`
  // A second page that can't be fetched says nothing the first did not.
  const again = url => open(url).catch(() => null)
  const embed = id && embedUrl !== first ? await again(embedUrl) : null
  if (embed) {
    const full = embed.html.match(/<link[^>]*href="(https:\/\/rule34video\.com\/videos?\/\d+\/[^"]+)"[^>]*rel="canonical"/)?.[1]
    if (full && full !== first) {
      const other = await again(full)
      const better = other && found(other, full)
      if (better?.files.length)
        return better
    }
    const last = found(embed, embedUrl)
    if (last.files.length)
      return last
  }
  return { files: null, removed: page.status === 404 && (!id || embed?.status === 404), status: page.status }
}

/**
 * Why a Rule34Video link gave no files, for the one who opened it: a refusal
 * (a block on this network, a visitor check) is not a missing video.
 * @param {{ removed: boolean, status: number }} r
 * @returns {string} The message.
 */
export function rule34Failure({ removed, status }) {
  if (removed)
    return 'Rule34Video: video removed'
  if (status === 429)
    return 'Rule34Video is limiting visitors right now. Try again in a few minutes.'
  if (status >= 500)
    return `Could not reach the video: Rule34Video answered ${status}`
  if (status >= 400 && status !== 404)
    return `Could not reach the video: Rule34Video turned this connection away (${status})`
  return 'Rule34Video: no download links on the page. It may want an age check or a sign-in where you are'
}
