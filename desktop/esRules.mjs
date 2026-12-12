// Which forum pages the app opens in a window of its own forum session
// (desktop/main.mjs, ph:es:open). Pure, so the tests can check the rules
// without Electron.

const ES_ORIGIN = 'https://discuss.eroscripts.com'

/**
 * A thread, or a post in it: `/t/slug/123`, `/t/slug/123/45`, `/t/slug/123/last`
 * or the same without the slug. Nothing else: no query, no other page of the
 * forum, no other site. The page asks for a thread to reply in by hand.
 */
export function isThreadPagePath(path) {
  return typeof path === 'string'
    && path.length <= 300
    && /^\/t\/(?:[\w%-]+\/)?\d+(?:\/(?:\d+|last))?$/.test(path)
}

/** Whether a window showing the forum may go to `url` itself; anything else opens in the system browser. */
export function isForumPage(url) {
  try {
    return new URL(url).origin === ES_ORIGIN
  }
  catch {
    return false
  }
}
