/**
 * Likes on EroScripts. The forum runs discourse-reactions: a like is the heart
 * reaction on a POST (not a topic), and the same PUT toggles it on and off.
 * Pure helpers only; the request itself is forumWrite() in ./eroscripts.
 */

export interface LikeState {
  postId: number
  liked: boolean
  count: number
}

const HEART = 'heart'

export function toggleLikePath(postId: number): string {
  return `/discourse-reactions/posts/${postId}/custom-reactions/${HEART}/toggle.json`
}

/** The like state of one post JSON: a topic's post_stream.posts[n], or the answer to a toggle. */
export function likeStateOf(post: any): LikeState | null {
  if (typeof post?.id !== 'number')
    return null
  const heart = Array.isArray(post.reactions) ? post.reactions.find((r: any) => r?.id === HEART) : null
  return {
    postId: post.id,
    liked: post.current_user_reaction?.id === HEART,
    count: Number(heart?.count) || 0,
  }
}

/** The first post's like state in a topic JSON (GET /t/{id}.json). */
export function firstPostLike(topic: any): LikeState | null {
  return likeStateOf(topic?.post_stream?.posts?.[0])
}

/** The state the user expects right after a click, before the forum answers. Rolling back is keeping the old state. */
export function optimisticLike(s: LikeState): LikeState {
  return { ...s, liked: !s.liked, count: Math.max(0, s.count + (s.liked ? -1 : 1)) }
}

/** The forum's answer to a toggle wins, as long as it is about the same post. */
export function likeFromAnswer(answer: any, before: LikeState): LikeState | null {
  const s = likeStateOf(answer)
  return s && s.postId === before.postId ? s : null
}

/** Why a like cannot be sent, or null when it can. */
export function likeBlocked(signedIn: boolean): string | null {
  return signedIn ? null : 'Sign in to EroScripts to like posts'
}
