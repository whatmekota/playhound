/**
 * Which links in a post are videos, and from where.
 *
 * The proxy (server/hosts.mjs) does the actual resolving; this only decides
 * what to offer, so a post's Patreon, Discord and shop links are left alone.
 * Hosts with a resolver of their own come first; the rest are video sites
 * yt-dlp knows, matched loosely enough to catch their usual link shapes.
 */

export type StreamHostId
  = | 'pixeldrain' | 'gofile' | 'iwara' | 'rule34video' | 'pmvhaven' | 'mega' | 'soundgasm'
    | 'twitter' | 'pornhub' | 'hanime1' | 'rule34xyz' | 'rule34xxx' | 'bunkr' | 'spankbang' | 'xvideos'

export interface StreamHost {
  id: StreamHostId
  label: string
  icon: string
  /** Needs yt-dlp rather than a resolver of playhound's own. */
  ytdlp: boolean
}

interface Rule extends StreamHost {
  host: RegExp
  /** The path must look like a single video (or a folder of them), not a profile. */
  path: RegExp
}

const RULES: Rule[] = [
  { id: 'pixeldrain', label: 'Pixeldrain', icon: 'i-carbon-cloud', ytdlp: false, host: /(?:^|\.)pixeldrain\.(?:com|net)$/, path: /^\/(?:[uld]|api\/file)\/\w/ },
  { id: 'gofile', label: 'Gofile', icon: 'i-carbon-box', ytdlp: false, host: /(?:^|\.)gofile\.io$/, path: /^\/d\/\w/ },
  { id: 'iwara', label: 'Iwara', icon: 'i-carbon-video', ytdlp: false, host: /(?:^|\.)iwara\.tv$/, path: /^\/videos?\/\w/ },
  { id: 'rule34video', label: 'Rule34Video', icon: 'i-carbon-video', ytdlp: false, host: /(?:^|\.)rule34video\.com$/, path: /^\/videos?\/\d/ },
  { id: 'pmvhaven', label: 'PMVHaven', icon: 'i-carbon-music', ytdlp: false, host: /(?:^|\.)pmvhaven\.com$/, path: /^\/video\/\S/ },
  { id: 'mega', label: 'MEGA', icon: 'i-carbon-cloud', ytdlp: false, host: /(?:^|\.)mega\.(?:nz|io|co\.nz)$/, path: /^\/(?:file|folder|embed|#!|#F!)|^\/$/ },
  // Audio: a scripted track plays like a video with no picture, and downloads as .m4a.
  { id: 'soundgasm', label: 'Soundgasm', icon: 'i-carbon-music', ytdlp: false, host: /(?:^|\.)soundgasm\.net$/, path: /^\/u\/[^/]+\/[^/]+/ },
  { id: 'twitter', label: 'X', icon: 'i-carbon-logo-x', ytdlp: true, host: /(?:^|\.)(?:x|twitter)\.com$/, path: /\/status\/\d/ },
  { id: 'pornhub', label: 'Pornhub', icon: 'i-carbon-video', ytdlp: true, host: /(?:^|\.)pornhub\.(?:com|org)$/, path: /^\/view_video\.php/ },
  { id: 'hanime1', label: 'Hanime1', icon: 'i-carbon-video', ytdlp: true, host: /(?:^|\.)hanime1\.me$/, path: /^\/watch/ },
  { id: 'rule34xyz', label: 'rule34.xyz', icon: 'i-carbon-video', ytdlp: true, host: /(?:^|\.)rule34\.xyz$/, path: /^\/post\/\d/ },
  { id: 'rule34xxx', label: 'rule34.xxx', icon: 'i-carbon-video', ytdlp: true, host: /(?:^|\.)rule34\.xxx$/, path: /[?&]id=\d/ },
  { id: 'bunkr', label: 'Bunkr', icon: 'i-carbon-box', ytdlp: true, host: /(?:^|\.)bunkr+\.[a-z]+$/, path: /^\/[fv]\/\w/ },
  { id: 'spankbang', label: 'SpankBang', icon: 'i-carbon-video', ytdlp: true, host: /(?:^|\.)spankbang\.com$/, path: /^\/\w+\/video\// },
  { id: 'xvideos', label: 'XVideos', icon: 'i-carbon-video', ytdlp: true, host: /(?:^|\.)xvideos\.com$/, path: /^\/video/ },
]

/** The host a link plays from, or null when it is not a video link. */
export function detectStreamHost(href: string): StreamHost | null {
  let u: URL
  try {
    u = new URL(href)
  }
  catch {
    return null
  }
  if (!/^https?:$/.test(u.protocol))
    return null
  // MEGA puts the whole address after the #, so test the path and the hash.
  const where = u.pathname + u.search + (u.hostname.includes('mega') ? u.hash : '')
  const rule = RULES.find(r => r.host.test(u.hostname) && r.path.test(where))
  if (!rule)
    return null
  const { host: _h, path: _p, ...host } = rule
  return host
}

/** The first of these links that plays from a host playhound can stream, or null. */
export function firstStreamHost(hrefs: Iterable<string>): StreamHost | null {
  for (const href of hrefs) {
    const host = detectStreamHost(href)
    if (host)
      return host
  }
  return null
}

/** What the proxy's /resolve answers. */
export interface StreamSource {
  label: string
  height: number
  size: number | null
  kind: 'file' | 'hls'
  url: string
  /** For 'hls', where the proxy can package it into a file to download; absent without ffmpeg. */
  save?: string
}

export interface StreamItem {
  title: string
  size: number | null
  sources: StreamSource[]
}

export interface ResolvedStream {
  host: string
  label: string
  items: StreamItem[]
}

/**
 * A video's size as its host says it, for the quality picked: that
 * quality's own (yt-dlp's, when a site gives one), else the file's when it
 * comes in one quality only (Pixeldrain, Gofile and MEGA say it for the
 * file, as they do for each video of a folder). null when the host doesn't
 * say: Iwara, Rule34Video, PMVHaven and Soundgasm don't, and a size worked
 * out from the bitrate would be a guess.
 */
export function knownSize(item: StreamItem | null | undefined, source: StreamSource | null | undefined): number | null {
  const size = source?.size ?? (item && item.sources.length <= 1 ? item.size : null)
  return size && size > 0 ? size : null
}

// MEGA answers with its API's error codes ("ENOENT (-9): Object (typically,
// node or user) not found. Wrong password?"), which mean nothing to anyone
// looking at a post. The ones a shared link can actually run into, in words.
const MEGA_ERRORS: [codes: number[], text: string][] = [
  [[-9], 'This file is gone from MEGA: it was deleted, or the link is incomplete. Look for a newer link in the replies.'],
  [[-8], 'This MEGA link has expired. Look for a newer link in the replies.'],
  [[-16], 'MEGA took this file down.'],
  [[-17, -24, -29, -401], 'MEGA\'s free transfer limit for your connection is used up. Try again in a few hours, or use another link.'],
  [[-3, -4, -6, -18, -19], 'MEGA is busy right now. Try again in a minute.'],
  [[-11], 'MEGA does not allow access to this file.'],
  [[-14], 'The link\'s key does not open this file: the part after # is wrong or cut off.'],
]

/** Page titles that only describe the host or a check page, never the video. */
const HOST_TITLES = [
  // Gofile and MEGA pages load the file with script, so a crawler sees only these.
  /^gofile\b/i,
  /\bon MEGA$/i,
  /^MEGA(?:\s+[-–—|:]|$)/,
  /^(?:just a moment|attention required|access denied|403 forbidden|404\b|page not found|not found$|sign in\b|log in\b|loading\b)/i,
]

/**
 * A link's title from the forum's link crawler, tidied ("Name.mp4 ~
 * pixeldrain" to "Name"), or null when it only describes the host:
 * "Gofile — Cloud Storage Made Simple", "89.99 MB file on MEGA", a
 * Cloudflare check. The file's own name, from resolving the link, is better
 * then (it names the video, and a download is saved under it).
 */
export function crawledLinkTitle(raw: string | null | undefined, host?: Pick<StreamHost, 'label'> | null): string | null {
  const title = (raw ?? '').replace(/\s*~\s*\w+$/, '').replace(/\.[a-z0-9]{2,4}$/i, '').trim()
  if (!title || HOST_TITLES.some(re => re.test(title)) || title.toLowerCase() === host?.label.toLowerCase())
    return null
  return title
}

/** A resolver's error, in words a person can act on. Anything not recognised is kept as it is. */
export function friendlyResolveError(message: string): string {
  if (message.trim() === 'Invalid URL: no hash')
    return 'This MEGA link has no key (the part after #). Look for it in the post.'
  const mega = /^E[A-Z]+ \((-\d+)\)/.exec(message.trim())
  if (mega) {
    const code = Number(mega[1])
    return MEGA_ERRORS.find(([codes]) => codes.includes(code))?.[1] ?? `MEGA refused the link (error ${code}).`
  }
  // yt-dlp's long YouTube complaint, when YouTube doubts the connection (a VPN or proxy, mostly).
  if (/confirm you.re not a bot/i.test(message))
    return 'YouTube wants this connection to sign in first (it asks that of many VPNs and proxies), and playhound doesn\'t sign in to YouTube.'
  return message
}
