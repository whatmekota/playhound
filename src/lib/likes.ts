/**
 * Likes on EroScripts. The forum runs discourse-reactions: a like is the heart
 * reaction on a POST (not a topic), and the same PUT toggles it on and off.
 * Pure helpers only; the request itself is forumWrite() in ./eroscripts.
 */

export interface LikeState {
  postId: number
  liked: boolean
  count: number
  /**
   * Whether the forum would take the like back: Discourse only allows it for a
   * while after it was given (ten minutes by default). Undefined when the
   * forum did not say (signed out, or an older answer).
   */
  canUndo?: boolean
  /** The user's own post, which the forum does not let them like. */
  own?: boolean
}

const HEART = 'heart'
/** Discourse's post action type for a like, as `actions_summary` lists it. */
const LIKE_ACTION = 2

export function toggleLikePath(postId: number): string {
  return `/discourse-reactions/posts/${postId}/custom-reactions/${HEART}/toggle.json`
}

/**
 * The like state of one post JSON: a topic's post_stream.posts[n], or the
 * answer to a toggle. Signed in, the forum says whether the heart is the
 * user's (`current_user_reaction`, or `current_user_used_main_reaction` for a
 * plain like) and whether it can still be taken back (`can_undo` there, or on
 * the like in `actions_summary`); `yours` marks the user's own post.
 */
export function likeStateOf(post: any): LikeState | null {
  if (typeof post?.id !== 'number')
    return null
  const heart = Array.isArray(post.reactions) ? post.reactions.find((r: any) => r?.id === HEART) : null
  const mine = post.current_user_reaction?.id === HEART ? post.current_user_reaction : null
  const like = Array.isArray(post.actions_summary) ? post.actions_summary.find((a: any) => a?.id === LIKE_ACTION) : null
  const s: LikeState = {
    postId: post.id,
    liked: !!mine || post.current_user_used_main_reaction === true,
    count: Number(heart?.count) || 0,
  }
  const undo = typeof mine?.can_undo === 'boolean' ? mine.can_undo : like?.can_undo
  if (s.liked && typeof undo === 'boolean')
    s.canUndo = undo
  if (post.yours === true)
    s.own = true
  return s
}

/** The first post's like state in a topic JSON (GET /t/{id}.json). */
export function firstPostLike(topic: any): LikeState | null {
  return likeStateOf(topic?.post_stream?.posts?.[0])
}

/** The state the user expects right after a click, before the forum answers. Rolling back is keeping the old state. */
export function optimisticLike(s: LikeState): LikeState {
  const { canUndo: _, ...rest } = s
  // A like just given can be taken back; whether an old one can is the forum's to say.
  return { ...rest, liked: !s.liked, count: Math.max(0, s.count + (s.liked ? -1 : 1)), ...(s.liked ? {} : { canUndo: true }) }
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

/** Why this post's like cannot be given or taken back now, as the forum told it; null when it can. */
export function toggleBlocked(s: LikeState): string | null {
  if (s.own)
    return 'This is your own post'
  if (s.liked && s.canUndo === false)
    return 'Liked. EroScripts only lets you take a like back for a few minutes after giving it'
  return null
}
