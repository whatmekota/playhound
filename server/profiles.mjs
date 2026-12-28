/**
 * Proxy profiles from what singboxLinks.mjs read: a plain http(s) proxy
 * becomes a profile playhound's own agents use as it is (server/net.mjs);
 * a link only Xray-core can run (XHTTP…), a profile Xray runs (xray.mjs);
 * anything else, a profile sing-box runs (singbox.mjs).
 *
 * Pure, so the Android app's page reads pasted profiles the same way.
 */

/** Keys of an http outbound that a plain proxy address can carry. */
const PLAIN = new Set(['type', 'tag', 'server', 'server_port', 'username', 'password', 'tls'])

/** The address of a plain http(s) proxy outbound, or null when it needs sing-box. */
export function plainProxyAddress(outbound) {
  if (outbound?.type !== 'http' || !outbound.server || !outbound.server_port)
    return null
  // A path, headers, client certificates, a detour: sing-box's job.
  if (Object.keys(outbound).some(k => !PLAIN.has(k)))
    return null
  const tls = outbound.tls?.enabled === true
  if (tls && Object.keys(outbound.tls).some(k => !['enabled', 'server_name'].includes(k)))
    return null
  const login = outbound.username ? `${encodeURIComponent(outbound.username)}:${encodeURIComponent(outbound.password ?? '')}@` : ''
  const host = String(outbound.server).includes(':') ? `[${outbound.server}]` : outbound.server
  return `${tls ? 'https' : 'http'}://${login}${host}:${outbound.server_port}`
}

/**
 * Profiles (without ids: the app gives them theirs) from parseProfileInput's
 * or fetchSubscription's answer.
 * @param {{ profiles: { name: string, protocol: string, outbound: any }[] }} read
 */
export function toProfiles(read) {
  return (read.profiles ?? []).map((p) => {
    if (p.engine === 'xray')
      return { name: p.name, kind: 'xray', protocol: p.protocol, outbound: p.outbound }
    const url = plainProxyAddress(p.outbound)
    return url
      ? { name: p.name, kind: 'http', protocol: url.startsWith('https:') ? 'https' : 'http', url }
      : { name: p.name, kind: 'singbox', protocol: p.protocol, outbound: p.outbound }
  })
}
