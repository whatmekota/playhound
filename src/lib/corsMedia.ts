import { isNativeMediaUrl } from '~/lib/android/nativeFile'

/** The stream proxy's media addresses (es-proxy.mjs, server/media.mjs): it answers CORS. */
const PROXY_MEDIA = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):7071\/media\//i

/**
 * Whether a video should load with `crossorigin="anonymous"`: it comes from
 * another origin that answers CORS (the Android app's file server and net
 * proxy, the desktop's stream proxy), and without it the picture is tainted,
 * so WebGL (the VR view, the headset) and canvas copies (scrub previews, the
 * pop-out) can't read it and show black. Never for other hosts: one that
 * sends no CORS headers would then not load at all.
 */
export function corsMedia(url: string | null | undefined): boolean {
  return isNativeMediaUrl(url) || (!!url && PROXY_MEDIA.test(url))
}
