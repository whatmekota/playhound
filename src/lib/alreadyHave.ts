/**
 * Whether a video about to download is there already, by its name and size:
 * in the folder it would be saved to, or anywhere in the library (moved to a
 * folder of its own since). usePostDownload asks before a download fetches
 * anything; one that is there ends at once, its missing scripts written
 * beside it when it is in that folder, with "Download anyway" on its card.
 */

/** A video file that is there already. */
export interface HaveFile {
  name: string
  /** Bytes; null when not known. */
  size: number | null
  /** Where, to show: "Library/sub/Clip.mp4". */
  where: string
  /** In the folder the download would save to (its scripts can go beside it). */
  here: boolean
}

export interface HaveMatch {
  file: HaveFile
  /** 'size': the same name and the same size. 'name': the same name, the host saying no size. */
  by: 'size' | 'name'
}

const VIDEO = /\.(?:mp4|m4v|mkv|webm|mov|avi|wmv|flv|ts|m2ts|mpg|mpeg|3gp)$/i
/** The tags the downloads add for VR players ("_180_LR", "_MKX200_TB"), at the end of a name. */
const VR_TAGS = /(?:_(?:180|360|lr|rl|tb|bt|sbs|ou|mono|3dh|3dv|mkx200|mkx220|vrca220|rf52|fisheye(?:1[89]0|2[02]0)?))+$/i

/**
 * A video's name for matching: no extension, no copy number (" (2)"), no VR
 * tag the downloads add, case and separators ignored.
 */
export function haveKey(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name
  return nameKey(base.replace(/\.[^.]{1,6}$/, '').replace(/\s*\(\d{1,3}\)$/, ''))
}

/** The same without dropping the copy number: "Scene (2)" may be another video. */
function nameKey(stem: string): string {
  return stem
    .replace(VR_TAGS, '')
    .replace(/[\s._-]+/g, ' ')
    .trim()
    .toLowerCase()
}

export function isVideoName(name: string) {
  return VIDEO.test(name)
}

/**
 * Whether a download of `name` (`size` bytes; null when the host says none)
 * is there already. With a size, only a file of the same name and that size
 * counts: one of another size is another video, or half of one, and the
 * download goes on as "Name (2)". With none, only the very same
 * name in the folder it saves to is taken as it. One in that folder goes first.
 */
export function findHave(files: readonly HaveFile[], name: string, size: number | null): HaveMatch | null {
  const key = haveKey(name)
  if (!key)
    return null
  const same = files
    .filter(f => isVideoName(f.name) && (f.size ?? 1) > 0 && haveKey(f.name) === key)
    .sort((a, b) => Number(b.here) - Number(a.here))
  if (size && size > 0) {
    const hit = same.find(f => f.size === size)
    return hit ? { file: hit, by: 'size' } : null
  }
  const plain = nameKey(name.split(/[\\/]/).pop()!.replace(VIDEO, ''))
  const hit = same.find(f => f.here && nameKey(f.name.replace(VIDEO, '')) === plain)
  return hit ? { file: hit, by: 'name' } : null
}

/** A file of the same name and another size, for the card to mention; null when there is none. */
export function sameNameOther(files: readonly HaveFile[], name: string, size: number | null): HaveFile | null {
  if (!size)
    return null
  const key = haveKey(name)
  return files.find(f => isVideoName(f.name) && f.size !== size && (f.size ?? 0) > 0 && haveKey(f.name) === key) ?? null
}

/** The size a host gives in a first-byte answer: "bytes 0-0/1234" in Content-Range, else Content-Length when it sent it all. */
export function sizeFromHead(status: number, headers: { get: (k: string) => string | null }): number | null {
  const range = /\/(\d+)\s*$/.exec(headers.get('content-range') ?? '')?.[1]
  if (status === 206 && range)
    return Number(range) || null
  if (status === 200) {
    const len = Number(headers.get('content-length'))
    return Number.isFinite(len) && len > 0 ? len : null
  }
  return null
}
