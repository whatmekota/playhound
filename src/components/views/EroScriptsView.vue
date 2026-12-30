<script lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, toRaw, watch } from 'vue'
</script>

<script setup lang="ts">
import type { Ref } from 'vue'
import type { AllSort } from '~/lib/allTopics'
import type { BookmarkTopic, SearchOrder, TopPeriod } from '~/lib/eroscripts'
import type { LinkFailure } from '~/lib/linkFailure'
import type { ViewMode } from '~/lib/savedViews'
import type { StreamHost, StreamItem, StreamSource } from '~/lib/streamHosts'
import type { WishlistSort } from '~/lib/wishlistView'
import type { VideoEntry } from '~/stores/libraryStore'
import { refDebounced, useEventListener, useIntersectionObserver, useLocalStorage } from '@vueuse/core'
import { showInLibrary } from '~/components/library/useLibraryTags'
import EroScriptsTag from '~/components/views/EroScriptsTag.vue'
import EroScriptsWaiting from '~/components/views/EroScriptsWaiting.vue'
import { countMoment } from '~/composables/achievementEvents'
import { useAllTopics } from '~/composables/useAllTopics'
import { rememberAvatars } from '~/composables/useAvatars'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { downloadedMarks, isDownloaded } from '~/composables/useDownloaded'
import { downloadedTotal, useDownloadedTopics } from '~/composables/useDownloadedTopics'
import { eroScriptsCreatorRequest, eroScriptsTopicRequest } from '~/composables/useEroScriptsLink'
import { appSignedIn, esApp, forumCookieHeader, forumLikes, forumRoute, forumSend, forumSessionReady, forumSignedIn, forumViaProxy, onForumSignIn, sessionCookie } from '~/composables/useForumSession'
import { useFunscript } from '~/composables/useFunscript'
import { hiddenTopics, hideTopic, isHidden, loadHidden, unhideTopic, visibleTopics } from '~/composables/useHiddenTopics'
import { useIndexCrawl } from '~/composables/useIndexCrawl'
import { useKeptScroll } from '~/composables/useKeptScroll'
import { inLibrary, libraryTopics } from '~/composables/useLibraryTopics'
import { copyText } from '~/composables/useNoPicture'
import { dismissDownload, downloadAnyway, downloadPost, downloadQuotas, downloads, quotaTip, resumeDownload, retryDownload, saveSubtitlesBeside, setPostScriptFetcher } from '~/composables/usePostDownload'
import { isSaved, refreshSaved, savedPosts } from '~/composables/useSavedPosts'
import { useScriptCategories } from '~/composables/useScriptCategories'
import { installYtdlp, playSource, resolveStream, StreamError, ytdlp } from '~/composables/useStreams'
import { toast } from '~/composables/useToast'
import { indexCount, indexRecord, indexRecords, loadFilterIndex, markLiked, markOpened, useTopicFilters, wishlistOn } from '~/composables/useTopicFilters'
import { useWishlist } from '~/composables/useWishlist'
import { useAndroidBack } from '~/lib/android/back'
import { desktop } from '~/lib/browserApi'
import { bookmarkTopics, FORUM_READ_BUDGET, FORUM_READ_GAP_MS, foundTags, isNewSince, listHasMore, mergeById, originalPoster, rankTags, searchHasMore, searchPath, searchQuery, searchStarters, similarTopics, tagSearchPath, topicListPath } from '~/lib/eroscripts'
import { ForumTimeoutError, isAbort, routeLabel, routeWorthShowing, triedEveryRoute, unreachableText } from '~/lib/forumRequests'
import { firstPostLike } from '~/lib/likes'
import { FAILURE_BADGES, failureText, linkFailure } from '~/lib/linkFailure'
import { MEDIA_EXT } from '~/lib/mediaFiles'
import { oncePerTick } from '~/lib/oncePerTick'
import { pause } from '~/lib/pause'
import { KEYS } from '~/lib/persist'
import { isAndroidApp } from '~/lib/platform'
import { subtitlesForVideo } from '~/lib/postDownload'
import { classifyPostScripts, pickVideo, scriptsForVideo } from '~/lib/postScripts'
import { saveFile } from '~/lib/saveFile'
import { inChosenCategories, needsStrict } from '~/lib/scriptCategories'
import { similarPosts } from '~/lib/similarPosts'
import { linkHrefs } from '~/lib/streamCheck'
import { crawledLinkTitle, detectStreamHost, knownSize } from '~/lib/streamHosts'
import { SUBTITLE_EXT } from '~/lib/subtitles'
import { loadUserMeta } from '~/lib/thumbs'
import { FIELD_LABELS } from '~/lib/topicFilters'
import { indexPost, indexTopics, noteVideoCount, postVideoCount, topicFromRecord, topicRecord } from '~/lib/topicIndex'
import { sortWishlist, starTargetId, updatedReason } from '~/lib/wishlistView'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useUiStore } from '~/stores/uiStore'

defineOptions({ name: 'EroScriptsView' })

// ─── Types ────────────────────────────────────────────────────────────────────
interface ESTag { id: number, name: string, slug: string }

interface ESTopic {
  id: number
  title: string
  slug: string
  views: number | null
  like_count: number | null
  created_at: string
  category_id: number
  tags: (string | ESTag)[]
  image_url: string | null
  /** Who posted it, when the forum said. */
  creator?: string | null
  /** Posts like this one, once it is open. */
  similar?: ESTopic[]
  /** `similar` is only what the forum suggests (nothing the app has seen is like this post). */
  similarIsForums?: boolean
  /** The first post, which a like goes to; known once the post is opened. */
  likePost?: number
  funscriptUrls?: FunscriptEntry[]
  /** Subtitle files in the post (.srt, .vtt, .ass), saved beside a downloaded video. */
  subtitleUrls?: { url: string, filename: string }[]
  videoLinks?: VideoLink[]
  loading?: boolean
  /** When the post started loading (ms), while it loads: the open post says how long it has waited. */
  loadingSince?: number
  /** Which way the proxy reached the forum for the post, when it said (X-ES-Route). */
  route?: string | null
  /** Why the post could not be loaded, when it could not: the open post says so and offers to try again. */
  failed?: string
  /** Opened from a link (a video's source URL): only its id and slug are known until the post loads. */
  stub?: boolean
}

interface FunscriptEntry {
  url: string
  filename: string
  /** null = unknown, '' = detecting */
  axis: string | null
  axisDetected: boolean
}

interface ESPost {
  id: number
  post_number?: number
  username?: string
  cooked: string
  attachments?: { url: string, original_filename: string }[]
  link_counts?: { url: string, title?: string }[]
}

interface PdFile { id: string, name: string, size: number, mime_type: string }

interface VideoLink {
  host: StreamHost
  originalUrl: string
  title?: string
  state: 'idle' | 'resolving' | 'ready' | 'error' | 'needs-ytdlp'
  error?: string
  /** With state 'error': gone, unreachable (the way there, not the file), busy, or anything else (linkFailure.ts). */
  failure?: LinkFailure
  /** Which way the proxy reached the host, when it said (X-PH-Route). */
  route?: string | null
  /** Resolved videos (a folder gives several), each with its qualities. */
  items: StreamItem[]
  item: number
  source: number
  /** Posted in a reply rather than the post itself (often a new upload once the first one died). */
  from?: { user: string, post: number }
  /** The post's script names: a folder opens on the video named most like them. */
  match?: string[]
  /** The video shown first was picked by name. */
  picked?: boolean
  /** The post's scripts go with whichever video is chosen here, though none of its names is like theirs (asked for). */
  forceScripts?: boolean
}

// Browse state lives at module scope so leaving the view and coming back finds
// the same results, scroll aside, instead of refetching from page one.
/** The phone layout: the search gets a row of its own. */
const compact = useCompactLayout()
const topics = ref<ESTopic[]>([])
const page = ref(0)
const hasMore = ref(true)
/** 'all' is every topic of the local index (searched and filtered here); 'saved' and 'downloaded' are lists kept here. */
const sort = ref<'latest' | 'top' | 'hot' | 'all' | 'saved' | 'downloaded'>('latest')
/** Top over which stretch of time. The forum's own default is all time. */
const topPeriod = ref<TopPeriod>('all')
/** How All topics is ordered. */
const allSort = ref<AllSort>('activity')
const availableTags = ref<ESTag[]>([])
/** The tags to filter by: a post must have all of them. */
const selectedTags = ref<ESTag[]>([])
const query = ref('')
const searchOrder = ref<SearchOrder>('relevance')
const openTopic = ref<ESTopic | null>(null)
/** Listing one person's script posts instead: whose. */
const creator = ref<string | null>(null)
const creatorOrder = ref<SearchOrder>('newest')

const SEARCH_ORDERS: { value: SearchOrder, label: string }[] = [
  { value: 'relevance', label: 'Best match' },
  { value: 'newest', label: 'Newest' },
  { value: 'likes', label: 'Most liked' },
  { value: 'views', label: 'Most viewed' },
]
const CREATOR_ORDERS = SEARCH_ORDERS.filter(o => o.value !== 'relevance')

/** The lists' scroll boxes: the outer one on a phone, the inner one elsewhere. */
const outerScroll = ref<HTMLElement | null>(null)
const listScroll = ref<HTMLElement | null>(null)
/** The open post's own scroll box; a new one for each post. */
const postScroll = ref<HTMLElement | null>(null)
// Behind another view the shell takes this one out of the page, and the browser
// forgets where every box in it was scrolled to: each is put back on return.
const keptOuter = useKeptScroll(outerScroll)
const keptList = useKeptScroll(listScroll)
const keptPost = useKeptScroll(postScroll)
/**
 * The same place is not the same topic on return: past the first page the cards are skipped by
 * content-visibility, and out of the page the browser forgets the heights it measured for them
 * (seen in the built app: the list came back five cards off). So the topic at the top of the box
 * is kept too, with how far it sat from the top, and is put back there once the box is restored.
 */
function useKeptTopic(box: Ref<HTMLElement | null>) {
  let anchor: { id: string, offset: number } | null = null
  let queued = false
  let restoring = false
  function read() {
    queued = false
    const el = box.value
    if (!el || restoring || !el.isConnected || typeof document.elementFromPoint !== 'function')
      return
    if (!el.scrollTop) {
      anchor = null
      return
    }
    const r = el.getBoundingClientRect()
    // A few points down the left edge: one may fall in the gap between two rows.
    for (const dy of [12, 48, 96]) {
      const card = document.elementFromPoint(r.left + 40, Math.max(r.top, 0) + dy)?.closest<HTMLElement>('[data-topic-id]')
      if (card && el.contains(card)) {
        anchor = { id: card.dataset.topicId!, offset: card.getBoundingClientRect().top - r.top }
        return
      }
    }
  }
  useEventListener(box, 'scroll', () => {
    if (!queued) {
      queued = true
      requestAnimationFrame(read)
    }
  }, { passive: true })
  /** Puts the kept topic back where it sat; false when it already is there (or cannot be found). */
  function restore(): boolean {
    const el = box.value
    const card = anchor && el?.querySelector<HTMLElement>(`[data-topic-id="${anchor.id}"]`)
    if (!el || !anchor || !card)
      return false
    const off = card.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset
    if (Math.abs(off) < 1)
      return false
    el.scrollTop += off
    return true
  }
  /** Frames the topic has to stay put before the return counts as settled, and the most it is watched for. */
  const SETTLED = 4
  const WATCHED = 40
  // After useKeptScroll's own return (set up first, so run first). The cards near the screen are
  // measured again over the next frames, a few more each time, and each round moves the list
  // (seen in the built app, most on a phone's long list): it is put back until it stays, or the
  // user takes over.
  onActivated(() => {
    const el = box.value
    if (!anchor || !el)
      return
    restoring = true
    let still = 0
    let frames = 0
    const stop = () => {
      still = SETTLED
    }
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    events.forEach(e => el.addEventListener(e, stop, { passive: true, once: true }))
    const step = () => {
      if (still < SETTLED && frames++ < WATCHED && onScreen.value) {
        still = restore() ? 0 : still + 1
        requestAnimationFrame(step)
        return
      }
      events.forEach(e => el.removeEventListener(e, stop))
      restoring = false
    }
    step()
  })
  return { reset: () => (anchor = null) }
}
const keptOuterTopic = useKeptTopic(outerScroll)
const keptListTopic = useKeptTopic(listScroll)
/** Where the list in use is scrolled to, also while the view is out of the page (the element then says 0). */
const listTop = () => (compact.value ? keptOuter : keptList).top()
/** A list started over starts at its top, not where the last one was scrolled to (which would fetch its second page at once). */
function toListTop() {
  // Out of the page nothing scrolls, so say it too: the next return must not put the old place back.
  keptOuter.reset()
  keptList.reset()
  keptOuterTopic.reset()
  keptListTopic.reset()
  for (const el of [outerScroll.value, listScroll.value])
    el?.scrollTo({ top: 0 })
}
// The phone layout scrolls another box than the wide one: a place kept for one says nothing in the other.
watch(compact, () => {
  keptOuter.reset()
  keptList.reset()
  keptOuterTopic.reset()
  keptListTopic.reset()
})

// On a phone a post covers the list: the phone's Back button closes it, while
// this view is on screen (kept alive behind another view, Back is not its).
const onScreen = ref(true)
onActivated(() => (onScreen.value = true))
onDeactivated(() => (onScreen.value = false))
useAndroidBack(() => compact.value && !!openTopic.value && onScreen.value, () => closeTopic())

const BASE = 'https://discuss.eroscripts.com'
const PROXY = 'http://localhost:7071'
const categories = useScriptCategories()

const { loadScriptFiles } = useFunscript()
const player = usePlayerStore()
const ui = useUiStore()
const library = useLibraryStore()
const playback = usePlaybackStore()

// ─── In the library ───────────────────────────────────────────────────────────
// A topic is marked when a library video's saved link points at it (useLibraryTopics.ts).
// The links are read from storage here, as the Library view does: without it they are
// only known once that view was opened. Videos already looked up are skipped.
watch(() => library.loadedAt, () => void loadUserMeta(library.videos), { immediate: true })
/** Play a library video from the post it came from. */
function playFromLibrary(v: VideoEntry) {
  ui.openView('player')
  void playback.play(v)
}

function lsGet(key: string) {
  try {
    return localStorage.getItem(key)
  }
  catch {
    return null
  }
}
function lsSet(key: string, value: string | null) {
  try {
    if (value === null)
      localStorage.removeItem(key)
    else
      localStorage.setItem(key, value)
  }
  catch {}
}

// ─── Session cookie ───────────────────────────────────────────────────────────
// The session itself (the app's own, or a pasted cookie) and the way to the
// forum are shared with the rest of the app, which likes and opens threads as
// the user too: composables/useForumSession.ts.
const COOKIE_KEY = 'ph:eroscripts.cookie'
const cookieOpen = ref(false)
const cookieDraft = ref('')

function openCookie() {
  cookieDraft.value = sessionCookie.value.replace(/^_t=/, '')
  cookieOpen.value = true
}
function saveCookie() {
  const v = cookieDraft.value.trim()
  if (!v)
    return
  sessionCookie.value = v.startsWith('_t=') ? v : `_t=${v}`
  lsSet(COOKIE_KEY, sessionCookie.value)
  cookieOpen.value = false
  toast.success('Session saved', { icon: 'i-carbon-key', detail: 'It lasts about a month' })
  void reload()
}
function forgetCookie() {
  sessionCookie.value = ''
  lsSet(COOKIE_KEY, null)
  cookieOpen.value = false
}

const signedIn = forumSignedIn
const cookieHeader = forumCookieHeader
const esReady = forumSessionReady()
let offSignIn: (() => void) | null = null
onMounted(() => {
  offSignIn = onForumSignIn(() => {
    cookieOpen.value = false
    toast.success('Signed in to EroScripts', { icon: 'i-carbon-checkmark', key: 'es-session' })
    void reload()
  })
})
onBeforeUnmount(() => offSignIn?.())

function signInHere() {
  void esApp?.login()
}
async function signOutHere() {
  await esApp?.logout()
  appSignedIn.value = false
  cookieOpen.value = false
  toast('Signed out of EroScripts', { icon: 'i-carbon-logout', key: 'es-session' })
}

// ─── Proxy ────────────────────────────────────────────────────────────────────
/** The Android app's own fetch (lib/android/net.ts), for the few requests that are not the forum's. */
const androidNet = isAndroidApp ? import('~/lib/android/net') : null
/** A TypeError from fetch means nothing answered on the proxy port. */
const proxyDown = ref(false)
const error = ref<string | null>(null)
/** The last error was the forum treating us as logged out. */
const needsSession = ref(false)
/** The last error was about getting to the forum at all (no answer in time, no route through): its banner offers Settings → Network. */
const routesHint = ref(false)

/** Waits before trying again when the proxy could not get through: right after start that is often a blip. */
const UNREACHABLE_RETRIES_MS = [800, 2500]

/** A request for the local proxy; a forum read waits out the app's rate-limit pause (forumReadGate.ts). */
const viaProxy = forumViaProxy

interface ApiOptions {
  /**
   * For the extras (tag suggestions, bookmarks): their failing says nothing about the list on
   * screen, so it leaves the proxy and session warnings as they are.
   */
  quiet?: boolean
  /** Stops it (a newer search, Cancel, a post left): it then rejects with an AbortError, which fail() says nothing about. */
  signal?: AbortSignal
  /** Nobody waits on it on screen: it takes a place in the background lane (lib/forumRequests.ts). */
  background?: boolean
  /** Told which way the proxy got through (X-ES-Route), when it says. */
  onRoute?: (route: string) => void
}

/**
 * A forum path, as JSON. Never waits for good: each try gives up after FORUM_READ_TIMEOUT_MS
 * with a ForumTimeoutError (the answer's body included), and `signal` stops it at once.
 */
