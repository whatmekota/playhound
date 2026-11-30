/**
 * The only forum writes playhound makes: likes and bookmarks. The proxy refuses
 * every other non-GET request, so it is not a general forum writer, and
 * forumWrite() (src/lib/eroscripts.ts) refuses them before they leave the page.
 *
 * On EroScripts, which runs the discourse-reactions plugin, a like is a PUT
 * that toggles the heart (the answer is the post, with `current_user_reaction`
 * and `reactions`), not /post_actions. A bookmark is a form-encoded POST
 * /bookmarks.json (bookmarkable_id, bookmarkable_type=Topic) answering
 * {success, id}; DELETE /bookmarks/{id}.json answers {success, topic_bookmarked}.
 * Every write needs X-CSRF-Token from /session/csrf.json, X-Requested-With:
 * XMLHttpRequest and, with a pasted cookie, the _forum_session cookie that
 * answer sets.
 */
const ALLOWED = [
  ['PUT', /^\/discourse-reactions\/posts\/\d+\/custom-reactions\/heart\/toggle\.json$/],
  ['POST', /^\/bookmarks\.json$/],
  ['DELETE', /^\/bookmarks\/\d+\.json$/],
]

/** Whether `method path` (a forum path, query allowed) is a write playhound may make. */
export function isAllowedWrite(method, path) {
  const bare = String(path).split('?')[0]
  return ALLOWED.some(([m, re]) => m === method && re.test(bare))
}
