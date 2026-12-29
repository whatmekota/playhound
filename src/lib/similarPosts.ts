import type { TopicRecord } from './topicIndex'

/**
 * "More like this" for an open EroScripts post, picked from the posts the app has already seen
 * (the topic index). The forum's own suggestions cannot be used for it: to someone signed in they
 * are their unread and new topics first, the same ones under every post. Pure, no request.
 */

/** Words that say nothing about what a video is. */
const FILLER = new Set(['the', 'and', 'with', 'for', 'from', 'you', 'your', 'her', 'his', 'she', 'script', 'scripts', 'funscript', 'scripted', 'video', 'new', 'free', 'part', 'version', 'full'])

type Like = Pick<TopicRecord, 'id' | 'title' | 'tags' | 'creator'>

/** What a post is about, as comparable marks: its tags, the words of its title and its author. */
function features(t: Like): Set<string> {
  const out = new Set(t.tags.map(x => `tag:${x.toLowerCase()}`))
  for (const w of t.title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    if (!FILLER.has(w) && !/^\d+p?$/.test(w))
      out.add(`word:${w}`)
  }
  if (t.creator)
    out.add(`by:${t.creator.toLowerCase()}`)
  return out
}

/**
 * The posts most like `topic`, best first. A mark few posts have (a performer's name) counts for more
 * than one many have (the "vr" tag), one every post has counts for nothing, and a post with a long list
 * of tags does not win on their number alone. Posts with nothing in common are left out.
 */
export function similarPosts<T extends Like & Partial<Pick<TopicRecord, 'likeCount'>>>(topic: Like, posts: readonly T[], limit = 6): T[] {
  const mine = features(topic)
  const others = posts.filter(p => p.id !== topic.id).map(p => ({ p, f: features(p) }))
  const seen = new Map<string, number>()
  for (const { f } of others) {
    for (const x of f)
      seen.set(x, (seen.get(x) ?? 0) + 1)
  }
  const weight = (x: string) => Math.log((others.length + 1) / ((seen.get(x) ?? 0) + 1)) ** 2
  return others
    .map(({ p, f }) => {
      let shared = 0
      let all = 0
      for (const x of f) {
        const w = weight(x)
        all += w
        if (mine.has(x))
          shared += w
      }
      return { p, score: shared ? shared / Math.sqrt(all) : 0 }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.p.likeCount ?? 0) - (a.p.likeCount ?? 0) || b.p.id - a.p.id)
    .slice(0, limit)
    .map(x => x.p)
}