async function apiFetch(path: string, { quiet = false, signal, background = false, onRoute }: ApiOptions = {}) {
  await esReady
  const get = () => viaProxy(`${PROXY}${path}`, {
    Accept: 'application/json',
    ...cookieHeader.value,
  }, { signal, background })
  let res = await get()
  for (const ms of UNREACHABLE_RETRIES_MS) {
    if (res.status !== 502 && res.status !== 504)
      break
    // A proxy that already tried every route it has would only try them all again.
    if (triedEveryRoute(await res.clone().json().catch(() => null)))
      break
    await pause(ms, signal)
    if (signal?.aborted)
      throw new DOMException('Cancelled', 'AbortError')
    res = await get()
  }
  const route = res.headers.get('x-es-route')
  if (route)
    onRoute?.(route)
  if (!quiet) {
    proxyDown.value = false
    needsSession.value = false
    routesHint.value = false
  }
  if (!res.ok) {
    // Free Scripts is hidden from logged-out visitors, and Discourse says so
    // with a 404 rather than a 403: an expired cookie looks like a dead link.
    const loggedOut = res.status === 403 || (res.status === 404 && /\/c\/|\/latest\.json|\/top\.json|\/tags\//.test(path))
    if (!quiet)
      needsSession.value = loggedOut
    // The local proxy says why it could not get through ({ error }, and with
    // more than one route, what each one did: { attempts }); a gateway error
    // page from the forum itself has no such body.
    const unreachable = res.status === 502 || res.status === 504
    const why = unreachable ? await res.json().then(unreachableText, () => null) : null
    if (unreachable && !quiet)
      routesHint.value = true
    throw new Error(loggedOut
      ? signedIn.value
        ? 'EroScripts treats you as logged out: the session has expired. Sign in again'
        : 'Free Scripts is only shown to logged-in members: sign in to EroScripts'
      : res.status === 429
        ? `EroScripts is rate limiting you; try again in ${res.headers.get('retry-after') ?? 60}s`
        : unreachable
          ? `Could not reach EroScripts (${why ?? `the forum answered ${res.status}`}). If it is blocked on your network, set up a route that gets through in Settings → Network`
          : `EroScripts answered HTTP ${res.status}`)
  }
  try {
    return await res.json()
  }
  catch (e) {
    // The deadline cut the answer off halfway (where the browser does not pass on its reason).
    if (isAbort(e) && !signal?.aborted)
      throw new ForumTimeoutError()
    throw e
  }
}

function fail(e: any, fallback: string) {
  // Stopped on purpose (a newer search, Cancel): nothing went wrong.
  if (isAbort(e) && !(e instanceof ForumTimeoutError))
    return
  // In the Android app there is no proxy to be down: a TypeError is the network.
  if (e instanceof TypeError && !isAndroidApp) {
    proxyDown.value = true
    return
  }
  if (e instanceof ForumTimeoutError)
    routesHint.value = true
  if (e instanceof TypeError)
    error.value = `Could not reach EroScripts: ${e.message}`
  else
    error.value = e?.message ?? fallback
}

/** Settings → Network, where the routes to the forum are set up. */
function openNetworkSettings() {
  ui.settingsSection = 'network'
  ui.settingsOpen = true
}

/** The route the forum answered through last, in words, when it is worth saying (not the plain way). */
const routeNote = computed(() => (routeWorthShowing(forumRoute.value) ? routeLabel(forumRoute.value) : null))
/** The line under the view's title: where the scripts come from, and how they got here. */
const sourceLine = computed(() => `Free scripts from discuss.eroscripts.com, fetched ${isAndroidApp ? 'by the app' : 'through the local proxy'}${routeNote.value ? `, via ${routeNote.value}` : ''}.`)

/** One first post's JSON for the streamable check (streamCheck.ts); the raw response, so a 429 can be seen. */
async function fetchPost(postId: number, signal?: AbortSignal) {
  await esReady
  return viaProxy(`${PROXY}/posts/${postId}.json`, { Accept: 'application/json', ...cookieHeader.value }, { signal, background: true })
}

// ─── Likes ────────────────────────────────────────────────────────────────────
// The same like states as a video's like button elsewhere in the app.
const likes = forumLikes
const likeOf = (t: ESTopic) => (t.likePost ? likes.states.get(t.likePost) : undefined)
const likeCount = (t: ESTopic) => likeOf(t)?.count ?? t.like_count ?? 0
/** One click, one request; the post's id comes with its detail, loaded first when it is not. */
async function onLike(t: ESTopic) {
  // Signed out: say so before reading the post for nothing.
  const why = likes.blocked()
  if (why) {
    toast.warn(why, { key: 'es-like', icon: 'i-carbon-favorite' })
    return
  }
  if (!t.likePost)
    await loadDetail(t)
  const msg = t.likePost ? await likes.toggleLike(t.likePost) : 'Could not find this post to like'
  if (msg)
    toast.warn(msg, { key: 'es-like', icon: 'i-carbon-favorite' })
  else
    markLiked(t.id, !!likeOf(t)?.liked).catch(() => {})
}

/**
 * More like this: what the forum calls related, then the posts the app has seen that are most like it
 * (of the categories listed, hidden ones left out). The forum's suggestions are the last resort: signed
 * in they are the unread topics, the same under every post.
 */
function setSimilar(topic: ESTopic, data: any) {
  const own = topicRecord(topic)
  const shown = new Set(inChosenCategories(visibleTopics(indexRecords().map(topicFromRecord)), categories.choice.value).map(t => t.id))
  const pool = indexRecords().filter(r => shown.has(r.id))
  const alike = mergeById(
    similarTopics({ related_topics: data?.related_topics }, topic.id).map(t => ({ ...t, creator: originalPoster(t) })),
    own ? similarPosts(own, pool).map(topicFromRecord) : [],
  ).slice(0, 6)
  topic.similarIsForums = !alike.length
  topic.similar = (alike.length ? alike : similarTopics(data, topic.id).map(t => ({ ...t, creator: originalPoster(t) }))).map(t => withCover(t as ESTopic))
}

/** Proxy-aware fetch for script and file URLs: only the proxy gets the cookie. `background` for what nobody clicked for. */
async function proxyFetch(url: string, { background = false } = {}) {
  await esReady
  return viaProxy(url, url.startsWith(PROXY) ? cookieHeader.value : {}, { background })
}

/** Why the forum cannot be reached at all, for whoever is looking: in the app its own helper is down, a web page has none. */
const proxyDownHelp = desktop
  ? { title: 'playhound could not reach EroScripts', text: 'The part of the app that fetches the forum is not answering. Close playhound, open it again and try once more.' }
  : { title: 'EroScripts needs the playhound app', text: 'A web page is not allowed to read the forum itself. Install the playhound app (Windows, macOS, Linux or Android) and browse EroScripts there.' }
const isDev = import.meta.env.DEV

const copied = ref(false)
async function copyCommand() {
  try {
    await navigator.clipboard.writeText('pnpm dev:proxy')
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  }
  catch {}
}

// ─── New since the last visit ─────────────────────────────────────────────────
// When the view was opened before this time: posts since then are new. Read
// once, as the view is set up; the shell keeps it alive, so going elsewhere
// and coming back keeps the badges until the app is started again.
const lastVisit = Number(lsGet(KEYS.eroscriptsLastVisit.key)) || null
lsSet(KEYS.eroscriptsLastVisit.key, String(Date.now()))
const isNew = (t: ESTopic) => isNewSince(t.created_at, lastVisit)

// ─── View mode ────────────────────────────────────────────────────────────────
const viewMode = ref<'grid' | 'list'>(lsGet('ph:ui.eroscripts.view') === 'list' ? 'list' : 'grid')
watch(viewMode, v => lsSet('ph:ui.eroscripts.view', v))
/** Posts per row in the grid: 0 for as many as fit the width (a card at least 220 px wide). A phone always fits them. */
const perRow = useLocalStorage<number>(KEYS.esPerRow.key, 0)
const PER_ROW_OPTIONS = [{ value: 0, label: 'Auto' }, ...[2, 3, 4, 5, 6, 7, 8, 10].map(n => ({ value: n, label: `${n} per row` }))]
const gridStyle = computed(() => (!compact.value && perRow.value > 0 ? { gridTemplateColumns: `repeat(${perRow.value}, minmax(0, 1fr))` } : undefined))

// ─── Topic index and hiding ───────────────────────────────────────────────────
/** Remember the topics a list showed (no request); a store that fails must not fail the list. */
function indexList(list: ESTopic[]) {
  indexTopics(list).then(() => Promise.all([loadHidden(), loadFilterIndex(list.map(t => t.id))])).catch(() => {})
}
void loadHidden()
void loadFilterIndex()
const showFilters = ref(false)
/** What a saved view keeps besides the filters, and how it is put back. */
const listMode = computed<ViewMode>(() => ({ sort: sort.value, period: topPeriod.value, tags: selectedTags.value, query: query.value, categories: categories.choice.value }))
function applyMode(m: ViewMode) {
  sort.value = m.sort
  topPeriod.value = m.period
  selectedTags.value = m.tags
  query.value = m.query
  categories.set(m.categories)
  // The watchers of the refs above ask for a reload too; together they make one request.
  requestReload()
}
const showHidden = ref(false)
function toggleHidden() {
  showHidden.value = !showHidden.value
  if (showHidden.value)
    void loadHidden()
}
async function hide(t: ESTopic) {
  try {
    await hideTopic(t)
  }
  catch {
    toast('Could not hide the post', { kind: 'error', detail: 'The topic index could not be written.' })
    return
  }
  toast('Post hidden', { icon: 'i-carbon-view-off', detail: t.title, key: 'es-hide', duration: 8000, action: { label: 'Undo', run: () => void unhideTopic(t).catch(() => toast('Could not show the post again', { kind: 'error', detail: 'The topic index could not be written.' })) } })
}

// ─── Browse ───────────────────────────────────────────────────────────────────
const loading = ref(false)
/** When the list request on its way started (ms), 0 when none is: a slow one says how long it has waited. */
const listSince = ref(0)
/** Counts list requests, so the answer to one superseded (another tab, other tags) is dropped. */
let listSeq = 0
/** Stops the list request on its way: a newer one replaces it, or Cancel. */
let listAbort: AbortController | null = null
/** The list path the topics on screen were loaded from: a category change under a search or a creator list leaves them behind it. */
let loadedBase = ''

/** The topics of one list answer, in the chosen categories, with who posted each; the authors' pictures are kept on the way. */
function listFromAnswer(data: any): ESTopic[] {
  const users = data?.users ?? []
  rememberAvatars(users)
  return inChosenCategories<ESTopic>((data?.topic_list?.topics ?? []).map((t: any) => ({ ...t, creator: originalPoster(t, users) })), categories.choice.value, needsStrict(categories.choice.value))
}

async function loadTopics(reset = false) {
  // Saved, Downloaded and All topics are listed from storage; nothing to fetch.
  if (sort.value === 'saved' || sort.value === 'downloaded' || sort.value === 'all' || (!reset && (loading.value || !hasMore.value)))
    return
  const seq = ++listSeq
  // The one before is not wanted any more: let its connection go.
  listAbort?.abort()
  const ctl = new AbortController()
  listAbort = ctl
  if (reset) {
    page.value = 0
    hasMore.value = true
  }
  loading.value = true
  listSince.value = Date.now()
  error.value = null
  loadedBase = categories.base.value
  try {
    const tags = selectedTags.value.map(t => t.name)
    const data = await apiFetch(topicListPath(categories.base.value, { sort: sort.value, tags, period: topPeriod.value, page: page.value }), { signal: ctl.signal })
    if (seq !== listSeq)
      return
    const list = listFromAnswer(data)
    if (reset && !tags.length && data?.topic_list?.top_tags?.length)
      availableTags.value = data.topic_list.top_tags
    topics.value = reset ? list : mergeById(topics.value, list)
    indexList(list)
    hasMore.value = listHasMore(data)
    page.value++
  }
  catch (e) {
    if (seq === listSeq)
      fail(e, 'Could not load scripts')
  }
  finally {
    if (seq === listSeq) {
      loading.value = false
      listSince.value = 0
      listAbort = null
    }
  }
}

/** Stop the list request on its way (its Cancel): the list stays as it was. */
function cancelList() {
  listSeq++
  listAbort?.abort()
  listAbort = null
  loading.value = false
  listSince.value = 0
}

function reload() {
  return creator.value ? byCreator.load(true) : searching.value ? doSearch() : sort.value === 'saved' ? loadBookmarks() : sort.value === 'downloaded' || sort.value === 'all' ? loadFilterIndex() : loadTopics(true)
}

/** Add a tag to the filter, or take it off. */
function toggleTag(tag: ESTag) {
  const picked = selectedTags.value.some(t => t.name === tag.name)
  selectedTags.value = picked ? selectedTags.value.filter(t => t.name !== tag.name) : [...selectedTags.value, tag]
  if (!picked)
    tagFilter.value = ''
}
function clearTags() {
  if (selectedTags.value.length)
    selectedTags.value = []
}
/** One list request for a burst of changes: picking a saved view sets the sort, period, tags and more together. */
const requestReload = oncePerTick(() => {
  toListTop()
  void loadTopics(true)
  if (searching.value)
    void doSearch()
})
watch(selectedTags, requestReload)
watch(sort, requestReload)
// A different category choice is a different list path: one reload, then pages as before.
watch(categories.base, () => {
  // A search or a creator's posts are not that list; it is brought up to date when they are left.
  if (!searching.value && !creator.value)
    requestReload()
})
watch(topPeriod, () => {
  if (sort.value === 'top')
    requestReload()
})
/** Back on the list after a search or a creator's posts: reload it when the categories changed meanwhile. */
function refreshIfStale() {
  if (!searching.value && !creator.value && loadedBase !== categories.base.value)
    requestReload()
}

onMounted(() => {
  if (!topics.value.length)
    void loadTopics(true)
})

// The tag box finds any tag on the forum, not only the top ones a list
// comes with: those that match show at once, the forum's answer joins them.
const tagFilter = ref('')
const tagHits = ref<ESTag[]>([])
const tagSearching = ref(false)
let tagTimer: ReturnType<typeof setTimeout> | undefined
let tagSeq = 0

watch(tagFilter, (q) => {
  clearTimeout(tagTimer)
  const term = q.trim()
  tagSeq++
  tagHits.value = []
  tagSearching.value = !!term
  if (term)
    tagTimer = setTimeout(() => void findTags(term), 300)
})

async function findTags(term: string) {
  const seq = ++tagSeq
  try {
    const data = await apiFetch(tagSearchPath(term), { quiet: true, background: true })
    if (seq === tagSeq)
      tagHits.value = foundTags(data)
  }
  catch {
    // The top tags that match are still there.
  }
  finally {
    if (seq === tagSeq)
      tagSearching.value = false
  }
}

/** The tag strip shows this many tags, then "+N more": a strip that scrolls off the edge hides what it holds. */
const favorites = useLocalStorage<ESTag[]>(KEYS.esFavoriteTags.key, [])
const favoriteNames = computed(() => new Set(favorites.value.map(t => t.name)))
const selectedNames = computed(() => new Set(selectedTags.value.map(t => t.name)))
const showTagPicker = computed(() => !creator.value && (searching.value || !['saved', 'all', 'downloaded'].includes(sort.value)))
function toggleFavorite(tag: ESTag) {
  favorites.value = favoriteNames.value.has(tag.name)
    ? favorites.value.filter(t => t.name !== tag.name)
    : [...favorites.value, tag]
}

const TAG_STRIP = 8
const tagsExpanded = ref(false)

const shownTags = computed(() => {
  const q = tagFilter.value.toLowerCase().trim()
  const picked = selectedTags.value.map(t => t.name)
  if (!q)
    return availableTags.value.filter(t => !picked.includes(t.name) && !favoriteNames.value.has(t.name))
  return rankTags([...availableTags.value.filter(t => t.name.toLowerCase().includes(q)), ...tagHits.value], q, picked)
})
/** Typing in the tag box lists every match; otherwise the first few, or all once expanded. */
const stripTags = computed(() => (tagsExpanded.value || tagFilter.value.trim() ? shownTags.value : shownTags.value.slice(0, TAG_STRIP)))

// ─── Search ───────────────────────────────────────────────────────────────────
/** A forum search is going on. Under All topics the words search the index here instead, as you type, and the forum is not asked. */
const searching = computed(() => sort.value !== 'all' && !!query.value.trim())
let searchTimer: ReturnType<typeof setTimeout> | undefined
/** Words typed, and the search for them about to go out (it waits for typing to stop): said as searching already. */
const searchQueued = ref(false)
/** When the words were typed, for how long the search has been waited for. */
const searchQueuedAt = ref(0)

watch(query, (q) => {
  clearTimeout(searchTimer)
  searchQueued.value = false
  if (!q.trim() || sort.value === 'all')
    searchQueuedAt.value = 0
  // Typing a search leaves someone's list of posts for the results.
  if (q.trim() && creator.value)
    leaveCreator()
  if (sort.value === 'all') {
    search.clear()
    return
  }
  if (!q.trim()) {
    search.clear()
    refreshIfStale()
    return
  }
  searchQueued.value = true
  searchQueuedAt.value ||= Date.now()
  searchTimer = setTimeout(doSearch, 450)
})
watch(searchOrder, () => {
  if (!searching.value)
    return
  toListTop()
  void doSearch()
})

/** A topic as search returns it: no cover URL, only the cover's thumbnails. */
type SearchTopic = ESTopic & { thumbnails?: { width?: number, url?: string }[] | null }

/**
 * A search result with a cover, from its thumbnails: the smallest one at least
 * 400 px wide (sharp on a card and in the side panel), else the largest.
 * Without it, results showed blank tiles and an opened one waited for its
 * whole post to load before showing a picture.
 */
function withCover(t: SearchTopic): ESTopic {
  if (t.image_url || !t.thumbnails?.length)
    return { ...t, image_url: t.image_url ?? null }
  const usable = t.thumbnails.filter(x => typeof x.url === 'string' && x.url && (x.width ?? 0) > 0)
  const big = usable.filter(x => x.width! >= 400).sort((a, b) => a.width! - b.width!)[0]
  const pick = big ?? usable.sort((a, b) => b.width! - a.width!)[0]
  return { ...t, image_url: pick?.url ?? null }
}

/**
 * A search that loads a page at a time as the list scrolls. A new search
 * drops the answer to the one before it, should that come in late.
 * `build` gives the forum query and the words to show it as; nothing when
 * there is nothing to search for.
 */
function pagedSearch(build: () => { q: string, label: string } | null, failed: string) {
  /**
   * `since`: when the request on its way started (ms), 0 when none is. `asked`: the words it is
   * for, to say while it runs. `paging`: it is for the next page, not a new search.
   */
  const state = reactive({ results: [] as ESTopic[], page: 0, more: false, loading: false, q: '', label: '', since: 0, asked: '', paging: false })
  let seq = 0
  /** Stops the request on its way: a newer search replaces it, or Cancel, or the search is left. */
  let ctl: AbortController | null = null
  async function load(reset: boolean) {
    const next = reset ? build() : { q: state.q, label: state.label }
    if (!next?.q || (!reset && (state.loading || !state.more)))
      return
    const n = ++seq
    // A newer search: the answer to the one before is not wanted, and its connection is let go.
    ctl?.abort()
    const mine = new AbortController()
    ctl = mine
    const page = reset ? 1 : state.page + 1
    state.loading = true
    state.since = Date.now()
    state.asked = next.label
    state.paging = !reset
    error.value = null
    try {
      const data = await apiFetch(searchPath(next.q, page), { signal: mine.signal })
      if (n !== seq)
        return
      const starters = searchStarters(data?.posts)
      const found = ((data?.topics ?? []) as SearchTopic[]).map(t => withCover({ ...t, creator: starters.get(t.id) ?? null }))
      state.results = reset ? found : mergeById(state.results, found)
      indexList(found)
      state.page = page
      state.more = searchHasMore(data) && found.length > 0
      state.q = next.q
      state.label = next.label
    }
    catch (e) {
      if (n === seq)
        fail(e, failed)
    }
    finally {
      if (n === seq) {
        state.loading = false
        state.since = 0
        ctl = null
      }
    }
  }
  /** Stop the request on its way (Cancel); what was found so far stays. */
  function stop() {
    seq++
    ctl?.abort()
    ctl = null
    Object.assign(state, { loading: false, since: 0 })
  }
  function clear() {
    stop()
    Object.assign(state, { results: [], page: 0, more: false, q: '', label: '', asked: '' })
  }
  return { state, load, clear, stop }
}

const search = pagedSearch(() => {
  const text = query.value.trim()
  return text ? { q: searchQuery({ text, tags: selectedTags.value.map(t => t.name), order: searchOrder.value }), label: text } : null
}, 'Search failed')
const searchResults = computed(() => search.state.results)
/** Searching: the request is on its way, or about to go out as typing stops. */
const searchLoading = computed(() => search.state.loading || searchQueued.value)
const searchedFor = computed(() => search.state.label)

function doSearch() {
  clearTimeout(searchTimer)
  searchQueued.value = false
  searchQueuedAt.value = 0
  return sort.value === 'all' ? undefined : search.load(true)
}

/** Stop the search on its way (its Cancel): the words stay, Retry or Enter asks again. */
function cancelSearch() {
  clearTimeout(searchTimer)
  searchQueued.value = false
  searchQueuedAt.value = 0
  search.stop()
}

// ─── A creator's posts ────────────────────────────────────────────────────────
// The topics they started in the scripts categories, by the forum's search
// (their profile's list of topics is closed to visitors). Back returns to
// the list as it was, scrolled to where it was.
const byCreator = pagedSearch(() => (creator.value ? { q: searchQuery({ creator: creator.value, order: creatorOrder.value }), label: creator.value } : null), 'Could not load their posts')
let scrollBeforeCreator = 0

function showCreator(name: string | null | undefined) {
  if (!name)
    return
  // On a phone the post covers the list the posts are about to fill.
  if (compact.value)
    closeAllTopics()
  if (!creator.value)
    scrollBeforeCreator = listTop()
  creator.value = name
  void byCreator.load(true)
  toListTop()
}
function leaveCreator() {
  creator.value = null
  byCreator.clear()
  refreshIfStale()
  void nextTick(() => (compact.value ? outerScroll.value : listScroll.value)?.scrollTo({ top: scrollBeforeCreator }))
}
watch(creatorOrder, () => {
  if (!creator.value)
    return
  toListTop()
  void byCreator.load(true)
})
useAndroidBack(() => compact.value && !!creator.value && onScreen.value, leaveCreator)
// A creator asked for from outside the view (Stats' "More by"), as if their name was clicked here.
watch(eroScriptsCreatorRequest, (name) => {
  if (!name)
    return
  eroScriptsCreatorRequest.value = null
  showCreator(name)
}, { immediate: true })

/** Saved posts, newest saved first, in the shape the lists draw. */
// One reactive topic per saved post, kept across changes to the list, so an
// opened post loads in place (loadDetail writes to it) and stays loaded.
const savedTopicCache = new Map<number, ESTopic>()
const savedTopics = computed<ESTopic[]>(() => savedPosts.value.map((p) => {
  let t = savedTopicCache.get(p.id)
  if (!t) {
    t = reactive({ ...p }) as ESTopic
    savedTopicCache.set(p.id, t)
  }
  else {
    Object.assign(t, { title: p.title, image_url: p.image_url, like_count: p.like_count, views: p.views, creator: p.creator ?? t.creator, syncState: p.syncState })
  }
  return t
}))
// ─── Forum bookmarks ──────────────────────────────────────────────────────────
// Signed in, Saved also lists the bookmarks on the forum account. Read only:
// they are changed on the forum, and starring one here saves it here.
const forumBookmarks = ref<ESTopic[]>([])
const bookmarks = reactive({ loading: false, loaded: false, failed: '', partial: false })
const forumBookmarkIds = computed(() => new Set(forumBookmarks.value.map(t => t.id)))
/** Pages of bookmarks read at most. */
const MAX_BOOKMARK_PAGES = 10
let bookmarkSeq = 0

function resetBookmarks() {
  bookmarkSeq++
  forumBookmarks.value = []
  Object.assign(bookmarks, { loading: false, loaded: false, failed: '', partial: false })
}

async function loadBookmarks() {
  if (!signedIn.value)
    return resetBookmarks()
  const seq = ++bookmarkSeq
  bookmarks.loading = true
  bookmarks.failed = ''
  try {
    // Who the session is: the bookmarks are listed under the user's name.
    const me = await apiFetch('/session/current.json', { quiet: true }).catch(() => null)
    const user = me?.current_user?.username
    if (seq !== bookmarkSeq)
      return
    if (typeof user !== 'string' || !user) {
      bookmarks.failed = 'The forum treats this session as signed out, so your bookmarks there cannot be listed. Sign in again to see them.'
      return
    }
    let all: ESTopic[] = []
    let more = false
    for (const page of Array.from({ length: MAX_BOOKMARK_PAGES }, (_, i) => i)) {
      const data = await apiFetch(`/u/${encodeURIComponent(user)}/bookmarks.json${page ? `?page=${page}` : ''}`, { quiet: true })
      if (seq !== bookmarkSeq)
        return
      const got = bookmarkTopics(data).map(t => reactive({ ...t }) as ESTopic)
      all = mergeById(all, got)
      forumBookmarks.value = all
      more = !!got.length && !!data?.user_bookmark_list?.more_bookmarks_url
      if (!more)
        break
    }
    // Cut off at the page cap: the wishlist sync must not read a missing bookmark as removed.
    bookmarks.partial = more
    bookmarks.loaded = true
  }
  catch (e: any) {
    if (seq === bookmarkSeq)
      bookmarks.failed = `Your forum bookmarks could not be loaded: ${e?.message ?? 'the forum did not answer'}.`
  }
  finally {
    if (seq === bookmarkSeq)
      bookmarks.loading = false
  }
}

watch(signedIn, resetBookmarks)
watch(() => sort.value === 'saved' && signedIn.value, (on) => {
  if (on && !bookmarks.loaded && !bookmarks.loading)
    void loadBookmarks()
}, { immediate: true })

/** How Saved is ordered. */
const wishSort = ref<WishlistSort>('activity')
/** Under Saved: the posts starred here, then the forum's bookmarks not among them. */
const savedItems = computed(() => {
  const added = new Map(savedPosts.value.map(p => [p.id, p.savedAt]))
  return sortWishlist([...savedTopics.value, ...forumBookmarks.value.filter(t => !isSaved(t.id))], wishSort.value, id => ({ lastPosted: indexRecord(id)?.lastPosted, savedAt: added.get(id) }))
})
/** Saved is showing, where forum bookmarks are marked as such. */
const onSaved = computed(() => sort.value === 'saved' && !searching.value && !creator.value)

/** Downloaded is showing: the posts downloaded here, newest first, from storage and the topic index. */
const downloadedItems = useDownloadedTopics<ESTopic>()
const onDownloaded = computed(() => sort.value === 'downloaded' && !searching.value && !creator.value)

/** All topics is showing: every topic of the index, searched by the box and ordered by `allSort`. No request. */
const onAll = computed(() => sort.value === 'all' && !creator.value)
// The words are taken a moment after typing stops: each change filters and sorts the whole index.
const allQuery = refDebounced(query, 150)
const allItems = useAllTopics<ESTopic>({ active: () => onAll.value, query: () => allQuery.value, sort: () => allSort.value })
/** How many of All topics are drawn; scrolling to the end draws more. */
const ALL_PAGE = 60
const allLimit = ref(ALL_PAGE)

/** One list page for "Load older topics": the raw answer, so a 429 can be seen (indexCrawl.ts). Always the newest-first list of the chosen categories. */
async function fetchListPage(page: number, signal?: AbortSignal) {
  await esReady
  return viaProxy(`${PROXY}${topicListPath(categories.base.value, { sort: 'latest', page })}`, { Accept: 'application/json', ...cookieHeader.value }, { signal, background: true })
}
const indexCrawl = useIndexCrawl({
  base: () => categories.base.value,
  fetchPage: fetchListPage,
  take: async (data) => {
    const list = listFromAnswer(data)
    await indexTopics(list)
    await loadHidden()
    return { topics: list.length, more: listHasMore(data) }
  },
})

/** What the forum listed, hidden posts included. */
const listed = computed(() => (creator.value ? byCreator.state.results : searching.value ? searchResults.value : sort.value === 'saved' ? savedItems.value : sort.value === 'downloaded' ? downloadedItems.value : sort.value === 'all' ? allItems.value : topics.value))
/** Saved: starred here or bookmarked on the forum. */
const isWished = (id: number) => isSaved(id) || forumBookmarkIds.value.has(id)
/** Saved lists everything you kept, the rest leaves out the hidden (the wishlisted stay while the Saved chip is on). */
const unfiltered = computed(() => (onSaved.value || onDownloaded.value ? listed.value : inChosenCategories(wishlistOn.value ? listed.value.filter(t => !isHidden(t) || isWished(t.id)) : visibleTopics(listed.value), categories.choice.value)))
/** Local filters narrow the list already loaded (no request). */
const topicFilters = useTopicFilters(() => unfiltered.value, lastVisit, isWished, () => onSaved.value || onDownloaded.value, id => libraryTopics.value.has(id))
/** Why a topic opened before counts as updated, or null. */
function updatedWhy(id: number) {
  const r = indexRecord(id)
  return r ? updatedReason(r) : null
}
/** What is shown: all of it, except under All topics, which draws a window of it that grows as you scroll. */
const items = computed(() => (onAll.value ? topicFilters.shown.value.slice(0, allLimit.value) : topicFilters.shown.value))

// ─── Authors picked beside the search ─────────────────────────────────────────
// The picker offers every author the app has seen, so the list has to hold all
// their posts, not one page of Recent: picking one there (or on Top, Hot or a
// search) moves to All topics, and the list you were on comes back when the
// last author is taken off. Their script posts are fetched from the forum into
// the index, once a session: up to AUTHOR_PAGES pages of 50, a page every
// FORUM_READ_GAP_MS, each shown as it comes in.
const AUTHOR_PAGES = FORUM_READ_BUDGET.authorPages
const authorsFetched = new Set<string>()
const authorsFetching = ref<ReadonlySet<string>>(new Set())
let sortBeforeAuthors: typeof sort.value | null = null

/** Forum usernames matching `term`, their pictures kept for the picker. */
async function findAuthorsOnForum(term: string): Promise<string[]> {
  const data = await apiFetch(`/u/search/users.json?term=${encodeURIComponent(term)}&include_groups=false&limit=8`, { quiet: true })
  rememberAvatars(data?.users)
  return ((data?.users ?? []) as { username?: unknown }[]).flatMap(u => (typeof u.username === 'string' ? [u.username] : []))
}

async function fetchAuthorPosts(name: string) {
  if (authorsFetched.has(name))
    return
  authorsFetched.add(name)
  authorsFetching.value = new Set(authorsFetching.value).add(name)
  try {
    for (const page of Array.from({ length: AUTHOR_PAGES }, (_, i) => i + 1)) {
      if (page > 1) {
        await new Promise(resolve => setTimeout(resolve, FORUM_READ_GAP_MS))
        // Taken off meanwhile: the rest can wait until they're picked again.
        if (!topicFilters.filters.value.creators.includes(name)) {
          authorsFetched.delete(name)
          break
        }
      }
      const data = await apiFetch(searchPath(searchQuery({ creator: name, order: 'newest' }), page), { quiet: true, background: true })
      const starters = searchStarters(data?.posts)
      const found = ((data?.topics ?? []) as SearchTopic[]).map(t => withCover({ ...t, creator: starters.get(t.id) ?? null }))
      indexList(found)
      if (!found.length || !searchHasMore(data))
        break
    }
  }
  catch {
    // Not this time: picking them again tries again.
    authorsFetched.delete(name)
  }
  finally {
    const next = new Set(authorsFetching.value)
    next.delete(name)
    authorsFetching.value = next
  }
}

function onAuthorPicked(name: string) {
  if (!creator.value && sort.value !== 'all' && sort.value !== 'saved' && sort.value !== 'downloaded') {
    sortBeforeAuthors = sort.value
    sort.value = 'all'
  }
  void fetchAuthorPosts(name)
}
// The last author taken off: back to the list they moved you from.
watch(() => topicFilters.filters.value.creators.length, (n) => {
  if (n || !sortBeforeAuthors)
    return
  const back = sortBeforeAuthors
  sortBeforeAuthors = null
  if (sort.value === 'all')
    sort.value = back
})
// Picking another list yourself means staying there.
watch(sort, (s) => {
  if (s !== 'all')
    sortBeforeAuthors = null
})
watch([sort, allSort, query, topicFilters.filters], () => { allLimit.value = ALL_PAGE })

// Stars are mirrored as forum bookmarks: one click, one forum request.
const wishlist = useWishlist({
  send: forumSend,
  cookie: () => cookieHeader.value['X-ES-Cookie'] ?? '',
  canWrite: () => signedIn.value,
  listBookmarks: async () => {
    await loadBookmarks()
    if (bookmarks.failed || !bookmarks.loaded)
      throw new Error(bookmarks.failed || 'Your forum bookmarks could not be read')
    return { topics: forumBookmarks.value as unknown as BookmarkTopic[], complete: !bookmarks.partial }
  },
  // The bookmark on the topic itself (the kind a star makes), from the list if it's there, else from the topic.
  findBookmark: async (id) => {
    const listed = forumBookmarkOf(id)
    if (listed?.bookmarkId != null)
      return listed.bookmarkId
    const data = await apiFetch(`/t/${id}.json`, { quiet: true })
    const own = (Array.isArray(data?.bookmarks) ? data.bookmarks : []).find((b: any) => b?.bookmarkable_type === 'Topic' && b?.bookmarkable_id === id)
    return typeof own?.id === 'number' ? own.id : null
  },
})
/** The user's forum bookmark on a topic, as the Saved list last read it. */
function forumBookmarkOf(id: number): { bookmarkId: number | null } | null {
  const b = forumBookmarks.value.find(t => t.id === id) as (ESTopic & { bookmarkId?: number | null }) | undefined
  return b ? { bookmarkId: b.bookmarkId ?? null } : null
}
const { askPush, declinePush, pending: wishlistPending, pushExisting, syncing: wishlistSyncing, unpushed: wishlistUnpushed, lastError: wishlistError } = wishlist

function toggleSave(t: ESTopic) {
  const { saved, write } = wishlist.star(t, forumBookmarkOf(t.id))
  // Unstarred: off the Saved list at once, the forum's copy included.
  if (!saved)
    forumBookmarks.value = forumBookmarks.value.filter(x => x.id !== t.id)
  toast(saved ? 'Saved for later' : 'Removed from saved', {
    icon: saved ? 'i-carbon-star-filled' : 'i-carbon-star',
    detail: saved ? 'Find it under Saved' : t.title,
    key: 'es-save',
  })
  void write.then((ok) => {
    if (!ok)
      toast.error('Not on the forum yet', { detail: `${wishlistError.value}. Press Sync under Saved to try again.`, key: 'es-save-forum' })
  })
}
async function syncWishlist() {
  if (await wishlist.sync())
    toast.success('Wishlist synced', { icon: 'i-carbon-checkmark', key: 'es-sync' })
  else if (wishlistError.value)
    toast.error('Could not sync', { detail: wishlistError.value, key: 'es-sync' })
}
async function pushStars() {
  if (!await pushExisting() && wishlistError.value)
    toast.error('Stopped bookmarking', { detail: `${wishlistError.value}. The rest waits for the next Sync.`, key: 'es-sync' })
}
const busy = computed(() => (creator.value ? byCreator.state.loading : searching.value ? searchLoading.value : sort.value === 'saved' ? bookmarks.loading : sort.value === 'downloaded' || sort.value === 'all' ? false : loading.value))

interface ListWait {
  label: string
  since: number
  /** For the next page (said at the list's foot) rather than a new list or search (said above it). */
  paging: boolean
  cancel: () => void
  retry: () => void
}

/**
 * What the list is waiting for from the forum, in words, from the moment it asks: shown above
 * the list for a new list or search, at its foot for the next page, with Cancel and Retry once
 * it is slow (EroScriptsWaiting.vue). Null while nothing is asked.
 */
const listWait = computed<ListWait | null>(() => {
  if (onAll.value)
    return null
  const paged = (s: ReturnType<typeof pagedSearch>, label: string): ListWait | null => {
    if (!s.state.loading)
      return null
    const paging = s.state.paging
    return { label, since: s.state.since, paging, cancel: () => s.stop(), retry: () => {
      s.stop()
      void s.load(!paging)
    } }
  }
  if (creator.value)
    return paged(byCreator, byCreator.state.paging ? `Loading more posts by ${creator.value}…` : `Finding script posts by ${creator.value}…`)
  if (searching.value) {
    if (searchQueued.value)
      return { label: `Searching for “${query.value.trim()}”…`, since: searchQueuedAt.value || Date.now(), paging: false, cancel: cancelSearch, retry: () => void doSearch() }
    return paged(search, search.state.paging ? `Loading more results for “${search.state.asked}”…` : `Searching for “${search.state.asked}”…`)
  }
  if (sort.value === 'saved' || sort.value === 'downloaded' || !loading.value)
    return null
  const paging = page.value > 0
  return { label: paging ? 'Loading more posts…' : 'Loading the list…', since: listSince.value, paging, cancel: cancelList, retry: () => {
    cancelList()
    void loadTopics(!paging)
  } }
})

// Infinite scroll: fetch the next page as the bottom comes into view.
/** Whatever is listed has another page to fetch. */
const canLoadMore = computed(() => (creator.value ? byCreator.state.more : searching.value ? search.state.more : onAll.value ? topicFilters.shown.value.length > allLimit.value : sort.value !== 'saved' && sort.value !== 'downloaded' && sort.value !== 'all' && hasMore.value))
function loadMore() {
  // All topics only draws more of what the index holds; it needs neither the forum nor a proxy.
  if (onAll.value) {
    if (canLoadMore.value)
      allLimit.value += ALL_PAGE
    return
  }
  if (proxyDown.value || !listed.value.length)
    return
  if (creator.value)
    void byCreator.load(false)
  else if (searching.value)
    void search.load(false)
  else if (sort.value !== 'saved' && sort.value !== 'downloaded' && sort.value !== 'all')
    void loadTopics(false)
}
const sentinel = ref<HTMLElement | null>(null)
useIntersectionObserver(sentinel, ([e]) => {
  if (e?.isIntersecting)
    loadMore()
}, { rootMargin: '400px' })

// ─── Axis detection ───────────────────────────────────────────────────────────
const AXIS_NAMES: Record<string, string> = {
  L0: 'Stroke',
  L1: 'Surge',
  L2: 'Sway',
  R0: 'Twist',
  R1: 'Roll',
  R2: 'Pitch',
  A10V: 'Vibe',
}
const AXIS_WORD_MAP: Record<string, string> = {
  STROKE: 'L0',
  SURGE: 'L1',
  SWAY: 'L2',
  TWIST: 'R0',
  ROLL: 'R1',
  PITCH: 'R2',
  VIBRAT: 'A10V',
  VIBE: 'A10V',
}

function guessAxisFromFilename(name: string): string {
  const upper = name.toUpperCase().replace('.FUNSCRIPT', '')
  // Exact axis code: _L0, .L0, (L0), -L0, " L0"
  for (const axis of Object.keys(AXIS_NAMES)) {
    if (new RegExp(`[^A-Z0-9]${axis}([^A-Z0-9]|$)`).test(upper) || upper.endsWith(axis))
      return axis
  }
  // A word: .roll. .pitch. _twist_
  for (const [word, axis] of Object.entries(AXIS_WORD_MAP)) {
    if (new RegExp(`[^A-Z]${word}[^A-Z]|^${word}[^A-Z]|[^A-Z]${word}$`).test(upper))
      return axis
  }
  // No hint at all is the plain stroke script, which needs no fetch to confirm.
  return 'L0'
}

function axisLabel(axis: string) {
  const upper = axis.toUpperCase()
  return AXIS_NAMES[upper] ? `${upper} · ${AXIS_NAMES[upper]}` : axis
}

async function detectAxis(entry: FunscriptEntry) {
  if (entry.axisDetected)
    return
  entry.axis = ''
  try {
    const res = await proxyFetch(entry.url)
    if (!res.ok)
      throw new Error(`HTTP ${res.status}`)
    const json = await res.json()
    if (Array.isArray(json.axes) && json.axes.length > 0)
      entry.axis = json.axes.map((a: any) => String(a.id ?? a.name ?? '').toUpperCase()).filter(Boolean).join('+') || 'L0'
    else if (typeof json.axes === 'string')
      entry.axis = json.axes.toUpperCase()
    else if (Array.isArray(json.actions))
      entry.axis = 'L0'
    else if (json.metadata?.axes)
      entry.axis = String(json.metadata.axes).toUpperCase()
    else
      entry.axis = null
  }
  catch {
    entry.axis = null
  }
  finally {
    entry.axisDetected = true
  }
}

// ─── Links in a post ──────────────────────────────────────────────────────────
// Relative hrefs in Discourse HTML resolve against this dev server's origin, and
// forum URLs need the session cookie, so both are routed through the proxy.
/** A link from a post, absolute: relative ones point into the forum. */
function forumUrl(href: string): string {
  try {
    return new URL(href, BASE).href
  }
  catch {
    return href
  }
}

function toProxyUrl(url: string): string {
  try {
    const u = new URL(url)
    if ((u.hostname === 'localhost' && u.port !== '7071') || u.hostname === 'discuss.eroscripts.com')
      return `${PROXY}${u.pathname}${u.search}`
    return url
  }
  catch {
    return url
  }
}

/** A post's HTML as an inert document: unlike an element filled through innerHTML, nothing in it loads or runs. */
const parsePost = (html: string) => new DOMParser().parseFromString(html, 'text/html').body

function detectVideoLinks(html: string, from?: VideoLink['from']): VideoLink[] {
  const body = parsePost(html)
  // A reply quoting the post repeats its links; only its own count.
  if (from)
    body.querySelectorAll('aside.quote, blockquote').forEach(q => q.remove())
  const hrefs = [...new Set(Array.from(body.querySelectorAll('a[href]'), a => (a as HTMLAnchorElement).href))]
  const links: VideoLink[] = []
  for (const href of hrefs) {
    const host = detectStreamHost(href)
    if (host)
      links.push({ host, originalUrl: href, state: 'idle', items: [], item: 0, source: 0, ...(from ? { from } : {}) })
  }
  return links
}

/** The source a link would play right now. */
const chosenSource = (v: VideoLink): StreamSource | null => v.items[v.item]?.sources[v.source] ?? null
const chosenTitle = (v: VideoLink, fallback: string) => (v.items.length > 1 ? v.items[v.item]?.title : null) ?? v.title ?? v.items[0]?.title ?? fallback
/** The size of what Download would save, where the host says it (see knownSize); null where it doesn't. */
const chosenSize = (v: VideoLink) => knownSize(v.items[v.item], chosenSource(v))

/** A host's used-up free transfer quotas (MEGA's), by its label, for the tag on its links: empty while it has quota everywhere. */
const quotasByLabel = computed(() => {
  const m = new Map<string, typeof downloadQuotas.value>()
  // One whose reset has passed is no longer one, even before the next poll says so.
  const now = Date.now()
  for (const q of downloadQuotas.value) {
    if (q.until > now)
      m.set(q.label, [...(m.get(q.label) ?? []), q])
  }
  return m
})

/** Each link's resolve on its way, by the link: a click while one waits in the background lane takes over at once. */
const linkResolves = new WeakMap<object, { ctl: AbortController, background: boolean, done: Promise<void> }>()

/**
 * Ask the proxy to turn the link into streams. Safe to call repeatedly: a second call waits for
 * the first. `background` for the links a post resolves as it opens (they wait for a place in
 * the background lane); a click (Play, Retry) does not wait behind them, it takes over. `signal`
 * is the post's own: leaving the post puts the link back to idle, to resolve when it is opened
 * again. Never waits for good (resolveStream has a deadline).
 */
function resolveVideoLink(link: VideoLink, { background = false, signal }: { background?: boolean, signal?: AbortSignal } = {}): Promise<void> {
  if (link.state === 'ready')
    return Promise.resolve()
  const key = toRaw(link)
  const running = linkResolves.get(key)
  if (link.state === 'resolving' && running) {
    if (background || !running.background)
      return running.done
    running.ctl.abort()
  }
  const ctl = new AbortController()
  const stop = () => ctl.abort()
  if (signal?.aborted)
    ctl.abort()
  else
    signal?.addEventListener('abort', stop, { once: true })
  const mine = () => linkResolves.get(key)?.ctl === ctl
  link.state = 'resolving'
  link.error = undefined
  link.failure = undefined
  const done = (async () => {
    try {
      const r = await resolveStream(link.originalUrl, { background, signal: ctl.signal })
      if (!mine())
        return
      link.items = r.items
      const pick = pickVideo(r.items.map(it => it.title), link.match ?? [])
      link.item = Math.max(0, pick)
      link.picked = pick >= 0
      link.source = 0
      link.title ??= r.items.length === 1 ? r.items[0].title.replace(/\.[a-z0-9]{2,4}$/i, '') : undefined
      link.route = r.route ?? null
      link.state = 'ready'
    }
    catch (e: any) {
      if (!mine())
        return
      // The post was left (or a click took over): not a failure, the link waits.
      if (ctl.signal.aborted) {
        link.state = 'idle'
        return
      }
      link.error = e?.message ?? 'Could not resolve'
      link.failure = linkFailure(link.error)
      link.state = e instanceof StreamError && e.code === 'needs-ytdlp' ? 'needs-ytdlp' : 'error'
    }
    finally {
      signal?.removeEventListener('abort', stop)
      if (mine())
        linkResolves.delete(key)
    }
  })()
  linkResolves.set(key, { ctl, background, done })
  return done
}

function retryLink(link: VideoLink) {
  link.state = 'idle'
  void resolveVideoLink(link, { signal: openTopic.value ? workSignal(openTopic.value.id) : undefined })
}

/** What a failed link says under it: gone, or only out of reach from here (linkFailure.ts). */
function linkErrorText(link: VideoLink): string {
  return failureText(link.failure ?? 'error', link.host.label, link.error ?? 'Could not resolve')
}

/** Bring a folder's picked video into view in its list (the list scrolls, not the panel). */
function scrollInList(el: HTMLElement, { value, oldValue }: { value: boolean, oldValue?: boolean }) {
  const box = el.parentElement
  if (!value || value === oldValue || !box)
    return
  box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - (box.clientHeight - el.clientHeight) / 2
}
const vScrollInList = { mounted: scrollInList, updated: scrollInList }

function chooseItem(link: VideoLink, i: number) {
  link.item = i
  link.picked = false
  link.forceScripts = false
  link.source = 0
}

/** Fetch yt-dlp (on the user's say-so) and try the link again. */
async function getYtdlp(link: VideoLink) {
  try {
    await installYtdlp()
    toast.success('yt-dlp is ready', { detail: ytdlp.value?.version ?? undefined, icon: 'i-carbon-checkmark' })
    link.state = 'idle'
    await resolveVideoLink(link)
  }
  catch (e: any) {
    toast.error('Could not get yt-dlp', { detail: e?.message })
  }
}

/** Pixeldrain folders often hold the scripts too: add any .funscript inside. */
async function addPixeldrainFolderScripts(topic: ESTopic, link: VideoLink) {
  const id = link.originalUrl.match(/pixeldrain\.com\/l\/([A-Z0-9]+)/i)?.[1]
  if (!id)
    return
  try {
    // The list API is public; no proxy or cookie needed.
    const list = `https://pixeldrain.com/api/list/${id}`
    const files: PdFile[] = (await (androidNet ? (await androidNet).nativeFetch(list) : fetch(list)).then(r => r.json())).files ?? []
    for (const sf of files.filter(f => /\.funscript$/i.test(f.name))) {
      const url = `${PROXY}/pd/${sf.id}`
      if (!topic.funscriptUrls!.some(e => e.url === url))
        topic.funscriptUrls!.push({ url, filename: sf.name, axis: guessAxisFromFilename(sf.name), axisDetected: true })
    }
  }
  catch {}
}

// ─── Topic detail ─────────────────────────────────────────────────────────────
/**
 * Each post's load on its way, by the post: a second call waits for it, Retry starts a new one
 * in its place and Cancel stops it. Kept by the post itself, not its id: the same topic can be
 * listed twice (a search and Saved), and stopping one's load must not leave the other's hanging.
 */
const detailLoads = new WeakMap<object, { ctl: AbortController, done: Promise<void> }>()

/**
 * Load a post's first post and what is in it. Every forum request has a deadline, so this always
 * ends: loaded, or `failed` saying why (with a Retry in the post). `force` starts over even while
 * a load is on its way (the post's Retry while it waits).
 */
function loadDetail(topic: ESTopic, { force = false } = {}): Promise<void> {
  const key = toRaw(topic)
  const running = detailLoads.get(key)
  if (!force && (topic.funscriptUrls !== undefined || (topic.loading && running)))
    return running?.done ?? Promise.resolve()
  running?.ctl.abort()
  const ctl = new AbortController()
  const done = fetchDetail(topic, ctl, () => detailLoads.get(key)?.ctl === ctl)
  detailLoads.set(key, { ctl, done })
  return done
}

/** Stop a post's load (its Cancel): the post says it stopped, with Retry. */
function cancelDetail(topic: ESTopic) {
  detailLoads.get(toRaw(topic))?.ctl.abort()
}

async function fetchDetail(topic: ESTopic, ctl: AbortController, mine: () => boolean) {
  topic.loading = true
  topic.loadingSince = Date.now()
  topic.failed = undefined
  try {
    const data = await apiFetch(topic.slug ? `/t/${topic.slug}/${topic.id}.json` : `/t/${topic.id}.json`, { signal: ctl.signal, onRoute: r => (topic.route = r) })
    // Retry started another meanwhile: that one has the say.
    if (!mine())
      return
    // A post opened from a link knows only its id and slug until now.
    if (topic.stub) {
      topic.title = data?.title ?? topic.title
      topic.slug = data?.slug ?? topic.slug
      topic.category_id = data?.category_id ?? topic.category_id
      topic.stub = false
    }
    // A post saved from search results lacks its cover and counts: take them now.
    topic.image_url ??= data?.image_url ?? null
    topic.like_count ??= data?.like_count ?? null
    topic.views ??= data?.views ?? null
    topic.creator ||= data?.details?.created_by?.username ?? data?.post_stream?.posts?.[0]?.username ?? null
    // A forum bookmark comes without its date and tags.
    topic.created_at ||= data?.created_at ?? ''
    if (!topic.tags?.length && Array.isArray(data?.tags))
      topic.tags = data.tags
    setSimilar(topic, data)
    if (isSaved(topic.id))
      refreshSaved(topic.id, { image_url: topic.image_url, like_count: topic.like_count, views: topic.views, creator: topic.creator, created_at: topic.created_at })
    const first: ESPost | undefined = data?.post_stream?.posts?.[0]
    topic.likePost = likes.remember(firstPostLike(data))?.postId
    if (!first) {
      topic.funscriptUrls = []
      topic.videoLinks = []
      return
    }

    const div = parsePost(first.cooked)
    // What the post says (a "Length:" line) adds to what the title said; nothing is requested.
    indexPost(topic, div.textContent ?? '', undefined, linkHrefs(div)).then(() => likes.blocked() ? loadFilterIndex([topic.id]) : markLiked(topic.id, !!likeOf(topic)?.liked)).catch(() => {})

    // Anchor text usually carries the real filename; the href is often a hash.
    // Uploads are linked relative to the forum (`/uploads/short-url/…`), and
    // `a.href` would resolve them against playhound's own address instead.
    const anchors = Array.from(div.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .map(a => ({ a, url: forumUrl(a.getAttribute('href')!) }))
      .filter(({ url }) => /\.funscript(?:\?|$)/i.test(url))
      .map(({ a, url }) => {
        const text = a.textContent?.trim() ?? ''
        const name = text.toLowerCase().endsWith('.funscript')
          ? text
          : decodeURIComponent(url.split('/').pop()?.split('?')[0] ?? 'script.funscript')
        return { url, name }
      })
    // Files uploaded straight to the forum.
    const attachments = (first.attachments ?? [])
      .filter(a => a.original_filename.toLowerCase().endsWith('.funscript'))
      .map(a => ({ url: a.url.startsWith('http') ? a.url : BASE + a.url, name: a.original_filename }))

    const seen = new Set<string>()
    const entries: FunscriptEntry[] = []
    for (const { url, name } of [...anchors, ...attachments]) {
      const proxied = toProxyUrl(url)
      if (seen.has(proxied))
        continue
      seen.add(proxied)
      entries.push({ url: proxied, filename: name, axis: guessAxisFromFilename(name), axisDetected: true })
    }
    topic.funscriptUrls = entries
    topic.subtitleUrls = postSubtitles(div, first)
    topic.videoLinks = detectVideoLinks(first.cooked)
    for (const vl of topic.videoLinks)
      vl.match = entries.map(e => e.filename)

    // Link titles from the forum's link crawler beat a bare URL, unless they
    // only name the host (Gofile's, MEGA's): then the file's own name does.
    for (const lc of first.link_counts ?? []) {
      const vl = topic.videoLinks.find(v => v.originalUrl === lc.url)
      const title = vl && crawledLinkTitle(lc.title, vl.host)
      if (vl && title)
        vl.title = title
    }

    // Pixeldrain folders may hold the scripts too (asked of Pixeldrain itself, not the proxy).
    for (const vl of topic.videoLinks) {
      if (vl.host.id === 'pixeldrain')
        void addPixeldrainFolderScripts(topic, vl)
    }
    // Its links and replies are background work (resumeWork): done while the post is open.
    repliesLeft.set(topic.id, data)
    if (openTopic.value?.id === topic.id)
      resumeWork(topic)
  }
  catch (e) {
    if (!mine())
      return
    topic.funscriptUrls = undefined
    // Cancel: nothing went wrong, and the post says how to ask again.
    if (ctl.signal.aborted && !(e instanceof ForumTimeoutError)) {
      topic.failed = 'Stopped before the post came. Press Retry to ask for it again.'
      return
    }
    fail(e, 'Could not load the post')
    // Said in the post itself too: on a phone the list's banner is under it.
    topic.failed = e instanceof TypeError ? 'EroScripts could not be reached.' : ((e as Error | null)?.message || 'The forum did not send the post.')
  }
  finally {
    if (mine()) {
      topic.loading = false
      topic.loadingSince = undefined
      detailLoads.delete(toRaw(topic))
    }
  }
}

// ─── A post's background work ─────────────────────────────────────────────────
// Once a post is open, its links are resolved and its replies read for more
// links, without a click: background requests (lib/forumRequests.ts), which
// wait for a place in a small lane so they never hold up a post or a search.
// Opening another post stops them, so the new post's own work is not left
// queuing behind them; coming back to the post takes them up again.

/** The background work of each post, by topic id. */
const topicWork = new Map<number, AbortController>()
/** The post's answer, for the replies still to read: a post left halfway reads them when opened again. */
const repliesLeft = new Map<number, any>()
/** Posts whose replies are being read now: one reading at a time per post. */
const readingReplies = new Set<number>()

function workSignal(id: number): AbortSignal {
  let c = topicWork.get(id)
  if (!c || c.signal.aborted) {
    c = new AbortController()
    topicWork.set(id, c)
  }
  return c.signal
}

function stopWork(id: number) {
  topicWork.get(id)?.abort()
  topicWork.delete(id)
}

/**
 * Start, or take up again, what a loaded post does without a click. Hosts with a resolver of
 * our own are resolved straight away (it only reads metadata); yt-dlp ones wait for a click so
 * a post does not start a handful of processes. Then the replies, and the first few of their links.
 */
function resumeWork(topic: ESTopic) {
  if (topic.funscriptUrls === undefined)
    return
  const signal = workSignal(topic.id)
  const links = topic.videoLinks ?? []
  for (const vl of links) {
    if (!vl.from && !vl.host.ytdlp && vl.state === 'idle')
      void resolveVideoLink(vl, { background: true, signal })
  }
  links.filter(v => v.from && !v.host.ytdlp).slice(0, AUTO_RESOLVE_REPLIES).forEach((v) => {
    if (v.state === 'idle')
      void resolveVideoLink(v, { background: true, signal })
  })
  const data = repliesLeft.get(topic.id)
  if (data)
    void addReplyLinks(topic, data, signal)
}

// Another post open (or none): the one before stops its background work; one opened again takes it up.
watch(() => {
  const t = openTopic.value
  const count = t?.videoLinks ? postVideoCount(t.videoLinks) : null
  return t && count != null ? { topic: t, count } : null
}, (got) => {
  if (got)
    void noteVideoCount(got.topic, got.count).then(() => loadFilterIndex([got.topic.id])).catch(() => {})
})

watch(() => openTopic.value?.id, (id, old) => {
  if (old !== undefined && old !== id)
    stopWork(old)
  if (id !== undefined && openTopic.value)
    resumeWork(openTopic.value)
})
// The view gone for good: nothing of it keeps a place in the background lane.
onBeforeUnmount(() => [...topicWork.keys()].forEach(stopWork))

/** Replies read for links, at most: a long thread is mostly thanks. */
const MAX_REPLIES = 200
/** Reply links resolved without a click; the rest wait for Retry. */
const AUTO_RESOLVE_REPLIES = 6

/**
 * Video links people posted in the replies, newest first, after the post's
 * own: when the post's upload is gone, someone often shares a new one. The
 * topic JSON carries the first twenty posts; the rest come by id, in pages.
 */
async function addReplyLinks(topic: ESTopic, data: any, signal: AbortSignal) {
  if (readingReplies.has(topic.id))
    return
  readingReplies.add(topic.id)
  try {
    const posts: ESPost[] = (data?.post_stream?.posts ?? []).slice(1)
    const have = new Set(posts.map(p => p.id))
    const stream: number[] = data?.post_stream?.stream ?? []
    const rest = stream.slice(1, MAX_REPLIES + 1).filter(id => !have.has(id))
    for (let i = 0; i < rest.length; i += 20) {
      const ids = rest.slice(i, i + 20).map(id => `post_ids[]=${id}`).join('&')
      const more = await apiFetch(`/t/${topic.id}/posts.json?${ids}`, { quiet: true, background: true, signal })
      posts.push(...(more?.post_stream?.posts ?? []))
    }
    // All read: nothing left for another time.
    repliesLeft.delete(topic.id)
    const known = new Set((topic.videoLinks ?? []).map(v => v.originalUrl))
    const found: VideoLink[] = []
    for (const p of [...posts].sort((a, b) => (b.post_number ?? 0) - (a.post_number ?? 0))) {
      for (const vl of detectVideoLinks(p.cooked, { user: p.username ?? 'someone', post: p.post_number ?? 0 })) {
        if (known.has(vl.originalUrl))
          continue
        known.add(vl.originalUrl)
        vl.match = (topic.funscriptUrls ?? []).map(e => e.filename)
        found.push(vl)
      }
    }
    if (!found.length)
      return
    topic.videoLinks = [...(topic.videoLinks ?? []), ...found]
    // Through the array just set, so the state changes reach the view.
    topic.videoLinks.filter(v => v.from && !v.host.ytdlp).slice(0, AUTO_RESOLVE_REPLIES).forEach(v => void resolveVideoLink(v, { background: true, signal }))
  }
  catch (e) {
    // The post itself loaded; the replies are a bonus. One that failed (not
    // left) is not read again; one that was left is, when opened again.
    if (!isAbort(e) || e instanceof ForumTimeoutError)
      repliesLeft.delete(topic.id)
  }
  finally {
    readingReplies.delete(topic.id)
  }
}

/** Posts left for one of their More like this, newest last: Back goes through them. */
const trail = ref<ESTopic[]>([])
/** How far each post on the trail was scrolled when it was left, by topic id: Back returns there. */
const trailTops = new Map<number, number>()

function openDetail(topic: ESTopic, { fromPost = false } = {}) {
  if (fromPost && openTopic.value) {
    trailTops.set(openTopic.value.id, keptPost.top())
    trail.value.push(openTopic.value)
  }
  else {
    trail.value = []
    trailTops.clear()
  }
  // Another post starts at its top (its box is a new element, which tells the kept place nothing).
  if (openTopic.value?.id !== topic.id)
    keptPost.reset()
  // Through the reactive proxy, so what loadDetail fills in shows up.
  const t = reactive(topic) as ESTopic
  openTopic.value = t
  markOpened(topic).catch(() => {})
  void loadDetail(t)
}

/**
 * A post asked for from outside the view (a video's source URL): opened as if
 * picked from a list. What only the post itself knows (title, cover, tags)
 * fills in as it loads.
 */
watch(eroScriptsTopicRequest, (req) => {
  if (!req)
    return
  eroScriptsTopicRequest.value = null
  const known = [...items.value, ...(openTopic.value ? [openTopic.value] : [])].find(t => t.id === req.id)
  openDetail(known ?? {
    id: req.id,
    slug: req.slug,
    title: req.slug ? req.slug.replace(/-/g, ' ') : `Post ${req.id}`,
    views: null,
    like_count: null,
    created_at: '',
    category_id: 0,
    tags: [],
    image_url: null,
    stub: true,
  })
}, { immediate: true })

/** Back to the post this one was opened from, or closed. */
function closeTopic() {
  const back = trail.value.pop() ?? null
  openTopic.value = back
  keptPost.reset()
  const top = back ? trailTops.get(back.id) : 0
  if (back)
    trailTops.delete(back.id)
  else
    trailTops.clear()
  // The post's box is drawn anew: once it is there, scroll it to where the post was left.
  if (top) {
    void nextTick(() => {
      if (postScroll.value && openTopic.value?.id === back?.id)
        postScroll.value.scrollTop = top
    })
  }
}
function closeAllTopics() {
  trail.value = []
  trailTops.clear()
  keptPost.reset()
  openTopic.value = null
}

/** The link "Play" uses: one that is ready, else one that may still work. */
const primarySource = computed(() => {
  const links = openTopic.value?.videoLinks ?? []
  return links.find(v => v.state === 'ready')
    ?? links.find(v => v.state !== 'error' && !v.host.ytdlp)
    ?? links.find(v => v.state !== 'error')
    ?? null
})
const primaryScripts = computed(() => (openTopic.value && primarySource.value ? scriptsFor(openTopic.value, primarySource.value).length : 0))

// ─── Downloads & playback ─────────────────────────────────────────────────────
const saving = reactive(new Set<string>())

async function fetchScript(entry: FunscriptEntry): Promise<File> {
  const res = await proxyFetch(entry.url)
  if (!res.ok)
    throw new Error(`HTTP ${res.status} for ${entry.filename}`)
  return new File([await res.text()], entry.filename, { type: 'application/json' })
}

async function saveScript(entry: FunscriptEntry) {
  saving.add(entry.url)
  try {
    const file = await fetchScript(entry)
    const r = await saveFile(file, entry.filename, { dialog: false })
    if (r.kind === 'saved')
      toast.success('Script saved', { detail: r.name, icon: 'i-carbon-save' })
  }
  catch (e: any) {
    toast.error('Download failed', { detail: e?.message })
  }
  finally {
    saving.delete(entry.url)
  }
}

async function useWithCurrent(entry: FunscriptEntry) {
  saving.add(entry.url)
  try {
    const file = await fetchScript(entry)
    await loadScriptFiles([file], player.videoPath?.replace(/\.[^.]+$/, '') ?? '')
    toast.success('Script loaded onto the current video', { detail: entry.filename, icon: 'i-carbon-chart-line' })
  }
  catch (e: any) {
    toast.error('Could not load that script', { detail: e?.message })
  }
  finally {
    saving.delete(entry.url)
  }
}

interface Job { topicId: number, step: string, done: number, total: number }
const job = ref<Job | null>(null)

const isPd = (url: string) => url.startsWith(`${PROXY}/pd/`)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

/**
 * Where this video sits among the videos it came with: the post's own, or
 * the ones of the reply it was posted in. Their names settle which set of
 * scripts (and subtitles) goes with which.
 */
function placeOf(topic: ESTopic, link: VideoLink): { index: number, titles: string[] } {
  const group = link.from ? [link] : (topic.videoLinks ?? []).filter(v => !v.from)
  let index = 0
  const titles: string[] = []
  for (const vl of group) {
    if (vl === link)
      index = titles.length + (vl.items.length > 1 ? vl.item : 0)
    if (vl.items.length > 1)
      titles.push(...vl.items.map(it => it.title))
    else
      titles.push(chosenTitle(vl, ''))
  }
  return { index, titles }
}

/**
 * The post's scripts that go with this video, each with its axis. Names are
 * only compared among the scripts: the video's name rarely matches theirs.
 */
function scriptsFor(topic: ESTopic, link: VideoLink): { entry: FunscriptEntry, suffix: string, base: string }[] {
  const all = topic.funscriptUrls ?? []
  if (!all.length)
    return []
  const { index, titles } = placeOf(topic, link)
  // Asked for: the post's scripts with this video, as if it were the post's only one.
  const picked = scriptsForVideo(classifyPostScripts(all.map(e => e.filename)), link.forceScripts ? { title: chosenTitle(link, '') } : { title: chosenTitle(link, ''), index, count: titles.length, titles })
  return picked.map(p => ({ entry: all.find(e => e.filename === p.filename)!, suffix: p.suffix, base: p.base }))
}

/** The post has scripts, but none goes with the video chosen in this link (one of several, and the scripts are another's). */
function noScriptHere(topic: ESTopic, link: VideoLink): boolean {
  return !!topic.funscriptUrls?.length && link.items.length > 1 && !scriptsFor(topic, link).length
}

/** The post's subtitle files: links whose text or address names one, and uploads to the forum. */
function postSubtitles(div: HTMLElement, first: ESPost): { url: string, filename: string }[] {
  const out = new Map<string, { url: string, filename: string }>()
  for (const a of div.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const url = forumUrl(a.getAttribute('href')!)
    const text = a.textContent?.trim() ?? ''
    const fromUrl = decodeURIComponent(url.split('/').pop()?.split('?')[0] ?? '')
    const filename = SUBTITLE_EXT.test(text) ? text : SUBTITLE_EXT.test(fromUrl) ? fromUrl : ''
    if (filename)
      out.set(toProxyUrl(url), { url: toProxyUrl(url), filename })
  }
  for (const a of first.attachments ?? []) {
    if (SUBTITLE_EXT.test(a.original_filename)) {
      const url = toProxyUrl(a.url.startsWith('http') ? a.url : BASE + a.url)
      out.set(url, { url, filename: a.original_filename })
    }
  }
  return [...out.values()]
}

/** The post's subtitles that go with this video (see subtitlesForVideo). */
function subtitlesFor(topic: ESTopic, link: VideoLink, scripts: { entry: FunscriptEntry }[]) {
  const all = topic.subtitleUrls ?? []
  if (!all.length)
    return []
  const names = subtitlesForVideo(all.map(s => s.filename), { ...placeOf(topic, link), scripts: scripts.map(s => s.entry.filename) })
  return all.filter(s => names.includes(s.filename))
}

async function fetchSubtitles(subs: { url: string, filename: string }[]): Promise<File[]> {
  return Promise.all(subs.map(async (s) => {
    const res = await proxyFetch(s.url)
    if (!res.ok)
      throw new Error(`HTTP ${res.status} for ${s.filename}`)
    return new File([await res.text()], s.filename, { type: 'text/plain' })
  }))
}

const subsSaving = ref(false)

/**
 * A post downloaded before its subtitles were saved (or before playhound
 * saved them at all): fetch them now and put them beside each video the
 * download saved.
 */
async function saveSubtitlesNow(topic: ESTopic) {
  const subs = topic.subtitleUrls ?? []
  const videos = (downloadedMarks.value[String(topic.id)]?.files ?? []).filter(f => MEDIA_EXT.test(f))
  if (!subs.length || subsSaving.value)
    return
  if (!videos.length) {
    toast.error('No saved video to put them beside', { detail: 'Download the video first, then its subtitles come with it' })
    return
  }
  subsSaving.value = true
  try {
    let count = 0
    for (const [index, video] of videos.entries()) {
      const names = subtitlesForVideo(subs.map(s => s.filename), { index, titles: videos, scripts: [] })
      const mine = subs.filter(s => names.includes(s.filename))
      if (mine.length)
        count += (await saveSubtitlesBeside(topic.id, video, mine.map(s => s.filename), () => fetchSubtitles(mine))).length
    }
    if (count)
      toast.success(`Saved ${count} subtitle file${count === 1 ? '' : 's'}`, { detail: 'Beside the video, where the player finds them', icon: 'i-carbon-closed-caption' })
    else
      toast('Nothing new to save', { detail: 'The subtitles are there already, or none could be matched to a video' })
  }
  catch (e: any) {
    toast.error('Could not save the subtitles', { detail: e?.message })
  }
  finally {
    subsSaving.value = false
  }
}

/**
 * The scripts' files, in the order given. A free Pixeldrain account gets one
 * download at a time, so those go one by one with a pause to let the
 * connection close; the rest in parallel.
 */
async function fetchScriptsInOrder(entries: FunscriptEntry[], onEach?: () => void): Promise<File[]> {
  const out: File[] = Array.from({ length: entries.length })
  await Promise.all(entries.map(async (e, i) => {
    if (!isPd(e.url)) {
      out[i] = await fetchScript(e)
      onEach?.()
    }
  }))
  const pd = entries.map((e, i) => [e, i] as const).filter(([e]) => isPd(e.url))
  for (const [k, [e, i]] of pd.entries()) {
    out[i] = await fetchScript(e)
    onEach?.()
    if (k < pd.length - 1)
      await wait(300)
  }
  return out
}

// For downloads listed again after a restart, or imported, whose scripts are not beside the video:
// their post read as opening it does, and the scripts picked by file name.
setPostScriptFetcher(async (topicId, filenames) => {
  const topic = reactive<ESTopic>({ id: topicId, slug: '', title: `Post ${topicId}`, views: null, like_count: null, created_at: '', category_id: 0, tags: [], image_url: null, stub: true })
  await loadDetail(topic, { force: true })
  // Not read (offline, signed out): said so on the download, rather than taken as a post without scripts.
  if (topic.funscriptUrls === undefined)
    throw new Error('The post could not be read')
  const entries = topic.funscriptUrls
  const picked = filenames.map(f => entries.find(e => e.filename === f))
  const files = await fetchScriptsInOrder(picked.filter((e): e is FunscriptEntry => !!e))
  let n = 0
  return picked.map(e => (e ? files[n++] : undefined))
})
onBeforeUnmount(() => setPostScriptFetcher(null))

async function play(topic: ESTopic, link: VideoLink, withScripts: boolean) {
  const chosen = withScripts ? scriptsFor(topic, link) : []
  const entries = chosen.map(c => c.entry)
  job.value = { topicId: topic.id, step: 'Finding the stream', done: 0, total: entries.length + 1 }
  try {
    await resolveVideoLink(link)
    const source = chosenSource(link)
    if (!source)
      throw new Error(link.state === 'needs-ytdlp' ? 'This site needs yt-dlp — get it from the source below' : (link.error ?? 'No stream for this source'))

    if (entries.length) {
      job.value.step = `Downloading scripts · 0 of ${entries.length}`
      const files = await fetchScriptsInOrder(entries, () => {
        job.value!.done++
        job.value!.step = `Downloading scripts · ${job.value!.done} of ${entries.length}`
      })
      await loadScriptFiles(files, '', chosen.map(c => c.suffix))
      // Let Pixeldrain release the download slot before the video asks for one.
      if (entries.some(e => isPd(e.url)) && link.host.id === 'pixeldrain')
        await wait(500)
    }

    job.value.step = 'Opening the stream'
    await playSource(chosenTitle(link, topic.title), source, {
      keepScripts: entries.length > 0,
      star: { saved: () => isSaved(topic.id), toggle: () => toggleSave(topic) },
    })
    job.value.done = job.value.total
    toast.success(entries.length ? `Playing with ${entries.length} script${entries.length === 1 ? '' : 's'}` : 'Playing', {
      detail: chosenTitle(link, topic.title),
      icon: 'i-carbon-play-filled-alt',
      key: 'es-play',
      action: ui.onPlayer ? undefined : { label: 'Open player', run: () => ui.openView('player') },
    })
  }
  catch (e: any) {
    toast.error('Could not play that', { detail: e?.message, key: 'es-play' })
  }
  finally {
    setTimeout(() => {
      if (job.value?.topicId === topic.id)
        job.value = null
    }, 600)
  }
}

// ─── Saving ───────────────────────────────────────────────────────────────────
const dlKey = (link: VideoLink) => `${link.originalUrl}#${link.item}`
const dlJob = (link: VideoLink) => downloads.get(dlKey(link))
/** Running or waiting its turn (Downloads → At the same time): not to be started twice. */
const dlActive = (link: VideoLink) => ['queued', 'scripts', 'video'].includes(dlJob(link)?.phase ?? '')
/** An HLS source needs the proxy to package it, which needs ffmpeg. */
const cannotSave = (source: StreamSource | null) => source?.kind === 'hls' && !source.save
function dlTip(topic: ESTopic, link: VideoLink) {
  if (cannotSave(chosenSource(link)))
    return isAndroidApp ? 'This source streams in pieces (HLS), which the Android app cannot save' : 'This source streams in pieces (HLS): saving it needs ffmpeg. Install it, or let playhound fetch it in Library → ⋯ → Convert videos that can\'t play…, then open the post again'
  const size = chosenSize(link)
  const what = size ? `the video (${fmtSize(size)})` : 'the video'
  if (scriptsFor(topic, link).length)
    return `Save ${what} and its scripts, all under the video's name`
  return noScriptHere(topic, link) ? `Save ${what}, without a script: the post's scripts are for another video in this link` : `Save ${what}`
}

/** Save the video with its scripts, all under the video's name, so the library pairs them. */
async function download(topic: ESTopic, link: VideoLink) {
  const source = chosenSource(link)
  if (!source || dlActive(link))
    return
  const chosen = scriptsFor(topic, link)
  const subs = subtitlesFor(topic, link, chosen)
  const title = chosenTitle(link, topic.title)
  const key = dlKey(link)
  await downloadPost({
    subtitles: subs.length ? { filenames: subs.map(s => s.filename), fetch: () => fetchSubtitles(subs) } : undefined,
    key,
    title,
    // With the size the host gave, so the download says how big it is from the start.
    source: { ...source, size: chosenSize(link) },
    // The link itself, for the backend to ask again by itself (after a restart, say).
    link: { url: link.originalUrl, itemTitle: link.items[link.item]?.title, sourceLabel: source.label, height: source.height, item: link.item },
    // For a resume once the proxy's address for it has expired (it keeps one a few
    // hours): the link asked for again, and the same video and quality picked.
    refreshSource: async () => {
      const itemTitle = link.items[link.item]?.title
      const r = await resolveStream(link.originalUrl)
      const item = r.items.find(it => it.title === itemTitle) ?? r.items[link.item]
      const fresh = item?.sources.find(s => s.label === source.label && s.height === source.height) ?? item?.sources[0]
      if (!fresh)
        throw new Error('The link no longer has this video')
      return { ...fresh, size: chosenSize(link) }
    },
    scripts: chosen.map(c => ({ filename: c.entry.filename, base: c.base, suffix: c.suffix })),
    fetchScripts: async () => {
      const files = await fetchScriptsInOrder(chosen.map(c => c.entry))
      if (chosen.some(c => isPd(c.entry.url)) && link.host.id === 'pixeldrain')
        await wait(500)
      return files
    },
    tags: topic.tags,
    url: postUrl(topic),
    creator: topic.creator ?? undefined,
    topicId: topic.id,
    topicTitle: topic.title,
    topicImage: topic.image_url ?? undefined,
    // Here and after a retry from the Downloads list, where the job stays listed until cleared.
    onEnd: (job) => {
      // There already (same name and size): nothing was fetched.
      if (job.phase === 'done' && job.had) {
        const added = job.had.scripts ? ` · ${job.had.scripts} script${job.had.scripts === 1 ? '' : 's'} added beside it` : ''
        toast.success('Already downloaded', {
          detail: `${job.had.where}${added}`,
          icon: 'i-carbon-checkmark',
          key: `es-dl-${key}`,
          action: { label: 'Download anyway', run: () => void downloadAnyway(key) },
        })
        return
      }
      if (job.phase === 'done') {
        countMoment('download')
        toast.success(chosen.length ? `Saved with ${chosen.length} script${chosen.length === 1 ? '' : 's'}` : 'Saved', {
          detail: `${title} · in ${job.folder}`,
          icon: 'i-carbon-download',
          key: `es-dl-${key}`,
        })
      }
      else {
        toast.error('Could not save that', { detail: job.error, key: `es-dl-${key}`, action: { label: 'Downloads', run: () => (ui.downloadsOpen = true) } })
      }
    },
  })
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const tagName = (t: string | ESTag) => (typeof t === 'string' ? t : t.name)
const fmtDate = (iso: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '')
const fmtNum = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const fmtSize = (b: number) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GB` : `${(b / (1 << 20)).toFixed(1)} MB`)
const postUrl = (t: ESTopic) => `${BASE}/t/${t.slug}/${t.id}`
const openExternal = (url: string) => window.open(url, '_blank', 'noopener')

/** Covers that fail to load fall back to the placeholder instead of a broken image. */
const brokenCovers = reactive(new Set<number>())

// ─── Keyboard ─────────────────────────────────────────────────────────────────
// Captured on the document so Esc closes the sheet instead of reaching the
// shell, where a bare Esc is the panic key.
function onKey(e: KeyboardEvent) {
  // Kept alive behind another view, no key is this view's: a bare Esc there is the panic key.
  if (!onScreen.value)
    return
  // `w` stars the post the key was pressed on, else the open one; never while typing.
  const starId = onScreen.value && !cookieOpen.value ? starTargetId(e, openTopic.value?.id ?? null) : null
  if (starId !== null) {
    const t = openTopic.value?.id === starId ? openTopic.value : items.value.find(x => x.id === starId)
    if (t) {
      e.preventDefault()
      toggleSave(t)
    }
    return
  }
  if (e.key !== 'Escape' || !openTopic.value || cookieOpen.value || (e.target as HTMLElement).closest?.('input, textarea, select'))
    return
  e.stopPropagation()
  closeTopic()
}
// Listening only while on screen (adding the same listener twice is one listener).
onMounted(() => document.addEventListener('keydown', onKey, true))
onActivated(() => document.addEventListener('keydown', onKey, true))
onDeactivated(() => document.removeEventListener('keydown', onKey, true))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey, true)
  clearTimeout(searchTimer)
})
</script>

<template>
  <div class="bg-surface-950 flex flex-col h-full min-h-0 relative">
    <!-- On a phone the header and toolbar scroll away with the list, which
         they would otherwise leave a third of the screen; a post opens over
         all of it. Elsewhere this box is not there (display: contents). -->
    <div ref="outerScroll" :class="compact ? 'scroll-y flex-1' : 'contents'">
      <!-- Header -->
      <header class="flex shrink-0 gap-4" :class="compact ? 'ph-head-row px-4 pb-2 pt-3 items-center' : 'px-6 pb-4 pt-5 items-end'">
        <div class="flex-1 min-w-0">
          <h1 class="h-view">
            EroScripts
          </h1>
          <p v-if="!compact" class="text-[12.5px] text-fg-muted mt-0.5">
            {{ sourceLine }}
          </p>
        </div>
        <div class="flex shrink-0 gap-1.5 items-center">
          <UiButton size="md" variant="ghost" icon="i-carbon-key" :aria-label="signedIn ? 'Session' : 'Sign in'" @click="openCookie">
            <template v-if="!compact">
              {{ signedIn ? 'Session' : 'Sign in' }}
            </template>
            <UiBadge :tone="signedIn ? 'ok' : 'warn'" size="xs" dot>
              {{ appSignedIn ? 'signed in' : sessionCookie ? 'cookie' : 'needed' }}
            </UiBadge>
          </UiButton>
          <!-- On a phone the toolbar has no room to spare: grid or list is a button up here. -->
          <UiIconButton
            v-if="compact"
            :icon="viewMode === 'grid' ? 'i-carbon-list' : 'i-carbon-grid'"
            :label="viewMode === 'grid' ? 'Show as a list' : 'Show as a grid'"
            size="md"
            @click="viewMode = viewMode === 'grid' ? 'list' : 'grid'"
          />
          <UiIconButton icon="i-carbon-renew" label="Refresh" size="md" :disabled="busy" @click="reload" />
          <UiIconButton icon="i-carbon-launch" label="Open EroScripts in the browser" size="md" @click="openExternal(BASE)" />
        </div>
      </header>

      <!-- Toolbar -->
      <div class="pb-3 flex shrink-0 flex-col gap-2.5" :class="compact ? 'px-4' : 'px-6'">
        <div class="flex flex-wrap gap-2 items-center">
          <template v-if="creator">
            <UiButton size="sm" variant="ghost" icon="i-carbon-arrow-left" @click="leaveCreator">
              Back
            </UiButton>
            <span class="text-[12.5px] text-fg-muted min-w-0 truncate">
              Script posts by <span class="text-fg font-medium">{{ creator }}</span><template v-if="byCreator.state.q">
                · {{ byCreator.state.results.length }}{{ byCreator.state.more ? '+' : '' }}
              </template>
            </span>
            <UiSelect v-model="creatorOrder" v-tip="'Order of their posts'" :size="compact ? 'sm' : 'md'" :options="CREATOR_ORDERS" />
          </template>
          <template v-else-if="!searching">
            <EroScriptsScope
              v-model:sort="sort"
              v-model:period="topPeriod"
              v-model:all-sort="allSort"
              v-model:wish-sort="wishSort"
              :compact="compact"
              :saved-count="savedPosts.length"
              :downloaded-count="downloadedTotal"
            />
          </template>
          <template v-else>
            <span v-if="searchedFor" class="text-[12.5px] text-fg-muted min-w-0 truncate">
              {{ searchResults.length }}{{ search.state.more ? '+' : '' }} result{{ searchResults.length === 1 && !search.state.more ? '' : 's' }} for “{{ searchedFor }}”<template v-if="selectedTags.length">
                , tagged {{ selectedTags.map(t => t.name).join(' + ') }}
              </template>
            </span>
            <UiSelect v-model="searchOrder" v-tip="'Order of the results'" :size="compact ? 'sm' : 'md'" :options="SEARCH_ORDERS" />
          </template>
          <UiButton v-tip="'Posts you hid, and the rules that hide them'" size="sm" variant="ghost" icon="i-carbon-view-off" :active="showHidden" @click="toggleHidden">
            Hidden<template v-if="hiddenTopics.length">
              · {{ hiddenTopics.length }}
            </template>
          </UiButton>
          <UiButton v-tip="topicFilters.active.value.length ? `Narrowing by: ${topicFilters.active.value.map(k => FIELD_LABELS[k]).join(', ')}` : 'Narrow the list by tag, axes, format, length or what you have seen'" size="sm" variant="ghost" icon="i-carbon-filter" :active="showFilters" @click="showFilters = !showFilters">
            Filters<template v-if="topicFilters.active.value.length">
              · {{ topicFilters.active.value.length }}
            </template>
          </UiButton>
          <UiButton v-if="topicFilters.active.value.length" v-tip="'Clear the filters (not the search words)'" size="sm" variant="ghost" icon="i-carbon-close" @click="topicFilters.clear()">
            Clear filters
          </UiButton>
          <div v-if="!compact" class="flex-1" />
          <UiSelect
            v-if="!compact && viewMode === 'grid'"
            v-model="perRow"
            v-tip="'Posts per row in the grid'"
            size="md"
            :options="PER_ROW_OPTIONS"
            aria-label="Posts per row"
            data-testid="es-per-row"
          />
          <UiSegmented
            v-if="!compact"
            v-model="viewMode"
            size="md"
            :options="[
              { value: 'grid', icon: 'i-carbon-grid', title: 'Grid' },
              { value: 'list', icon: 'i-carbon-list', title: 'List' },
            ]"
          />
        </div>

        <EroScriptsIndexBar v-if="onAll" :total="indexCount" :matching="allQuery.trim() || topicFilters.active.value.length ? topicFilters.shown.value.length : null" :crawl="indexCrawl" :signed-in="signedIn" />

        <div v-if="showTagPicker && favorites.length" class="flex flex-wrap gap-1.5 items-center">
          <span class="text-[12px] text-fg-muted font-medium mr-1">Favorite tags</span>
          <EroScriptsTag
            v-for="t in favorites" :key="t.name" :name="t.name" favorite
            :selected="selectedNames.has(t.name)" @toggle="toggleTag(t)" @star="toggleFavorite(t)"
          />
        </div>

        <!-- Find: search, author, tags -->
        <div class="flex flex-wrap gap-2 items-start">
          <UiInput
            v-model="query"
            size="md"
            icon="i-carbon-search"
            :placeholder="sort === 'all' ? 'Search all topics' : 'Search scripts'"
            clearable
            :class="compact ? 'basis-full' : 'w-[280px] shrink-0'"
            @enter="doSearch"
          >
            <template #suffix>
              <UiSpinner v-if="searchLoading" :size="13" class="text-fg-faint mr-2" />
            </template>
          </UiInput>
          <EroScriptsAuthors v-if="!creator" :f="topicFilters" :find-on-forum="findAuthorsOnForum" :fetching="authorsFetching" @picked="onAuthorPicked" />
          <EroScriptsActiveFilters v-if="!showFilters || topicFilters.total.value === 0" :f="topicFilters" :count="onAll ? null : sort === 'saved' || sort === 'downloaded' ? 'shown' : 'loaded'" />
          <!-- Tags: beside the search, taking what is left of the row -->
          <div v-if="showTagPicker" class="flex flex-[1_1_22rem] gap-2 min-w-0 items-start" :class="compact ? 'basis-full' : ''">
            <UiInput v-model="tagFilter" size="md" icon="i-carbon-tag" placeholder="Find a tag" clearable class="shrink-0 w-36" @enter="shownTags[0] && toggleTag(shownTags[0])">
              <template #suffix>
                <UiSpinner v-if="tagSearching" :size="12" class="text-fg-faint mr-2" />
              </template>
            </UiInput>
            <div class="py-0.5 flex flex-1 gap-1.5 min-w-0" :class="tagsExpanded ? 'flex-wrap' : 'overflow-x-auto'">
              <button
                type="button"
                class="text-[12px] font-medium px-3 focusable border rounded-full shrink-0 h-7 whitespace-nowrap pressable"
                :class="!selectedTags.length ? 'border-accent/60 bg-accent-soft text-accent-300' : 'border-edge-strong text-fg-muted hover:text-fg hover:border-fg/30'"
                @click="clearTags"
              >
                Any tag
              </button>
              <EroScriptsTag
                v-for="t in selectedTags.filter(tag => !favoriteNames.has(tag.name))"
                :key="t.name" :name="t.name" selected :favorite="false"
                @toggle="toggleTag(t)" @star="toggleFavorite(t)"
              />
              <EroScriptsTag
                v-for="t in showFilters && !tagFilter.trim() ? [] : stripTags"
                :key="t.name" :name="t.name" :selected="false" :favorite="favoriteNames.has(t.name)"
                @toggle="toggleTag(t)" @star="toggleFavorite(t)"
              />
              <button
                v-if="!tagFilter.trim() && !showFilters && shownTags.length > TAG_STRIP"
                type="button"
                class="text-[12px] text-fg font-medium px-3 focusable border border-fg/30 rounded-full border-dashed shrink-0 h-7 whitespace-nowrap pressable hover:border-fg/50"
                :aria-expanded="tagsExpanded"
                @click="tagsExpanded = !tagsExpanded"
              >
                {{ tagsExpanded ? 'Fewer tags' : `+${shownTags.length - TAG_STRIP} more` }}
              </button>
              <span v-if="tagFilter.trim() && !tagSearching && !shownTags.length" class="hint whitespace-nowrap self-center">No tag by that name</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Body: results and the detail sheet -->
      <div class="border-t border-edge" :class="compact ? '' : 'flex flex-1 min-h-0'">
        <div ref="listScroll" :class="compact ? '' : 'es-scroll scroll-y flex-1 min-w-0'">
          <!-- Proxy not running -->
          <div v-if="proxyDown && !onAll" class="center h-full">
            <UiEmpty size="lg" icon="i-carbon-plug" :title="isDev ? 'The proxy is not running' : proxyDownHelp.title">
              <template #description>
                <p v-if="!isDev" class="text-[12.5px] text-fg-muted leading-relaxed">
                  {{ proxyDownHelp.text }}
                </p>
                <p v-if="isDev" class="text-[12.5px] text-fg-muted leading-relaxed">
                  EroScripts does not allow the browser to call it directly, so a small local proxy does it on
                  port 7071. Start it next to the dev server:
                </p>
                <button
                  v-if="isDev"
                  v-tip="copied ? 'Copied' : 'Copy'"
                  type="button"
                  class="group text-[13px] text-fg font-mono mx-auto mt-3 px-3 focusable border border-edge-strong rounded-[var(--radius-md)] bg-surface-900 flex gap-3 h-9 items-center"
                  @click="copyCommand"
                >
                  <span class="text-fg-faint">$</span> pnpm dev:proxy
                  <span :class="copied ? 'i-carbon-checkmark text-ok' : 'i-carbon-copy text-fg-faint group-hover:text-fg'" />
                </button>
              </template>
              <UiButton variant="primary" icon="i-carbon-renew" :loading="busy" @click="reload">
                Try again
              </UiButton>
              <UiButton variant="ghost" icon="i-carbon-launch" @click="openExternal(BASE)">
                Open the site
              </UiButton>
            </UiEmpty>
          </div>

          <div v-else-if="showHidden" :class="compact ? 'px-4 pb-8 pt-3' : 'px-6 pb-[240px] pt-4'">
            <EroScriptsHidden @close="showHidden = false" />
          </div>

          <div v-else :class="compact ? 'px-4 pb-8 pt-3' : 'px-6 pb-[240px] pt-4'">
            <EroScriptsFilters v-if="showFilters" :f="topicFilters" :show-count="!onAll" :mode="listMode" :fetch-post="fetchPost" :signed-in="signedIn" class="mb-4" @apply-mode="applyMode" />
            <!-- Error -->
            <Transition name="t-collapse">
              <div v-if="error">
                <div class="min-h-0 overflow-hidden">
                  <div class="mb-4 px-3 py-2 border border-danger/25 rounded-[var(--radius-md)] bg-danger/8 flex gap-3 items-center">
                    <span class="i-carbon-warning-filled text-danger shrink-0" />
                    <span class="text-[12.5px] text-fg flex-1">{{ error }}</span>
                    <UiButton v-if="!signedIn || needsSession" size="xs" icon="i-carbon-key" @click="openCookie">
                      {{ signedIn ? 'Sign in again' : 'Sign in' }}
                    </UiButton>
                    <UiButton v-if="routesHint" size="xs" variant="ghost" icon="i-carbon-network-3" @click="openNetworkSettings">
                      Network settings
                    </UiButton>
                    <UiButton size="xs" variant="ghost" @click="reload">
                      Retry
                    </UiButton>
                    <UiIconButton icon="i-carbon-close" label="Dismiss" size="xs" @click="error = null" />
                  </div>
                </div>
              </div>
            </Transition>

            <!-- What the list is waiting for: said from the start, with Cancel and Retry once slow -->
            <EroScriptsWaiting
              v-if="listWait && !listWait.paging"
              :label="listWait.label"
              :since="listWait.since"
              :route="forumRoute"
              class="mb-4"
              @cancel="listWait.cancel()"
              @retry="listWait.retry()"
            />

            <!-- First load -->
            <div v-if="busy && !items.length" :class="viewMode === 'grid' ? 'es-grid' : 'flex flex-col gap-2'" :style="viewMode === 'grid' ? gridStyle : undefined">
              <template v-for="i in 12" :key="i">
                <div v-if="viewMode === 'grid'" class="flex flex-col gap-2">
                  <div class="skeleton rounded-[var(--radius-lg)] aspect-video" />
                  <div class="skeleton rounded h-3.5 w-4/5" />
                  <div class="skeleton rounded h-3 w-2/5" />
                </div>
                <div v-else class="skeleton rounded-[var(--radius-md)] h-16" />
              </template>
            </div>

            <UiEmpty
              v-else-if="creator && byCreator.state.q && !unfiltered.length"
              icon="i-carbon-user"
              :title="`No script posts by ${creator}`"
              description="The forum's search found no topics they started in the scripts categories."
            >
              <UiButton icon="i-carbon-arrow-left" @click="leaveCreator">
                Back
              </UiButton>
            </UiEmpty>
            <UiEmpty
              v-else-if="!creator && searching && searchedFor && !unfiltered.length && !searchLoading"
              icon="i-carbon-search"
              :title="`Nothing for “${searchedFor}”`"
              description="Try fewer words, or the performer or studio name on its own."
            />
            <UiEmpty
              v-else-if="onSaved && !unfiltered.length && !bookmarks.loading"
              icon="i-carbon-star"
              title="Nothing saved yet"
              :description="signedIn
                ? 'Star a post to keep it here: open it later to stream the video again, or download it with its scripts. Posts you bookmark on the forum show here too.'
                : 'Star a post to keep it here: open it later to stream the video again, or download it with its scripts.'"
            />
            <UiEmpty
              v-else-if="onDownloaded && !unfiltered.length"
              icon="i-carbon-download"
              title="Nothing downloaded yet"
              description="Download a post's scripts and it will be listed here."
            />
            <UiEmpty
              v-else-if="onAll && !unfiltered.length"
              icon="i-carbon-data-base"
              :title="allItems.length ? 'No topic in the index matches' : 'Nothing indexed yet'"
              :description="allItems.length ? 'Every indexed topic that matches the words is hidden or in a category that is turned off.' : query.trim() ? 'No indexed topic has all of these words in its title, creator or tags. Press Load older topics to read further back.' : 'All topics lists what your index knows. Browse Recent or Top, or press Load older topics above, to fill it.'"
            />
            <UiEmpty
              v-else-if="!creator && !busy && !unfiltered.length && !error && !searching"
              icon="i-carbon-document-blank"
              title="No scripts here"
              :description="selectedTags.length > 1
                ? `No post under ${sort} has all of these tags: ${selectedTags.map(t => t.name).join(', ')}.`
                : selectedTags.length ? `Nothing tagged ${selectedTags[0].name} under ${sort}.` : listed.length ? 'Every post in this list is hidden or in a category that is turned off.' : 'The forum returned an empty list.'"
            >
              <UiButton v-if="selectedTags.length" @click="clearTags">
                {{ selectedTags.length > 1 ? 'Clear the tags' : 'Clear the tag' }}
              </UiButton>
            </UiEmpty>

            <UiEmpty
              v-else-if="!showFilters && !busy && unfiltered.length && !items.length"
              icon="i-carbon-filter"
              title="Nothing matches"
              :description="topicFilters.reason.value"
            >
              <UiButton @click="topicFilters.clear()">
                Clear filters
              </UiButton>
            </UiEmpty>

            <!-- Grid -->
            <div v-else-if="viewMode === 'grid'" class="es-grid" :style="gridStyle" data-testid="es-grid">
              <button
                v-for="t in items"
                :key="t.id"
                type="button"
                :data-topic-id="t.id"
                class="group text-left focusable rounded-[var(--radius-lg)] flex flex-col gap-2"
                @click="openDetail(t)"
              >
                <div
                  class="rounded-[var(--radius-lg)] bg-surface-800 w-full aspect-video ring-1 transition-[box-shadow,transform] relative overflow-hidden duration-200 group-hover:shadow-[var(--shadow-lg)] group-hover:-translate-y-0.5"
                  :class="openTopic?.id === t.id ? 'ring-2 ring-accent' : 'ring-edge'"
                >
                  <img
                    v-if="t.image_url && !brokenCovers.has(t.id)"
                    :src="t.image_url"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    class="h-full w-full transition-transform object-cover duration-500 group-hover:scale-[1.03]"
                    @error="brokenCovers.add(t.id)"
                  >
                  <div v-else class="text-fg-faint center h-full w-full">
                    <span class="i-carbon-chart-line text-[28px]" />
                  </div>
                  <span
                    v-if="!onSaved"
                    v-tip="'Hide this post'"
                    role="button"
                    tabindex="0"
                    aria-label="Hide this post"
                    class="text-white rounded-full bg-black/55 opacity-0 center h-7 w-7 transition-opacity right-1.5 top-10 absolute hover:bg-black/75 focus-visible:opacity-100 group-hover:opacity-100"
                    @click.stop="hide(t)"
                    @keydown.enter.stop.prevent="hide(t)"
                  >
                    <span class="i-carbon-view-off text-[14px]" />
                  </span>
                  <EroScriptsBadges
                    :is-new="isNew(t)"
                    :updated="updatedWhy(t.id)"
                    :hidden="isHidden(t)"
                    :saved="isWished(t.id)"
                    :forum="onSaved && forumBookmarkIds.has(t.id)"
                    :downloaded="isDownloaded(t.id)"
                    :in-library="!!inLibrary(t.id)"
                    solid
                    class="max-w-[calc(100%-3.5rem)] left-1.5 top-1.5 absolute"
                  />
                  <span
                    v-tip="isSaved(t.id) ? 'Saved · click to unsave' : 'Save for later'"
                    role="button"
                    tabindex="0"
                    :aria-label="isSaved(t.id) ? 'Unsave' : 'Save for later'"
                    :aria-pressed="isSaved(t.id)"
                    class="text-white rounded-full bg-black/55 center h-7 w-7 transition-opacity right-1.5 top-1.5 absolute hover:bg-black/75"
                    :class="isSaved(t.id) ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'"
                    @click.stop="toggleSave(t)"
                    @keydown.enter.stop.prevent="toggleSave(t)"
                  >
                    <span :class="isSaved(t.id) ? 'i-carbon-star-filled text-warn' : 'i-carbon-star'" class="text-[14px]" />
                  </span>
                  <div class="text-[11px] text-white px-2 py-1.5 bg-[linear-gradient(to_top,rgba(0,0,0,0.7),transparent)] opacity-0 flex gap-2.5 transition-opacity bottom-0 left-0 right-0 absolute focus-within:opacity-100 group-hover:opacity-100">
                    <EroScriptsLikeButton
                      v-if="t.like_count != null"
                      nested
                      :liked="!!likeOf(t)?.liked"
                      :count="likeCount(t)"
                      :blocked="likes.blocked()"
                      @like="onLike(t)"
                    >
                      {{ fmtNum(likeCount(t)) }}
                    </EroScriptsLikeButton>
                    <span v-if="t.views != null" class="flex gap-1 items-center"><span class="i-carbon-view" />{{ fmtNum(t.views) }}</span>
                  </div>
                </div>
                <div class="px-0.5 flex flex-col gap-1 min-w-0">
                  <p class="text-[13px] text-fg leading-snug font-medium line-clamp-2">
                    {{ t.title }}
                  </p>
                  <p class="text-[11.5px] text-fg-faint flex gap-1.5 min-w-0 items-center">
                    <template v-if="t.creator && t.creator !== creator">
                      <span
                        v-tip="`Script posts by ${t.creator}`"
                        role="button"
                        tabindex="0"
                        class="shrink-0 max-w-[50%] truncate hover:text-fg hover:underline"
                        @click.stop="showCreator(t.creator)"
                        @keydown.enter.stop.prevent="showCreator(t.creator)"
                      >{{ t.creator }}</span>
                      <span aria-hidden="true">·</span>
                    </template>
                    <span class="shrink-0">{{ fmtDate(t.created_at) }}</span>
                    <span v-if="t.tags?.length" class="truncate">· {{ t.tags.slice(0, 3).map(tagName).join(', ') }}</span>
                  </p>
                </div>
              </button>
            </div>

            <!-- List -->
            <div v-else class="flex flex-col gap-0.5">
              <button
                v-for="t in items"
                :key="t.id"
                type="button"
                :data-topic-id="t.id"
                class="group p-2 text-left focusable rounded-[var(--radius-md)] flex gap-3 transition-colors items-center"
                :class="openTopic?.id === t.id ? 'bg-accent-soft' : 'hover:bg-fg/4'"
                @click="openDetail(t)"
              >
                <div class="rounded-[var(--radius-sm)] bg-surface-800 shrink-0 h-[54px] w-24 overflow-hidden">
                  <img
                    v-if="t.image_url && !brokenCovers.has(t.id)"
                    :src="t.image_url"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    class="h-full w-full object-cover"
                    @error="brokenCovers.add(t.id)"
                  >
                  <div v-else class="text-fg-faint center h-full w-full">
                    <span class="i-carbon-chart-line text-[18px]" />
                  </div>
                </div>
                <div class="flex flex-1 flex-col gap-1 min-w-0">
                  <p class="text-[13px] text-fg font-medium flex gap-1.5 min-w-0 items-center">
                    <EroScriptsBadges
                      :is-new="isNew(t)"
                      :updated="updatedWhy(t.id)"
                      :hidden="isHidden(t)"
                      :saved="isWished(t.id)"
                      :forum="onSaved && forumBookmarkIds.has(t.id)"
                      :downloaded="isDownloaded(t.id)"
                      :in-library="!!inLibrary(t.id)"
                      class="shrink-0"
                    />
                    <span class="truncate">{{ t.title }}</span>
                  </p>
                  <div class="text-[11.5px] text-fg-faint flex gap-3 items-center overflow-hidden">
                    <span
                      v-if="t.creator && t.creator !== creator"
                      v-tip="`Script posts by ${t.creator}`"
                      role="button"
                      tabindex="0"
                      class="shrink-0 max-w-[40%] truncate hover:text-fg hover:underline"
                      @click.stop="showCreator(t.creator)"
                      @keydown.enter.stop.prevent="showCreator(t.creator)"
                    >{{ t.creator }}</span>
                    <span class="shrink-0">{{ fmtDate(t.created_at) }}</span>
                    <EroScriptsLikeButton
                      v-if="t.like_count != null"
                      nested
                      :liked="!!likeOf(t)?.liked"
                      :count="likeCount(t)"
                      :blocked="likes.blocked()"
                      @like="onLike(t)"
                    >
                      {{ fmtNum(likeCount(t)) }}
                    </EroScriptsLikeButton>
                    <span v-if="t.views != null" class="flex gap-1 items-center"><span class="i-carbon-view" />{{ fmtNum(t.views) }}</span>
                    <span class="flex gap-1 min-w-0">
                      <UiBadge v-for="tag in (t.tags ?? []).slice(0, 4)" :key="tagName(tag)" size="xs">{{ tagName(tag) }}</UiBadge>
                    </span>
                  </div>
                </div>
                <span
                  v-tip="isSaved(t.id) ? 'Saved · click to unsave' : 'Save for later'"
                  role="button"
                  tabindex="0"
                  :aria-label="isSaved(t.id) ? 'Unsave' : 'Save for later'"
                  :aria-pressed="isSaved(t.id)"
                  class="rounded-full center shrink-0 h-7 w-7 transition-opacity hover:bg-fg/8"
                  :class="isSaved(t.id) ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'"
                  @click.stop="toggleSave(t)"
                  @keydown.enter.stop.prevent="toggleSave(t)"
                >
                  <span :class="isSaved(t.id) ? 'i-carbon-star-filled text-warn' : 'i-carbon-star text-fg-muted'" class="text-[14px]" />
                </span>
                <span
                  v-if="!onSaved"
                  v-tip="'Hide this post'"
                  role="button"
                  tabindex="0"
                  aria-label="Hide this post"
                  class="rounded-full opacity-0 center shrink-0 h-7 w-7 transition-opacity hover:bg-fg/8 focus-visible:opacity-100 group-hover:opacity-100"
                  @click.stop="hide(t)"
                  @keydown.enter.stop.prevent="hide(t)"
                >
                  <span class="i-carbon-view-off text-[14px] text-fg-muted" />
                </span>
                <span class="i-carbon-chevron-right text-fg-faint shrink-0 transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>

            <!-- The forum's bookmarks, under Saved -->
            <div v-if="onSaved && signedIn && (bookmarks.loading || bookmarks.failed || forumBookmarks.length)" class="py-5 flex gap-2 items-center justify-center">
              <template v-if="bookmarks.loading">
                <UiSpinner :size="14" class="text-accent-300" />
                <span class="hint">Loading your bookmarks from the forum</span>
              </template>
              <template v-else-if="bookmarks.failed">
                <span class="hint">{{ bookmarks.failed }}</span>
                <UiButton size="xs" variant="ghost" @click="loadBookmarks">
                  Retry
                </UiButton>
              </template>
              <span v-else class="hint text-center">
                Posts marked Forum are your bookmarks on EroScripts. Sync saves them here.
              </span>
            </div>

            <!-- Stars mirrored as forum bookmarks -->
            <div v-if="onSaved && signedIn" class="px-4 pb-5 flex flex-col gap-2 items-center">
              <div v-if="askPush" class="flex flex-wrap gap-2 items-center justify-center" role="group" aria-label="Bookmark your starred posts on the forum">
                <span class="hint">Also bookmark your {{ wishlistUnpushed }} starred {{ wishlistUnpushed === 1 ? 'post' : 'posts' }} on the forum?</span>
                <UiButton size="xs" :disabled="wishlistSyncing" @click="pushStars">
                  Bookmark them
                </UiButton>
                <UiButton size="xs" variant="ghost" @click="declinePush">
                  No, keep them here
                </UiButton>
              </div>
              <div class="flex gap-2 items-center justify-center">
                <span class="hint" role="status">
                  {{ wishlistSyncing ? 'Syncing with the forum' : wishlistPending ? `${wishlistPending} ${wishlistPending === 1 ? 'change' : 'changes'} waiting for the forum` : 'Nothing waiting for the forum' }}
                </span>
                <UiButton size="xs" variant="ghost" :disabled="wishlistSyncing || bookmarks.loading" @click="syncWishlist">
                  Sync
                </UiButton>
              </div>
            </div>

            <!-- Paging -->
            <div v-if="(creator || searching || sort !== 'saved') && listed.length" ref="sentinel" class="py-6 flex justify-center">
              <EroScriptsWaiting
                v-if="listWait?.paging"
                compact
                :label="listWait.label"
                :since="listWait.since"
                :route="forumRoute"
                @cancel="listWait.cancel()"
                @retry="listWait.retry()"
              />
              <UiSpinner v-else-if="busy" :size="18" class="text-accent-300" />
              <UiButton v-else-if="canLoadMore" variant="ghost" @click="loadMore">
                Load more
              </UiButton>
              <span v-else class="hint">That is everything</span>
            </div>
          </div>
        </div>

        <!-- Detail sheet -->
        <Transition name="t-slide-right">
          <aside v-if="openTopic" class="bg-surface-900 flex shrink-0 flex-col" :class="compact ? 'absolute inset-0 z-30' : 'border-l border-edge w-[420px]'">
            <div class="pr-2 border-b border-edge flex shrink-0 gap-2 h-11 items-center" :class="compact ? 'pl-1' : 'pl-4'">
              <UiButton v-if="compact" size="sm" variant="ghost" icon="i-carbon-arrow-left" @click="closeTopic">
                Back
              </UiButton>
              <template v-else>
                <UiIconButton v-if="trail.length" icon="i-carbon-arrow-left" label="Back to the post before" size="sm" class="-ml-2" @click="closeTopic" />
                <span class="eyebrow flex-1">Script</span>
              </template>
              <span v-if="compact" class="flex-1" />
              <UiIconButton
                :icon="isSaved(openTopic.id) ? 'i-carbon-star-filled' : 'i-carbon-star'"
                :label="isSaved(openTopic.id) ? 'Saved · click to unsave' : 'Save for later'"
                :class="isSaved(openTopic.id) ? 'text-warn' : ''"
                size="sm"
                @click="toggleSave(openTopic)"
              />
              <UiIconButton icon="i-carbon-link" label="Copy the post's link" size="sm" data-testid="copy-post-link" @click="copyText(postUrl(openTopic))" />
              <UiIconButton icon="i-carbon-launch" label="Open the post" size="sm" @click="openExternal(postUrl(openTopic))" />
              <UiIconButton v-if="!compact" icon="i-carbon-close" label="Close" kbd="Esc" size="sm" @click="closeAllTopics" />
            </div>

            <div :key="openTopic.id" ref="postScroll" class="p-4 scroll-y flex flex-1 flex-col gap-5 animate-fade-in" :class="compact ? 'pb-8' : 'pb-[240px]'">
              <!-- Cover and title -->
              <div class="flex flex-col gap-3">
                <div v-if="openTopic.image_url && !brokenCovers.has(openTopic.id)" class="rounded-[var(--radius-lg)] bg-surface-800 aspect-video ring-1 ring-edge overflow-hidden">
                  <img :src="openTopic.image_url" alt="" class="h-full w-full object-cover" @error="brokenCovers.add(openTopic.id)">
                </div>
                <h2 class="text-[16px] text-fg leading-snug tracking-[-0.01em] font-semibold">
                  {{ openTopic.title }}
                </h2>
                <div class="text-[12px] text-fg-muted flex flex-wrap gap-x-4 gap-y-1 items-center">
                  <UiBadge v-if="inLibrary(openTopic.id)" v-tip="'In your library'" tone="ok" size="xs" icon="i-carbon-video-chat">
                    In library
                  </UiBadge>
                  <UiBadge v-else-if="isDownloaded(openTopic.id)" v-tip="'You downloaded this post'" size="xs" icon="i-carbon-checkmark-filled">
                    Downloaded
                  </UiBadge>
                  <button
                    v-if="openTopic.creator"
                    v-tip="`Script posts by ${openTopic.creator}`"
                    type="button"
                    class="flex gap-1.5 min-w-0 items-center hover:text-fg"
                    @click="showCreator(openTopic.creator)"
                  >
                    <span class="i-carbon-user shrink-0" /><span class="truncate hover:underline">{{ openTopic.creator }}</span>
                  </button>
                  <span class="flex gap-1.5 items-center"><span class="i-carbon-calendar" />{{ fmtDate(openTopic.created_at) }}</span>
                  <EroScriptsLikeButton
                    v-if="openTopic.like_count != null"
                    :liked="!!likeOf(openTopic)?.liked"
                    :count="likeCount(openTopic)"
                    :blocked="likes.blocked()"
                    @like="onLike(openTopic)"
                  >
                    {{ fmtNum(likeCount(openTopic)) }}
                  </EroScriptsLikeButton>
                  <span v-if="openTopic.views != null" class="flex gap-1.5 items-center"><span class="i-carbon-view" />{{ fmtNum(openTopic.views) }}</span>
                </div>
                <div v-if="openTopic.tags?.length" class="flex flex-wrap gap-1">
                  <UiBadge v-for="tag in openTopic.tags" :key="tagName(tag)" size="xs">
                    {{ tagName(tag) }}
                  </UiBadge>
                </div>
              </div>

              <!-- The videos of the library that came from this post -->
              <section v-if="inLibrary(openTopic.id)" class="flex flex-col gap-2">
                <h3 class="eyebrow">
                  In your library
                </h3>
                <div class="flex flex-col gap-1">
                  <div v-for="v in inLibrary(openTopic.id)" :key="v.path || v.name" class="pl-2 pr-1 well flex gap-2 h-10 items-center">
                    <span class="i-carbon-video-chat text-ok shrink-0" />
                    <span v-tip="v.name" class="text-[12px] text-fg flex-1 truncate">{{ v.basename }}</span>
                    <UiIconButton icon="i-carbon-play-filled-alt" label="Play" size="sm" @click="playFromLibrary(v)" />
                    <UiIconButton icon="i-carbon-search-locate" label="Show in library" size="sm" @click="showInLibrary(v.name)" />
                  </div>
                </div>
              </section>

              <!-- Loading the post: said from the start, with Cancel and Retry once slow -->
              <div v-if="openTopic.loading" class="flex flex-col gap-2">
                <EroScriptsWaiting
                  label="Loading the post…"
                  :since="openTopic.loadingSince ?? 0"
                  :route="openTopic.route ?? forumRoute"
                  @cancel="cancelDetail(openTopic)"
                  @retry="loadDetail(openTopic, { force: true })"
                />
                <div class="skeleton rounded-[var(--radius-md)] h-10" />
                <div class="skeleton rounded-[var(--radius-md)] h-20" />
                <div class="skeleton rounded-[var(--radius-md)] h-9" />
                <div class="skeleton rounded-[var(--radius-md)] h-9" />
              </div>

              <!-- The post did not load -->
              <UiEmpty v-else-if="openTopic.funscriptUrls === undefined" size="sm" icon="i-carbon-warning-alt" title="Could not load this post" :description="openTopic.failed ?? 'The post has not loaded.'">
                <UiButton size="sm" icon="i-carbon-renew" @click="loadDetail(openTopic, { force: true })">
                  Retry
                </UiButton>
                <UiButton v-if="routesHint" size="sm" variant="ghost" icon="i-carbon-network-3" @click="openNetworkSettings">
                  Network settings
                </UiButton>
                <UiButton size="sm" variant="ghost" icon-right="i-carbon-launch" @click="openExternal(postUrl(openTopic))">
                  Open the post
                </UiButton>
              </UiEmpty>

              <template v-else>
                <!-- Primary action -->
                <div class="flex flex-col gap-2">
                  <template v-if="job?.topicId === openTopic.id">
                    <div class="text-[12.5px] text-fg flex gap-2 items-center">
                      <UiSpinner :size="13" class="text-accent-300" />
                      {{ job.step }}
                    </div>
                    <UiProgress :value="job.total ? job.done / job.total : undefined" />
                  </template>
                  <template v-else-if="primarySource">
                    <UiButton
                      variant="primary"
                      size="lg"
                      block
                      icon="i-carbon-play-filled-alt"
                      :disabled="!!job"
                      @click="play(openTopic, primarySource, true)"
                    >
                      {{ primaryScripts ? `Play with ${primaryScripts} script${primaryScripts === 1 ? '' : 's'}` : 'Play video' }}
                    </UiButton>
                    <p class="hint text-center">
                      from {{ primarySource.title || primarySource.host.label }}<template v-if="primarySource.from">
                        , posted in a reply
                      </template>
                    </p>
                  </template>
                  <p v-else-if="openTopic.funscriptUrls.length" class="hint">
                    No streamable video in this post — save the scripts and play the video from your library, or
                    load them onto whatever is playing.
                  </p>
                </div>

                <!-- Video sources -->
                <section v-if="openTopic.videoLinks?.length" class="flex flex-col gap-2">
                  <h3 class="eyebrow">
                    Video sources
                  </h3>
                  <template v-for="(vl, vi) in openTopic.videoLinks" :key="vl.originalUrl">
                    <h4 v-if="vl.from && !openTopic.videoLinks[vi - 1]?.from" class="eyebrow mt-2 flex gap-1.5 items-center">
                      <span class="i-carbon-chat" />
                      From the replies
                    </h4>
                    <div class="card overflow-hidden">
                      <div class="p-2.5 flex gap-2.5 items-center">
                        <div class="text-fg-muted rounded-[var(--radius-md)] bg-surface-800 center shrink-0 h-8 w-8">
                          <span :class="vl.host.icon" class="text-[16px]" />
                        </div>
                        <div class="flex flex-1 flex-col min-w-0">
                          <span class="flex gap-1.5 min-w-0 items-center">
                            <span class="text-[12.5px] text-fg font-medium truncate">{{ vl.title || vl.host.label }}</span>
                            <UiBadge v-if="quotasByLabel.get(vl.host.label)" v-tip="quotaTip(quotasByLabel.get(vl.host.label)!)" tone="warn" size="xs" data-testid="es-link-quota">{{ vl.host.label }} quota</UiBadge>
                          </span>
                          <span v-if="vl.title || vl.items.length > 1 || vl.from || chosenSize(vl) || routeWorthShowing(vl.route)" class="text-[11px] text-fg-faint truncate">
                            {{ vl.host.label }}<template v-if="vl.items.length > 1"> · {{ vl.items.length }} videos</template><template v-else-if="chosenSize(vl)"> · <span class="num" data-testid="es-link-size">{{ fmtSize(chosenSize(vl)!) }}</span></template><template v-if="vl.from"> · {{ vl.from.user }}, reply #{{ vl.from.post }}</template><template v-if="routeWorthShowing(vl.route)"> · via {{ routeLabel(vl.route) }}</template>
                          </span>
                          <span v-if="vl.state === 'ready' && noScriptHere(openTopic, vl)" class="text-[11px] text-warn flex flex-wrap gap-x-1.5 items-center" data-testid="es-link-no-script">
                            No script of the post's for this video: its name is not like the scripts'.
                            <button type="button" class="focusable underline" @click="vl.forceScripts = true">Use the post's script</button>
                          </span>
                        </div>
                        <UiBadge v-if="vl.state === 'ready'" tone="ok" size="xs" dot>
                          Streams
                        </UiBadge>
                        <UiBadge v-else-if="vl.state === 'resolving'" tone="info" size="xs">
                          <UiSpinner :size="9" /> Resolving
                        </UiBadge>
                        <UiBadge v-else-if="vl.state === 'needs-ytdlp'" size="xs" icon="i-carbon-download">
                          Needs yt-dlp
                        </UiBadge>
                        <UiBadge v-else-if="vl.state === 'error'" :tone="FAILURE_BADGES[vl.failure ?? 'error'].tone" size="xs" :data-failure="vl.failure ?? 'error'">
                          {{ FAILURE_BADGES[vl.failure ?? 'error'].text }}
                        </UiBadge>
                      </div>
                      <p v-if="vl.state === 'error'" class="text-[11.5px] px-2.5 pb-2 -mt-1" :class="FAILURE_BADGES[vl.failure ?? 'error'].tone === 'warn' ? 'text-warn' : 'text-danger'">
                        {{ linkErrorText(vl) }}
                      </p>
                      <p v-else-if="vl.state === 'needs-ytdlp'" class="hint px-2.5 pb-2 -mt-1">
                        {{ vl.host.label }} streams through yt-dlp, a free open-source downloader. playhound can fetch the official release (about 20 MB) and keep it up to date.
                      </p>

                      <!-- A folder: pick which video -->
                      <p v-if="vl.items.length > 1 && vl.picked" class="hint px-2.5 pb-1.5 flex gap-1.5 items-center -mt-1">
                        <span class="i-carbon-magic-wand text-accent-300 shrink-0" />
                        Picked the video named like the scripts
                      </p>
                      <div v-if="vl.items.length > 1" class="px-1.5 pb-1.5 flex flex-col gap-0.5 max-h-48 overflow-y-auto">
                        <button
                          v-for="(it, i) in vl.items"
                          :key="i"
                          v-scroll-in-list="vl.picked && vl.item === i"
                          type="button"
                          class="text-[11.5px] px-2 text-left focusable rounded-[var(--radius-sm)] flex gap-2 h-7 transition-colors items-center"
                          :class="vl.item === i ? 'bg-accent-soft text-fg' : 'text-fg-muted hover:bg-fg/5 hover:text-fg'"
                          @click="chooseItem(vl, i)"
                        >
                          <span class="i-carbon-video shrink-0" />
                          <span v-tip="it.title" class="flex-1 truncate">{{ it.title }}</span>
                          <span v-if="it.size" class="num shrink-0">{{ fmtSize(it.size) }}</span>
                          <span v-if="vl.item === i" class="i-carbon-checkmark text-accent-300 shrink-0" />
                        </button>
                      </div>

                      <!-- Qualities -->
                      <div v-if="(vl.items[vl.item]?.sources.length ?? 0) > 1" class="px-2.5 pb-2 flex flex-wrap gap-1">
                        <button
                          v-for="(src, i) in vl.items[vl.item].sources"
                          :key="i"
                          type="button"
                          class="text-[11px] font-mono px-1.5 focusable rounded-[var(--radius-xs)] h-5 transition-colors"
                          :class="vl.source === i ? 'bg-accent-soft text-fg' : 'bg-fg/6 text-fg-muted hover:text-fg hover:bg-fg/10'"
                          @click="vl.source = i"
                        >
                          {{ src.label }}
                        </button>
                      </div>

                      <div class="px-2.5 py-2 border-t border-edge flex flex-wrap gap-1.5 items-center">
                        <UiButton v-if="vl.state === 'idle' || vl.state === 'error'" size="xs" icon="i-carbon-flash" @click="retryLink(vl)">
                          {{ vl.state === 'error' ? 'Retry' : 'Resolve' }}
                        </UiButton>
                        <UiButton v-if="vl.state === 'needs-ytdlp'" size="xs" icon="i-carbon-download" :loading="!!ytdlp?.installing" @click="getYtdlp(vl)">
                          Get yt-dlp
                        </UiButton>
                        <UiButton v-if="vl.state === 'ready'" size="xs" icon="i-carbon-play" :disabled="!!job" @click="play(openTopic, vl, false)">
                          Play
                        </UiButton>
                        <UiButton
                          v-if="vl.state === 'ready' && openTopic.funscriptUrls.length"
                          v-tip="scriptsFor(openTopic, vl).map(c => c.entry.filename).join(' · ')"
                          size="xs"
                          variant="subtle"
                          icon="i-carbon-play-filled-alt"
                          :disabled="!!job"
                          @click="play(openTopic, vl, true)"
                        >
                          Play + scripts
                        </UiButton>
                        <UiButton
                          v-if="vl.state === 'ready'"
                          v-tip="dlTip(openTopic, vl)"
                          size="xs"
                          variant="ghost"
                          icon="i-carbon-download"
                          :disabled="dlActive(vl) || cannotSave(chosenSource(vl))"
                          @click="download(openTopic, vl)"
                        >
                          {{ scriptsFor(openTopic, vl).length ? 'Download + scripts' : 'Download' }}
                        </UiButton>
                        <UiButton size="xs" variant="ghost" icon-right="i-carbon-launch" class="ml-auto" @click="openExternal(vl.originalUrl)">
                          Open
                        </UiButton>
                      </div>

                      <!-- Saving -->
                      <div v-if="dlJob(vl) && dlJob(vl)!.phase !== 'done'" class="px-2.5 py-2 border-t border-edge flex flex-col gap-1.5">
                        <div class="text-[11.5px] flex gap-2 items-center">
                          <span class="flex-1 truncate" :class="dlJob(vl)!.phase === 'error' ? 'text-danger' : dlJob(vl)!.waitUntil ? 'text-warn' : 'text-fg-muted'" data-testid="es-saving-text">
                            <template v-if="dlJob(vl)!.phase === 'queued' && dlJob(vl)!.waitUntil">
                              <UiBadge tone="warn" size="xs" class="mr-1">{{ dlJob(vl)!.waitFor ?? vl.host.label }} quota</UiBadge>Waiting for the quota: tries again at {{ new Date(dlJob(vl)!.waitUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }}
                            </template>
                            <template v-else-if="dlJob(vl)!.phase === 'queued'">Waiting its turn on the Downloads page<template v-if="dlJob(vl)!.queuePosition"> · {{ dlJob(vl)!.queuePosition }} in line</template></template>
                            <template v-else-if="dlJob(vl)!.phase === 'paused'">Paused<template v-if="dlJob(vl)!.received"> at <span class="num">{{ fmtSize(dlJob(vl)!.received) }}</span></template>: Resume goes on from there</template>
                            <template v-else-if="dlJob(vl)!.phase === 'scripts'">Fetching the scripts…</template>
                            <template v-else-if="dlJob(vl)!.packaging">
                              Putting the stream together · <span class="num">{{ fmtSize(dlJob(vl)!.received) }}</span>
                            </template>
                            <template v-else-if="dlJob(vl)!.phase === 'video'">
                              Saving to {{ dlJob(vl)!.folder }} · <span class="num">{{ fmtSize(dlJob(vl)!.received) }}<template v-if="dlJob(vl)!.total"> of {{ fmtSize(dlJob(vl)!.total!) }}</template></span>
                            </template>
                            <template v-else-if="dlJob(vl)!.phase === 'error'">{{ dlJob(vl)!.error }}</template>
                          </span>
                          <UiButton v-if="dlActive(vl)" size="xs" variant="ghost" @click="dlJob(vl)!.cancel()">
                            Cancel
                          </UiButton>
                          <template v-else>
                            <!-- Paused, or failed with what came kept: go on from there; else start it again. -->
                            <UiButton v-if="dlJob(vl)!.phase === 'paused' || dlJob(vl)!.resumable" size="xs" variant="ghost" icon="i-carbon-play" @click="resumeDownload(dlKey(vl))">
                              Resume
                            </UiButton>
                            <UiButton v-else size="xs" variant="ghost" icon="i-carbon-renew" @click="retryDownload(dlKey(vl))">
                              Retry
                            </UiButton>
                            <UiIconButton icon="i-carbon-close" label="Dismiss" size="xs" @click="dismissDownload(dlKey(vl))" />
                          </template>
                        </div>
                        <UiProgress v-if="dlActive(vl)" :value="dlJob(vl)!.phase === 'video' && dlJob(vl)!.total ? dlJob(vl)!.received / dlJob(vl)!.total! : undefined" />
                      </div>
                    </div>
                  </template>
                </section>

                <!-- Scripts -->
                <section class="flex flex-col gap-2">
                  <h3 class="eyebrow">
                    Scripts <span v-if="openTopic.funscriptUrls.length" class="text-fg-faint num">· {{ openTopic.funscriptUrls.length }}</span>
                  </h3>
                  <p v-if="!openTopic.funscriptUrls.length" class="hint">
                    No direct .funscript links in this post. Some authors link a download page instead —
                    <button type="button" class="text-accent-300 hover:underline" @click="openExternal(postUrl(openTopic))">
                      open the post
                    </button>.
                  </p>
                  <TransitionGroup v-else name="t-list" tag="div" class="flex flex-col gap-1 relative">
                    <div
                      v-for="entry in openTopic.funscriptUrls"
                      :key="entry.url"
                      class="pl-2 pr-1 well flex gap-2 h-10 items-center"
                    >
                      <span v-if="entry.axis === ''" class="center w-14"><UiSpinner :size="12" class="text-fg-faint" /></span>
                      <span v-else-if="entry.axis" v-tip="axisLabel(entry.axis)" class="center w-14">
                        <UiBadge tone="accent" size="xs" class="num">{{ entry.axis }}</UiBadge>
                      </span>
                      <UiButton v-else size="xs" variant="ghost" class="w-14" @click="entry.axisDetected = false; detectAxis(entry)">
                        Detect
                      </UiButton>
                      <span v-tip="entry.filename" class="text-[12px] text-fg flex-1 truncate">{{ entry.filename }}</span>
                      <UiSpinner v-if="saving.has(entry.url)" :size="13" class="text-fg-faint mx-2" />
                      <template v-else>
                        <UiIconButton
                          v-if="player.videoUrl"
                          icon="i-carbon-chart-line"
                          label="Use with the current video"
                          size="sm"
                          @click="useWithCurrent(entry)"
                        />
                        <UiIconButton icon="i-carbon-download" label="Save file" size="sm" @click="saveScript(entry)" />
                      </template>
                    </div>
                  </TransitionGroup>
                </section>

                <!-- Subtitles -->
                <section v-if="openTopic.subtitleUrls?.length" class="flex flex-col gap-2">
                  <h3 class="eyebrow">
                    Subtitles <span class="text-fg-faint num">· {{ openTopic.subtitleUrls.length }}</span>
                  </h3>
                  <p class="hint">
                    Saved beside the video when you download it, where the player finds them.
                  </p>
                  <div class="flex flex-col gap-1">
                    <div v-for="s in openTopic.subtitleUrls" :key="s.url" class="pl-2 pr-1 well flex gap-2 h-10 items-center">
                      <span class="i-carbon-closed-caption text-fg-faint shrink-0" />
                      <span v-tip="s.filename" class="text-[12px] text-fg flex-1 truncate">{{ s.filename }}</span>
                    </div>
                  </div>
                  <UiButton
                    v-if="isDownloaded(openTopic.id)"
                    size="sm"
                    variant="secondary"
                    icon="i-carbon-closed-caption"
                    class="self-start"
                    :loading="subsSaving"
                    @click="saveSubtitlesNow(openTopic)"
                  >
                    Save them beside the video you downloaded
                  </UiButton>
                </section>

                <!-- More like this -->
                <section v-if="openTopic.similar?.length" class="flex flex-col gap-2">
                  <h3 class="eyebrow">
                    {{ openTopic.similarIsForums ? 'Also on EroScripts' : 'More like this' }}
                  </h3>
                  <div class="gap-x-2.5 gap-y-3 grid grid-cols-2">
                    <button
                      v-for="s in openTopic.similar"
                      :key="s.id"
                      type="button"
                      class="group text-left focusable rounded-[var(--radius-md)] flex flex-col gap-1.5 min-w-0"
                      @click="openDetail(s, { fromPost: true })"
                    >
                      <div class="rounded-[var(--radius-md)] bg-surface-800 w-full aspect-video ring-1 ring-edge relative overflow-hidden">
                        <img
                          v-if="s.image_url && !brokenCovers.has(s.id)"
                          :src="s.image_url"
                          alt=""
                          loading="lazy"
                          class="h-full w-full transition-transform object-cover duration-500 group-hover:scale-[1.03]"
                          @error="brokenCovers.add(s.id)"
                        >
                        <div v-else class="text-fg-faint center h-full w-full">
                          <span class="i-carbon-chart-line text-[18px]" />
                        </div>
                        <EroScriptsBadges
                          :is-new="isNew(s)"
                          :updated="null"
                          :hidden="false"
                          :saved="false"
                          :forum="false"
                          :downloaded="false"
                          :in-library="!!inLibrary(s.id)"
                          solid
                          class="left-1 top-1 absolute"
                        />
                      </div>
                      <p class="text-[12px] text-fg leading-snug font-medium line-clamp-2 group-hover:text-accent-300">
                        {{ s.title }}
                      </p>
                      <p v-if="s.creator" class="text-[11px] text-fg-faint truncate">
                        {{ s.creator }}
                      </p>
                    </button>
                  </div>
                </section>
              </template>
            </div>
          </aside>
        </Transition>
      </div>
    </div>

    <!-- Session cookie -->
    <UiModal v-model:open="cookieOpen" title="EroScripts session" :subtitle="isAndroidApp ? 'Lets the app fetch posts and files as you.' : 'Lets the proxy fetch posts and files as you.'" icon="i-carbon-key" width="480px">
      <div class="flex flex-col gap-4">
        <div v-if="esApp" class="p-3 card flex flex-col gap-2.5">
          <div class="flex gap-3 items-center">
            <span class="rounded-[var(--radius-md)] center shrink-0 h-9 w-9" :class="appSignedIn ? 'bg-ok/12 text-ok' : 'bg-accent-soft text-accent-300'">
              <span :class="appSignedIn ? 'i-carbon-checkmark-outline' : 'i-carbon-login'" class="text-[18px]" />
            </span>
            <div class="flex flex-1 flex-col min-w-0">
              <span class="text-[13px] text-fg font-medium">{{ appSignedIn ? 'Signed in' : 'Sign in to EroScripts' }}</span>
              <span class="hint">{{ appSignedIn ? 'playhound has its own session, separate from your browser.' : isAndroidApp ? 'Opens the forum login page inside the app.' : 'Opens the forum login page in a window of the app.' }}</span>
            </div>
            <UiButton v-if="appSignedIn" size="sm" variant="ghost" @click="signOutHere">
              Sign out
            </UiButton>
            <UiButton v-else size="sm" variant="primary" icon="i-carbon-login" @click="signInHere">
              Sign in
            </UiButton>
          </div>
          <p v-if="!appSignedIn" class="hint">
            The app keeps a session of its own and refreshes it like a browser does, so it stays signed in and never
            logs your browser out. A pasted cookie is your browser's session, and the forum ends up logging one of
            the two out.
          </p>
        </div>
        <details v-if="esApp">
          <summary class="text-[12px] text-fg-muted cursor-pointer select-none hover:text-fg">
            Or paste a session cookie instead
          </summary>
          <div class="pt-3 flex flex-col gap-4">
            <ol class="text-[12.5px] text-fg-muted leading-relaxed flex flex-col gap-1.5">
              <li class="flex gap-2.5">
                <span class="text-[11px] text-accent-300 font-semibold rounded-full bg-accent-soft center shrink-0 h-5 w-5">1</span>
                <span>Open <button type="button" class="text-accent-300 hover:underline" @click="openExternal(BASE)">discuss.eroscripts.com</button> and log in.</span>
              </li>
              <li class="flex gap-2.5">
                <span class="text-[11px] text-accent-300 font-semibold rounded-full bg-accent-soft center shrink-0 h-5 w-5">2</span>
                <span>Press <UiKbd>F12</UiKbd> → Application → Cookies → <code class="text-[12px] font-mono">discuss.eroscripts.com</code>.</span>
              </li>
              <li class="flex gap-2.5">
                <span class="text-[11px] text-accent-300 font-semibold rounded-full bg-accent-soft center shrink-0 h-5 w-5">3</span>
                <span>Copy the value of <code class="text-[12px] font-mono">_t</code> and paste it here. The <code class="text-[12px] font-mono">_t=</code> prefix is optional.</span>
              </li>
            </ol>
            <UiInput v-model="cookieDraft" mono size="md" placeholder="Paste the _t value" :autofocus="!esApp" @enter="saveCookie" />
            <p class="hint">
              Stored {{ isAndroidApp ? 'in the app only' : 'on this computer only' }}. It can expire at any time, since the forum replaces it as your browser
              uses it; come back here when posts stop loading.
            </p>
          </div>
        </details>
        <template v-else>
          <ol class="text-[12.5px] text-fg-muted leading-relaxed flex flex-col gap-1.5">
            <li class="flex gap-2.5">
              <span class="text-[11px] text-accent-300 font-semibold rounded-full bg-accent-soft center shrink-0 h-5 w-5">1</span>
              <span>Open <button type="button" class="text-accent-300 hover:underline" @click="openExternal(BASE)">discuss.eroscripts.com</button> and log in.</span>
            </li>
            <li class="flex gap-2.5">
              <span class="text-[11px] text-accent-300 font-semibold rounded-full bg-accent-soft center shrink-0 h-5 w-5">2</span>
              <span>Press <UiKbd>F12</UiKbd> → Application → Cookies → <code class="text-[12px] font-mono">discuss.eroscripts.com</code>.</span>
            </li>
            <li class="flex gap-2.5">
              <span class="text-[11px] text-accent-300 font-semibold rounded-full bg-accent-soft center shrink-0 h-5 w-5">3</span>
              <span>Copy the value of <code class="text-[12px] font-mono">_t</code> and paste it here. The <code class="text-[12px] font-mono">_t=</code> prefix is optional.</span>
            </li>
          </ol>
          <UiInput v-model="cookieDraft" mono size="md" placeholder="Paste the _t value" :autofocus="!esApp" @enter="saveCookie" />
          <p class="hint">
            Stored {{ isAndroidApp ? 'in the app only' : 'on this computer only' }}. It can expire at any time, since the forum replaces it as your browser
            uses it; come back here when posts stop loading.
          </p>
        </template>
      </div>
      <template #footer>
        <UiButton v-if="sessionCookie" variant="ghost" class="mr-auto" @click="forgetCookie">
          Forget
        </UiButton>
        <UiButton variant="ghost" @click="cookieOpen = false">
          Cancel
        </UiButton>
        <UiButton variant="primary" :disabled="!cookieDraft.trim()" @click="saveCookie">
          Save cookie
        </UiButton>
      </template>
    </UiModal>
  </div>
</template>

<style scoped>
.es-scroll {
  will-change: scroll-position;
}
/* Keep the first page ready. Skip layout and paint for distant topics. Remember measured heights when
   scrolling back so wrapped titles keep their place. */
[data-topic-id]:nth-child(n + 61) {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 68px;
}
.es-grid > [data-topic-id] {
  contain-intrinsic-block-size: auto 240px;
}
.es-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 20px 16px;
}
</style>
