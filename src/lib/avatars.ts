/**
 * Author profile pictures. The forum's topic lists name their users with an `avatar_template`
 * (a path with a `{size}` in it); the app keeps the last one it saw per username so the author
 * filter can show faces. Nothing is requested for this: the picture loads like a cover does.
 * Pure.
 */
export type AvatarMap = Record<string, string>

const ORIGIN = 'https://discuss.eroscripts.com'
/** Most usernames kept; the oldest go first. Each entry is one short path. */
export const MAX_AVATARS = 1000

/** A path on the forum or an https address with a {size} to fill in; anything else is not a picture to load. */
function validTemplate(v: unknown): v is string {
  return typeof v === 'string' && v.includes('{size}') && v.length < 300 && (/^\/(?!\/)/.test(v) || v.startsWith('https://'))
}

/** The picture's address at `size` px, or null when there is none to show. */
export function avatarUrl(template: unknown, size: number): string | null {
  if (!validTemplate(template))
    return null
  const path = template.replace('{size}', String(size))
  return path.startsWith('/') ? `${ORIGIN}${path}` : path
}

/** A stored map as it can be trusted: only usernames with a usable template. */
export function parseAvatars(v: unknown): AvatarMap {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    return {}
  return Object.fromEntries(Object.entries(v).filter(([name, t]) => name && validTemplate(t)))
}

/** `map` with the users of a forum answer laid on top; the same object when nothing changed. */
export function withAvatars(map: AvatarMap, users: unknown): AvatarMap {
  if (!Array.isArray(users))
    return map
  let next: AvatarMap | null = null
  for (const u of users) {
    const name = typeof u?.username === 'string' ? u.username.toLowerCase() : ''
    if (!name || !validTemplate(u.avatar_template) || (next ?? map)[name] === u.avatar_template)
      continue
    next ??= { ...map }
    // Re-inserted last, so the entries that were seen longest ago are the ones cut.
    delete next[name]
    next[name] = u.avatar_template
  }
  if (!next)
    return map
  const names = Object.keys(next)
  for (const old of names.slice(0, Math.max(0, names.length - MAX_AVATARS)))
    delete next[old]
  return next
}

/** The letter shown where there is no picture. */
export function avatarInitial(name: string): string {
  return (name.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()
}
