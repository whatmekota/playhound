/**
 * Why a video link in a post would not resolve, told apart so a link that could not be reached
 * is not mistaken for one that is gone.
 *
 * A MEGA link whose API was blocked by the network (a DNS answer that goes nowhere, a reset
 * connection) used to show the same red "Failed" as a file MEGA deleted, which read as "every
 * MEGA share is offline". Here the resolver's message, as friendlyResolveError left it, is sorted:
 *
 *   gone         the host says the file is not there: deleted, expired, taken down, a wrong key
 *   unreachable  nothing useful came back: DNS, refused or reset connections, timeouts, TLS,
 *                a proxy that could not get through. The file may be fine; Retry, or another route
 *   limited      the host is there but turned us away for now: busy, rate limited, quota used up
 *   error        anything else, shown as it is
 *
 * Pure: tested in test/linkFailure.test.ts.
 */

export type LinkFailure = 'gone' | 'unreachable' | 'limited' | 'error'

// Network first: "getaddrinfo ENOTFOUND mega.nz" is not a file that was not found.
const UNREACHABLE = /\b(?:ENOTFOUND|EAI_AGAIN|EAI_FAIL|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_\w+)\b|getaddrinfo|socket hang ?up|fetch failed|failed to fetch|network ?error|timed? ?out|did not answer|took too long|could not reach|couldn.t reach|unreachable|proxy refused|tunnel|certificate|\b(?:TLS|SSL)\b|\bDNS\b|connection (?:refused|reset|closed)|answered (?:502|503|504)\b/i
const LIMITED = /\bbusy\b|rate.?limit|limiting visitors|too many requests|\b429\b|transfer limit|quota|try again in/i
const GONE = /\bgone\b|expired|took (?:this|the) file down|taken down|deleted|removed|not found|no longer|does not exist|doesn.t exist|private video|does not allow access|key does not open|has no key|no video there|\b(?:404|410)\b/i

/** Which kind of failure a resolver's message describes. */
export function linkFailure(message: string | null | undefined): LinkFailure {
  const m = String(message ?? '')
  if (!m.trim())
    return 'error'
  if (UNREACHABLE.test(m))
    return 'unreachable'
  if (LIMITED.test(m))
    return 'limited'
  if (GONE.test(m))
    return 'gone'
  return 'error'
}

/** The badge a link row shows for each kind. */
export const FAILURE_BADGES: Record<LinkFailure, { text: string, tone: 'danger' | 'warn' }> = {
  gone: { text: 'Gone', tone: 'danger' },
  unreachable: { text: 'Unreachable', tone: 'warn' },
  limited: { text: 'Busy', tone: 'warn' },
  error: { text: 'Failed', tone: 'danger' },
}

/**
 * The line under a link that failed: for one that could not be reached, that this is about the
 * way there and not the file, so nobody gives up on a link that works.
 */
export function failureText(kind: LinkFailure, host: string, message: string): string {
  if (kind === 'unreachable')
    return `${host} could not be reached from here, so this says nothing about the file itself (${message}). Retry, or set up another route in Settings → Network.`
  if (kind === 'limited')
    return `${message}${/[.!?]$/.test(message) ? '' : '.'} The link itself looks fine.`
  return message
}
