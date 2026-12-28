import type { VideoEntry } from './libraryStore'
import type { ToastOptions } from '~/composables/useToast'
import type { HeldAxis } from '~/plugins/api13'
import type { MenuEntry } from '~/plugins/libraryMenu'
import type { Access } from '~/plugins/manifest'
import type { Chord } from '~/plugins/shortcuts'
import type { SourceRelease } from '~/plugins/sources'
import type { AxisControl, AxisTarget, DirectControl, DirectEnd, ExternalPlayback, ExternalPlaybackOptions, FloatingDef, HttpHandler, LibraryMenuItemDef, LibraryScript, LibrarySourceDef, LibrarySourceHandle, LibraryVideo, LibraryVideoInfo, MediaHandle, MotionControl, MotionFilter, MotionReadout, MotionTakeOptions, MusicAnalysis, MusicScriptOptions, MusicStroke, OverlayDef, PageDef, PanelDef, PictureEffects, PictureRect, PlayerSnapshot, PluginContext, PluginManifest, PluginPermission, PluginStatus, ScriptNow, SettingField, StrokeProfile, WebViewOptions } from '~/plugins/types'
import type { ScriptFile } from '~/stores/scriptStore'
import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, markRaw, ref, shallowRef, watch } from 'vue'
import { useAnyDevice } from '~/composables/useAnyDevice'
import { useAutoDirector } from '~/composables/useAutoDirector'
import { heartReading, onHeartReading, supplyHeartRate } from '~/composables/useHeartRate'
import { generatorStroke } from '~/composables/useMotionEngine'
import { analyseActions, scriptAnalysisKey } from '~/composables/useScriptAnalysis'
import { analyseSoundtrack, soundtrackProgress } from '~/composables/useSoundtrack'
import { bindStageTransport } from '~/composables/useStageTransport'
import { proxiedStream } from '~/composables/useStreams'
import { addAxisListener, axisOutput, axisPosition } from '~/composables/useTCode'
import { toast } from '~/composables/useToast'
import { getBeatGrid, isPageBeatReady, onPageHit, pageBeingHeard } from '~/composables/useVideoBeat'
import { onAppearanceChange } from '~/lib/appearance'
import { AXIS_MAP, extractSuffix } from '~/lib/axisMap'
import { ANALYSIS_VERSION } from '~/lib/beatTrack'
import { desktop } from '~/lib/browserApi'
import { metaCredits } from '~/lib/chapterIndex'
import { directDrive, DirectPath, pathPointsOf } from '~/lib/directPath'
import { effectiveMeta } from '~/lib/entryInfo'
import { sampleEnvelope } from '~/lib/funscriptAnalysis'
import { parseFunscriptContent } from '~/lib/funscriptParser'
import { handleDb, pluginDb, summaryDb, videoMetaDb } from '~/lib/idb'
import { scriptLead } from '~/lib/latency'
import { soundTrackOf } from '~/lib/mediaSound'
import { musicScript } from '~/lib/musicScript'
import { KEYS } from '~/lib/persist'
import { pluginKey } from '~/lib/playerControls'
import { intensityBand } from '~/lib/scriptIntensity'
import { createSteadyClock } from '~/lib/steadyClock'
import { manualTags, normalizeTags } from '~/lib/tags'
import { ensureMediaInfo, ensureThumb, loadUserMeta } from '~/lib/thumbs'
import { inUserEvent } from '~/lib/userEvent'
import { floatingPluginOf, pluginFloatingId } from '~/lib/views'
import { analysisForPlugin, analysisFromPlugin, blobOf, readLibraryScripts, safeFileName, saveWithDialog } from '~/plugins/api4'
import { libraryStrokeProfile, musicPlan } from '~/plugins/api5'
import { clipListsForPlugin, clipsForPlugin } from '~/plugins/api9'
import { applyAxisTarget, cleanAxisTarget, newAxisRun, parkAxisRun, PLUGIN_AXES, stillAxisRun } from '~/plugins/api13'
import { floatingDef } from '~/plugins/api15'
import { canRead, folderSignature, readFolder } from '~/plugins/devFolder'
import { motionFilters } from '~/plugins/filters'
import { fingerprintOf, fingerprintSize } from '~/plugins/fingerprint'
import { hostGesture, pluginFs, pluginProcess } from '~/plugins/host'
import { aliasesOf, baseUrl, baseUrls, serve as serveHttp, servingAvailable, shareFile, unserve, unshareAll } from '~/plugins/http'
import { cleanMenuItems, MAX_MENU_ITEMS } from '~/plugins/libraryMenu'
import { accessOf, addedPermissions, allows, asksFirst, permissionError, PLUGIN_API, readManifest } from '~/plugins/manifest'
import { pluginFetch } from '~/plugins/net'
import { clearPictureFx, setPictureFx } from '~/plugins/pictureFx'
import { cleanProvidedList, entryOf, MAX_PROVIDED } from '~/plugins/provider'
import { remoteScriptMatches } from '~/plugins/remoteScripts'
import { axisKeyFor, cleanActions, snapshotOf } from '~/plugins/scripts'
import { clampLimit, DEFAULT_PLUGIN_INTENSITY_MAX, knobTop, pluginTarget, rampStep } from '~/plugins/session'
import { chordId, chordOf, parseKbd, reservedBy } from '~/plugins/shortcuts'
import { openSocket, socketsAvailable } from '~/plugins/socket'
import { addNewDefaults, COMMUNITY_INDEX_URL, COMMUNITY_SOURCES, DEFAULT_SOURCES, fetchRelease, newer, parseRepo, readStoreIndex, setCommunitySources, setTrustedOwners, SourceError } from '~/plugins/sources'
import { parseStage, stageOf } from '~/plugins/stage'
import { loadReleases, saveReleases } from '~/plugins/storeCache'
import { audiblePage, createWebview, pageOwner } from '~/plugins/webview'
import { stripCommonRoot, unzip } from '~/plugins/zip'
import { useAchievementStore } from '~/stores/achievementStore'
import { useAppearanceStore } from '~/stores/appearanceStore'
import { useClipStore } from '~/stores/clipStore'
import { useDeviceStore } from '~/stores/deviceStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { usePlaylistStore } from '~/stores/playlistStore'
import { useQueueStore } from '~/stores/queueStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStatsStore } from '~/stores/statsStore'
import { useThemeStore } from '~/stores/themeStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * Plugins: zips with a manifest and one ES module, installed from Settings →
 * Plugins and kept in IndexedDB. A switched-on plugin is imported from a
 * blob: URL and handed a PluginContext (src/plugins/types.ts). There is no
 * sandbox; the install screen says so, and lists what the plugin asks to do
 * (src/plugins/manifest.ts).
 *
 * In dev mode a plugin comes from a folder instead (Load from folder): it is
 * read into memory, never stored as a package, and reloaded when a file in
 * the folder changes.
 */

export interface StoredPackage {
  manifest: PluginManifest
  files: Record<string, Blob>
  installedAt: number
  size: number
  /** The GitHub repository it was installed from, if it came from a source. */
  source?: string
}

/** One source as last checked. */
export interface SourceState {
  repo: string
  status: 'idle' | 'checking' | 'ok' | 'error'
  error: string
  /** The latest release as last seen; kept through a failed check, and between runs. */
  release: SourceRelease | null
  /** When it was last checked (ms epoch), 0 if never. */
  checkedAt: number
}

/** Sources are looked at on their own once a day at most. */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000
/** Opening the Plugins page checks them again if it's been this long; Check now always does. */
const PAGE_CHECK_MS = 10 * 60 * 1000

export interface PluginInfo {
  manifest: PluginManifest
  installedAt: number
  size: number
  source: string | null
  enabled: boolean
  status: 'off' | 'loading' | 'on' | 'error'
  error: string | null
  fields: SettingField[] | null
  panel: PanelDef | null
  /** Its page on the main stage. */
  page: PageDef | null
  /** Its layer over the video. */
  overlay: OverlayDef | null
  /** Its floating window (API 15), shown while open in the shell (ui.floating, `plugin:<id>`). */
  floating?: FloatingDef | null
  /** Its commands in the palette. */
  commands: PluginCommand[]
  /** What it says about itself (ui.status, API 6). */
  note?: PluginStatus | null
  /** Its items in a library video's menu (library.menu, API 19). */
  menu?: PluginMenuItem[]
  values: Record<string, unknown>
  /**
   * Loaded from a folder (dev mode): where from, and why the last reload
   * failed (the version before keeps running). Null for an installed plugin.
   */
  dev: { label: string, error: string | null } | null
}

export interface PluginCommand {
  id: string
  title: string
  hint?: string
  icon?: string
  kbd: Chord | null
  /** The keys the plugin asked for, as it gave them, tried in order when it has to find one again. */
  wanted?: unknown[]
  /** Its key (or having none) is the user's pick, in Settings → Keyboard: the plugin's own ask doesn't count then. */
  byUser?: boolean
  /** An on/off command's state, for its button on the player (API 11). */
  pressed?: boolean
  run: () => void | Promise<void>
}

/** A plugin's item in a library video's menu: `run` takes the host's entries and hands the plugin its own view of them. */
export type PluginMenuItem = MenuEntry<VideoEntry[]>

/** A package waiting for the user to say yes: a first install, or an update that asks for more. */
export interface PendingInstall {
  manifest: PluginManifest
  /** The installed version it would replace. */
  was: PluginManifest | null
  access: Access
  /** What it asks for that the installed version didn't have (everything, on a first install). */
  added: PluginPermission[]
}

/** Where a dev plugin is read from. */
type DevSource = { kind: 'desktop', folder: string } | { kind: 'browser', handle: FileSystemDirectoryHandle }

/** Browser dev folders, kept so they come back after a reload (as long as the browser still lets them be read). */
const DEV_HANDLES_KEY = 'plugins.dev'
/** How often a browser dev folder is looked at for changes. */
const DEV_POLL_MS = 1000

interface Running {
  urls: string[]
  cleanups: (() => void)[]
  deactivate: (() => void) | null
  settingsListeners: Set<(v: Record<string, unknown>) => void>
}

const MIME: Record<string, string> = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  json: 'application/json',
  css: 'text/css',
  html: 'text/html',
  txt: 'text/plain',
  md: 'text/markdown',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
}
const mimeOf = (path: string) => MIME[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'

/** Read a plugin zip into a package, or throw with a message fit for the user. */
export async function readPackage(file: Blob | ArrayBuffer | Uint8Array): Promise<StoredPackage> {
  const bytes = file instanceof Uint8Array || file instanceof ArrayBuffer ? file : await file.arrayBuffer()
  return packageFrom(stripCommonRoot(await unzip(bytes)), 'the zip')
}

/** A package from its files (a zip's, or a dev folder's), or throw saying what is wrong. */
export function packageFrom(entries: { path: string, data: Uint8Array }[], where: string): StoredPackage {
  const manifestEntry = entries.find(e => e.path === 'manifest.json')
  if (!manifestEntry)
    throw new Error(`No manifest.json in ${where}`)
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(manifestEntry.data))
  }
  catch {
    throw new Error('manifest.json is not valid JSON')
  }
  const manifest = readManifest(raw)
  if (!entries.some(e => e.path === manifest.main))
    throw new Error(`${manifest.main} (the plugin's code) is not in ${where}`)
  const files: Record<string, Blob> = {}
  let size = 0
  for (const e of entries) {
    files[e.path] = new Blob([e.data as BlobPart], { type: mimeOf(e.path) })
    size += e.data.byteLength
  }
  return { manifest, files, installedAt: Date.now(), size }
}

function defaults(fields: SettingField[] | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields ?? []) {
    if (f.type !== 'heading' && f.default !== undefined)
      out[f.key] = f.default
  }
  return out
}

type LibraryStore = ReturnType<typeof useLibraryStore>

/** The string if it is an http(s) URL, trimmed; else null. */
const httpUrl = (u: unknown): string | null => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null)

// ─── library.info / tag / setSource ──────────────────────────────────────────
/** Saved info, and the script's own metadata read from its file (the first one that has some). */
export async function videoInfo(library: LibraryStore, videoId: string): Promise<LibraryVideoInfo | null> {
  const v = library.videos.find(x => x.name === videoId)
  if (!v)
    return null
  const saved = await videoMetaDb.get(v.name).catch(() => undefined)
  let scriptUrl: string | null = null
  let creator: string | null = null
  let scriptTags: string[] = []
  for (const f of v.scriptFiles) {
    try {
      const meta = JSON.parse(await f.text())?.metadata
      const credits = metaCredits(meta)
      scriptUrl = httpUrl(meta?.topic_url) ?? httpUrl(meta?.url) ?? httpUrl(meta?.script_url)
      creator = credits.creator
      scriptTags = credits.tags
      if (scriptUrl || creator || scriptTags.length)
        break
    }
    catch {}
  }
  return {
    tags: normalizeTags(saved?.tags ?? v.userMeta?.tags ?? scriptTags),
    sourceUrl: httpUrl(saved?.url) ?? httpUrl(v.userMeta?.url) ?? scriptUrl,
    creator: saved?.creator || v.userMeta?.creator || creator,
    artist: saved?.artist?.trim() || v.userMeta?.artist?.trim() || null,
    scriptFiles: v.scriptFiles.map(f => f.name),
  }
}

export async function tagVideo(library: LibraryStore, videoId: string, change: { add?: string[], remove?: string[] }): Promise<string[] | null> {
  const v = library.videos.find(x => x.name === videoId)
  if (!v)
    return null
  const add = normalizeTags(Array.isArray(change?.add) ? change.add : [])
  const remove = normalizeTags(Array.isArray(change?.remove) ? change.remove : [])
  await library.editTags([v], add, remove)
  return manualTags(v)
}

export async function setVideoSource(library: LibraryStore, videoId: string, url: string | null): Promise<boolean> {
  const v = library.videos.find(x => x.name === videoId)
  if (!v)
    return false
  const clean = url === null ? null : httpUrl(url)
  if (url !== null && !clean)
    throw new TypeError('library.setSource takes an http(s) URL, or null')
  const stored = await videoMetaDb.get(v.name).catch(() => undefined)
  const meta = { ...(v.scriptMeta ?? {}), ...(stored ?? v.userMeta ?? {}) }
  if (clean)
    meta.url = clean
  else
    delete meta.url
  await videoMetaDb.set(v.name, meta)
  v.userMeta = meta
  return true
}

/** Who made a video's script, over what its script's metadata says; null clears it. */
export async function setVideoCreator(library: LibraryStore, videoId: string, name: string | null): Promise<boolean> {
  const v = library.videos.find(x => x.name === videoId)
  if (!v)
    return false
  if (name !== null && typeof name !== 'string')
    throw new TypeError('library.setCreator takes a name, or null')
  const clean = name?.replace(/\s+/g, ' ').trim().slice(0, 120) || null
  const stored = await videoMetaDb.get(v.name).catch(() => undefined)
  const meta = { ...(v.scriptMeta ?? {}), ...(stored ?? v.userMeta ?? {}) }
  if (clean)
    meta.creator = clean
  else
    delete meta.creator
  await videoMetaDb.set(v.name, meta)
  v.userMeta = meta
  return true
}

/**
 * The user's rest position on each axis switched on (motion.rest): 0–1
 * before range and invert, as the device settings' Rest position slider has it.
 */
export function restPositions(configs: Record<string, { enabled: boolean, defaultPos: number }>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [ch, a] of Object.entries(configs)) {
    if (a?.enabled && Number.isFinite(a.defaultPos))
      out[ch] = Math.max(0, Math.min(1, a.defaultPos))
  }
  return out
}

export const usePluginStore = defineStore('plugins', () => {
  const plugins = ref<PluginInfo[]>([])
  const enabledIds = useLocalStorage<string[]>(KEYS.pluginsEnabled.key, [])
  /** Which plugin's panel the Plugins drawer shows. */
  const activePanel = ref<string | null>(null)
  /** A plugin whose settings were asked for; Settings → Plugins opens its card. */
  const focusSettings = ref<string | null>(null)
  /** A tab of Settings → Plugins to open on ("updates", from the update notice). */
  const focusTab = ref<'discover' | 'installed' | 'updates' | null>(null)
  const ready = ref(false)
  /** The installed plugins are listed and the switched-on ones have started. */
  const loaded = ref(false)
  const running = new Map<string, Running>()
  /** The plugin holding the stroke generator, and what it was before. */
  const motionHolder = shallowRef<{ id: string, release: () => void } | null>(null)
  /** Each plugin's motion filter as it set it, so an old remover can't take out a newer one. */
  const filterOf = new Map<string, MotionFilter>()
  /** Dev plugins' packages, read from their folders; never stored. */
  const devPackages = new Map<string, StoredPackage>()

  const find = (id: string) => plugins.value.find(p => p.manifest.id === id)

  // ─── Session control: the user's limit, and one ramp at a time ────────────
  /** Settings → Plugins: the highest intensity a plugin may set (ctx.session.intensity.set). */
  const intensityMax = useLocalStorage<number>(KEYS.pluginIntensityMax.key, DEFAULT_PLUGIN_INTENSITY_MAX)
  /** The device latency setting (the Device panel's) and the headphone delay, for motion.readout. */
  const deviceLatency = useLocalStorage<number>(KEYS.deviceLatency.key, 0)
  const headphoneDelay = useLocalStorage<number>(KEYS.headphoneDelay.key, 0)
  /** The knob moving toward what a plugin asked for, until it gets there or someone else turns it. */
  let ramp: { timer: ReturnType<typeof setInterval>, owner: string } | null = null
  /**
   * Where the knob was before each plugin first moved it, for restore(); and
   * the value that plugin last wrote to it (each step of its ramp), so a turn
   * by the user in between (the knob is theirs then) cancels the restore,
   * while a knob caught halfway along the plugin's own ramp does not.
   * `restoring`: the mark stays until the knob is back, so a set() during
   * that ramp doesn't take the halfway level for the user's.
   */
  const knobBefore = new Map<string, { level: number, left: number, restoring?: boolean }>()
  /** The knob is where this plugin last left it: nobody else has turned it since. */
  function stillPlugins(owner: string, level: number): boolean {
    const mark = knobBefore.get(owner)
    return !!mark && Math.abs(level - mark.left) <= 0.004
  }

  function stopRamp() {
    if (ramp)
      clearInterval(ramp.timer)
    ramp = null
  }

  /**
   * Move the knob toward `want` for a plugin, within the user's limit, a
   * step every 100 ms. The user turning it (or panic) stops the move where
   * it is: the knob is theirs. Returns where it will stop.
   */
  function rampIntensity(owner: string, name: string, want: unknown, ceiling?: number, restoring = false): number {
    const control = useSessionControlStore()
    const safety = useSafetyStore()
    const target = pluginTarget(want, ceiling ?? clampLimit(intensityMax.value))
    if (target === null)
      throw new TypeError('session.intensity.set takes a number')
    if (!stillPlugins(owner, control.intensityScale))
      knobBefore.set(owner, { level: control.intensityScale, left: control.intensityScale })
    const mark = knobBefore.get(owner)!
    mark.restoring = restoring
    if (safety.panicked) {
      // Nothing moves in a panic, so lowering is safe, and at once; raising waits for the user.
      if (target < control.intensityScale) {
        stopRamp()
        control.setIntensityScale(target, 'plugin')
        mark.left = control.intensityScale
      }
      return control.intensityScale
    }
    stopRamp()
    let pos = control.intensityScale
    let shown = pos
    let at = performance.now()
    const timer = setInterval(() => {
      // Someone else moved it (the user, panic): leave it there.
      if (safety.panicked || Math.abs(control.intensityScale - shown) > 0.004) {
        stopRamp()
        return
      }
      const now = performance.now()
      pos = rampStep(pos, target, now - at)
      at = now
      control.setIntensityScale(pos, 'plugin')
      shown = control.intensityScale
      mark.left = shown
      if (pos === target) {
        stopRamp()
        // Back where the user had it: nothing left to restore.
        if (mark.restoring && knobBefore.get(owner) === mark)
          knobBefore.delete(owner)
      }
    }, 100)
    ramp = { timer, owner }
    if (Math.abs(target - control.intensityScale) >= 0.01) {
      const capped = typeof want === 'number' && want > target + 0.001 && target >= clampLimit(intensityMax.value)
      toast(`${name}: intensity to ${Math.round(target * 100)}%`, {
        icon: 'i-carbon-meter-alt',
        key: 'plugin-intensity',
        detail: capped ? `Held to your limit for plugins (Settings → Plugins)` : `From ${Math.round(control.intensityScale * 100)}%, a little at a time`,
      })
    }
    return target
  }

  /**
   * The plugin that has the knob now, by id: moving it, or the knob is where
   * that plugin left it (nobody has turned it since) and it hasn't handed it
   * back with restore(). Heart-rate steering waits while one does.
   */
  function knobHolder(): string | null {
    if (ramp && running.has(ramp.owner))
      return ramp.owner
    const control = useSessionControlStore()
    // Someone else turned it last: whatever the marks say, no plugin holds it now.
    if (control.knobBy !== 'plugin')
      return null
    for (const id of knobBefore.keys()) {
      if (running.has(id) && stillPlugins(id, control.intensityScale))
        return id
    }
    return null
  }

  // Panic stops a plugin's move at once (the next step would notice, but not before it).
  watch(() => useSafetyStore().panicked, (on) => {
    if (on)
      stopRamp()
  }, { flush: 'sync' })

  // Filters chain in the order the plugins are listed.
  watch(() => plugins.value.map(p => p.manifest.id), ids => motionFilters.setOrder(ids), { immediate: true })

  function sortPlugins() {
    plugins.value.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))
  }

  async function start() {
    if (ready.value)
      return
    ready.value = true
    let keys: string[] = []
    try {
      keys = await pluginDb.keys('pkg:')
    }
    catch (err) {
      console.error('[plugins] could not list installed plugins', err)
    }
    for (const key of keys) {
      const pkg = await pluginDb.get<StoredPackage>(key)
      if (!pkg)
        continue
      plugins.value.push(await infoFor(pkg))
    }
    sortPlugins()
    // Folders loaded last time come back before anything starts, so a dev
    // copy stands in for an installed one from the outset.
    await restoreDev()
    for (const p of plugins.value) {
      if (p.enabled)
        await activate(p.manifest.id)
    }
    // A plugin's window left open last time comes back with its plugin; one
    // whose plugin is now off or gone is forgotten, rather than popping up
    // when the plugin is next switched on.
    const ui = useUiStore()
    for (const fid of [...ui.floating]) {
      const owner = floatingPluginOf(fid)
      if (owner && !find(owner)?.enabled)
        ui.closeFloating(fid)
    }
    loaded.value = true
    void loadSourceCache().then(checkDaily).catch(() => {})
  }

  async function infoFor(pkg: StoredPackage): Promise<PluginInfo> {
    const id = pkg.manifest.id
    const values = (await pluginDb.get<Record<string, unknown>>(`settings:${id}`)) ?? {}
    return {
      manifest: pkg.manifest,
      installedAt: pkg.installedAt,
      size: pkg.size,
      source: pkg.source ?? null,
      enabled: enabledIds.value.includes(id),
      status: 'off',
      error: null,
      fields: null,
      panel: null,
      page: null,
      overlay: null,
      floating: null,
      commands: [],
      values,
      dev: null,
    }
  }

  /** Put an info in the list, in place of the one with its id if there is one. */
  function upsert(info: PluginInfo) {
    const was = find(info.manifest.id)
    if (was) {
      plugins.value.splice(plugins.value.indexOf(was), 1, info)
    }
    else {
      plugins.value.push(info)
      sortPlugins()
    }
  }

  // ─── Install, with the user's yes ─────────────────────────────────────────

  /** What waits for the user's yes, shown by the install dialog. */
  const pendingInstall = shallowRef<PendingInstall | null>(null)
  let answerPending: ((ok: boolean) => void) | null = null

  /** The install dialog's answer. */
  function answerInstall(ok: boolean) {
    const answer = answerPending
    answerPending = null
    pendingInstall.value = null
    answer?.(ok)
  }

  /**
   * Install (or update) from a zip. A first install, and an update that asks
   * for more than the installed version had, wait for the user to agree in
   * the install dialog; null if they don't. `agreed` is a manifest whose
   * permissions the user already said yes to where they picked the plugin
   * (the first-run setup): within those, there is no second question.
   */
  async function install(file: Blob | Uint8Array, source?: string, agreed?: PluginManifest): Promise<PluginInfo | null> {
    const pkg = await readPackage(file)
    const id = pkg.manifest.id
    const was = find(id)
    if (was?.dev)
      throw new Error(`${was.manifest.name} is loaded from a folder right now. Remove that first.`)
    const access = accessOf(pkg.manifest)
    const added = addedPermissions(was ? accessOf(was.manifest) : null, access)
    if (asksFirst(was ? accessOf(was.manifest) : null, access, agreed?.id === id ? accessOf(agreed) : null)) {
      // A dialog already up is answered no: one question at a time.
      answerInstall(false)
      const ok = await new Promise<boolean>((resolve) => {
        answerPending = resolve
        pendingInstall.value = { manifest: pkg.manifest, was: was?.manifest ?? null, access, added }
      })
      if (!ok)
        return null
    }
    const now = find(id)
    if (now?.dev)
      throw new Error(`${now.manifest.name} is loaded from a folder right now. Remove that first.`)
    // Remember where it came from: a source keeps updating it; a manual zip of
    // the same plugin keeps the source it had.
    pkg.source = source ?? (now?.source || undefined)
    if (now)
      deactivate(id)
    await pluginDb.set(`pkg:${id}`, pkg)
    const info = await infoFor(pkg)
    if (now)
      info.enabled = now.enabled
    upsert(info)
    if (info.enabled)
      await activate(id)
    return find(id)!
  }

  async function remove(id: string, keepData = false) {
    deactivate(id)
    // Gone: nothing is left to take back or allow.
    useMotionStore().forgetPlugin(id)
    plugins.value = plugins.value.filter(p => p.manifest.id !== id)
    enabledIds.value = enabledIds.value.filter(x => x !== id)
    if (activePanel.value === id)
      activePanel.value = null
    await pluginDb.del(`pkg:${id}`)
    if (!keepData) {
      await pluginDb.del(`settings:${id}`)
      for (const k of await pluginDb.keys(`data:${id}:`))
        await pluginDb.del(k)
    }
  }

  async function setEnabled(id: string, on: boolean) {
    const p = find(id)
    if (!p)
      return
    p.enabled = on
    enabledIds.value = on ? [...new Set([...enabledIds.value, id])] : enabledIds.value.filter(x => x !== id)
    // The user switching it on is an Allow for it: a Stop of this plugin alone ends here.
    if (on)
      useMotionStore().allowPlugin(id)
    if (on)
      await activate(id)
    else
      deactivate(id)
  }

  async function setValue(id: string, key: string, value: unknown) {
    const p = find(id)
    if (!p)
      return
    p.values = { ...p.values, [key]: value }
    await pluginDb.set(`settings:${id}`, JSON.parse(JSON.stringify(p.values)))
    const r = running.get(id)
    for (const fn of r?.settingsListeners ?? []) {
      try {
        fn({ ...defaults(p.fields), ...p.values })
      }
      catch (err) {
        console.error(`[plugin ${id}] settings listener failed`, err)
      }
    }
  }

  async function activate(id: string) {
    const p = find(id)
    if (!p || running.has(id))
      return
    // A dev copy is in memory; an installed one in the database.
    const pkg = devPackages.get(id) ?? await pluginDb.get<StoredPackage>(`pkg:${id}`)
    if (!pkg) {
      p.status = 'error'
      p.error = 'Package missing; install it again'
      return
    }
    p.status = 'loading'
    p.error = null
    const urls = new Map<string, string>()
    for (const [path, blob] of Object.entries(pkg.files))
      urls.set(path, URL.createObjectURL(blob))
    const r: Running = { urls: [...urls.values()], cleanups: [], deactivate: null, settingsListeners: new Set() }
    running.set(id, r)
    try {
      const mod = await import(/* @vite-ignore */ urls.get(pkg.manifest.main ?? 'index.js')!)
      const activateFn = mod.default ?? mod.activate
      if (typeof activateFn !== 'function')
        throw new Error('The module has no default export (activate)')
      const out = await activateFn(makeContext(p, r, urls))
      if (running.get(id) !== r)
        return
      if (typeof out === 'function')
        r.deactivate = out
      else if (out && typeof out.deactivate === 'function')
        r.deactivate = () => out.deactivate()
      p.status = 'on'
    }
    catch (err) {
      console.error(`[plugin ${id}] failed to start`, err)
      if (running.get(id) !== r)
        return
      // A dev plugin keeps its page's place on the stage: the next save may well fix it.
      deactivate(id, { keepStage: !!p.dev })
      p.status = 'error'
      p.error = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * Switch a plugin off and undo what it set up. `keepStage` leaves its page
   * on the stage, for a reload that will put it back in a moment.
   */
  function deactivate(id: string, opts: { keepStage?: boolean } = {}) {
    const r = running.get(id)
    const p = find(id)
    if (p) {
      p.status = 'off'
      p.fields = null
      p.panel = null
      p.page = null
      p.overlay = null
      p.floating = null
      p.commands = []
      p.note = null
      p.menu = []
    }
    // Its page can't stay on the stage without it, nor its window open.
    const ui = useUiStore()
    if (!opts.keepStage && ui.view === 'plugin' && ui.pluginView === id)
      ui.openView(ui.previousView === 'plugin' ? 'player' : ui.previousView)
    if (!opts.keepStage)
      ui.closeFloating(pluginFloatingId(id))
    if (!r)
      return
    running.delete(id)
    try {
      r.deactivate?.()
    }
    catch (err) {
      console.error(`[plugin ${id}] deactivate failed`, err)
    }
    for (const c of r.cleanups.splice(0).reverse()) {
      try {
        c()
      }
      catch {}
    }
    if (motionHolder.value?.id === id)
      motionHolder.value.release()
    // A move it started stops where it is.
    if (ramp?.owner === id)
      stopRamp()
    for (const u of r.urls)
      URL.revokeObjectURL(u)
  }

  // ─── Commands and their shortcuts ─────────────────────────────────────────
  //
  // A command gets the first key it asks for that nobody has: not the
  // browser, not playhound (with the keys the user set, lib/hotkeys), not a
  // command the user gave that key to, and not another plugin's command that
  // got it first. The user's own pick for a command (Settings → Keyboard)
  // beats all that but playhound's keys: it is the key it gets, or none.
  // When the user changes keys, settleShortcuts() brings the commands in line.

  const hotkeys = useHotkeyStore()

  /** The plugin (by name) whose command has this chord, other than `except`. */
  function shortcutOwner(c: Chord, except: { plugin: string, command: string }): string | null {
    const want = chordId(c)
    for (const p of plugins.value) {
      for (const cmd of p.commands) {
        if (cmd.kbd && chordId(cmd.kbd) === want && !(p.manifest.id === except.plugin && cmd.id === except.command))
          return p.manifest.name
      }
    }
    return null
  }

  /** Who has this chord, for a plugin's command asking for it; null if it is free. */
  function keyTaken(c: Chord, plugin: string, command: string): string | null {
    return reservedBy(c)
      ?? (hotkeys.ownerOf(c) ? 'playhound' : null)
      ?? (hotkeys.pickedBy(c, pluginKey(plugin, command)) ? 'another command, in Settings → Keyboard' : null)
      ?? shortcutOwner(c, { plugin, command })
  }

  /** The first of the keys a command asks for that is free, or null. */
  function firstFree(wanted: unknown[], plugin: string, command: string): Chord | null {
    for (const k of wanted) {
      const c = parseKbd(k)
      if (c && !keyTaken(c, plugin, command))
        return c
    }
    return null
  }

  /** The user's pick for a command, as the key it can have: never one of playhound's. */
  function userKey(plugin: string, command: string): Chord | null | undefined {
    const pick = hotkeys.pluginPick(pluginKey(plugin, command))
    return pick && hotkeys.ownerOf(pick) ? null : pick
  }

  /**
   * After the user changed keys: a command they picked a key for has it (or
   * none); one whose pick they reset asks again for the keys it wanted; and a
   * command holding a key that is now playhound's or picked for another
   * command loses it. Nothing else moves, so a plugin's key stays where it
   * was as long as nobody takes it.
   */
  function settleShortcuts() {
    for (const p of plugins.value) {
      if (!p.commands.length)
        continue
      let changed = false
      const next = p.commands.map((cmd) => {
        const pick = userKey(p.manifest.id, cmd.id)
        let kbd = cmd.kbd
        let byUser = !!cmd.byUser
        if (pick !== undefined) {
          kbd = pick
          byUser = true
        }
        else if (byUser) {
          byUser = false
          kbd = firstFree(cmd.wanted ?? [], p.manifest.id, cmd.id)
        }
        else if (kbd && (hotkeys.ownerOf(kbd) || hotkeys.pickedBy(kbd, pluginKey(p.manifest.id, cmd.id)))) {
          kbd = null
        }
        if (byUser === !!cmd.byUser && (kbd ? chordId(kbd) : '') === (cmd.kbd ? chordId(cmd.kbd) : ''))
          return cmd
        changed = true
        return { ...cmd, kbd, byUser }
      })
      if (changed)
        p.commands = markRaw(next)
    }
  }
  watch(() => hotkeys.prefs, settleShortcuts, { deep: true })

  /** Run a plugin's command, saying so if it fails. */
  function runCommand(p: PluginInfo, cmd: PluginCommand) {
    const fail = (err: unknown) => {
      console.error(`[plugin ${p.manifest.id}] command ${cmd.id} failed`, err)
      toast.error(`${cmd.title} failed`, { detail: `${p.manifest.name}: ${err instanceof Error ? err.message : String(err)}` })
    }
    try {
      const out = cmd.run()
      if (out instanceof Promise)
        out.catch(fail)
    }
    catch (err) {
      fail(err)
    }
  }

  /** A key press that is a plugin's shortcut runs its command; true if it was one. */
  function runShortcut(e: KeyboardEvent): boolean {
    const want = chordId(chordOf(e))
    for (const p of plugins.value) {
      if (p.status !== 'on')
        continue
      const cmd = p.commands.find(c => c.kbd && chordId(c.kbd) === want)
      if (cmd) {
        // Held down, the key repeats: once is enough.
        if (!e.repeat)
          runCommand(p, cmd)
        return true
      }
    }
    return false
  }

  // ─── Video fingerprints ───────────────────────────────────────────────────

  const fingerprints = new Map<string, Promise<string | null>>()
  /** A file's fingerprint, worked out once per file version and kept in the database. */
  function fingerprintFile(file: File): Promise<string | null> {
    const key = `fp:${file.name}|${file.size}|${file.lastModified}`
    let hit = fingerprints.get(key)
    if (!hit) {
      hit = (async () => {
        try {
          const kept = await pluginDb.get<string>(key)
          if (kept)
            return kept
        }
        catch {}
        try {
          const fp = await fingerprintOf(file)
          void pluginDb.set(key, fp).catch(() => {})
          return fp
        }
        catch (err) {
          console.warn('[plugins] could not fingerprint', file.name, err)
          return null
        }
      })()
      fingerprints.set(key, hit)
    }
    return hit
  }

  // ─── Dev mode: plugins loaded from a folder ───────────────────────────────

  const devSources = new Map<string, DevSource>()
  /** Browser folders: what they held when last read, to see a save. */
  const devSignatures = new Map<string, string>()
  /** Folders remembered from before that didn't load, with why; they can be tried again or forgotten. */
  const devFailed = ref<{ key: string, label: string, error: string }[]>([])
  const devFailedSources = new Map<string, DevSource>()
  let devFailedSeq = 0
  const reloading = new Set<string>()

  const devLabel = (src: DevSource) => (src.kind === 'desktop' ? src.folder : src.handle.name)

  async function readDev(src: DevSource): Promise<{ pkg: StoredPackage, signature: string | null }> {
    if (src.kind === 'desktop') {
      const res = await desktop!.plugins!.readDevFolder(src.folder)
      if (res.error !== undefined)
        throw new Error(res.error)
      return { pkg: packageFrom(res.files, 'the folder'), signature: null }
    }
    const { files, signature } = await readFolder(src.handle)
    return { pkg: packageFrom(files, 'the folder'), signature }
  }

  async function sameSource(a: DevSource, b: DevSource): Promise<boolean> {
    if (a.kind === 'desktop' && b.kind === 'desktop')
      return a.folder === b.folder
    if (a.kind === 'browser' && b.kind === 'browser')
      return a.handle.isSameEntry(b.handle)
    return false
  }

  /** Read a folder's plugin and put it in the list, in place of an installed one with its id. */
  async function loadDev(src: DevSource, opts: { enable: boolean, activateNow: boolean }): Promise<PluginInfo> {
    const { pkg, signature } = await readDev(src)
    const id = pkg.manifest.id
    const other = devSources.get(id)
    if (other && !(await sameSource(other, src)))
      throw new Error(`Another folder already has the plugin "${id}" loaded`)
    deactivate(id, { keepStage: true })
    devSources.set(id, src)
    devPackages.set(id, pkg)
    if (signature !== null)
      devSignatures.set(id, signature)
    const info = await infoFor(pkg)
    info.dev = { label: devLabel(src), error: null }
    if (opts.enable && !info.enabled) {
      info.enabled = true
      enabledIds.value = [...new Set([...enabledIds.value, id])]
    }
    upsert(info)
    if (src.kind === 'browser')
      pollDev()
    if (info.enabled && opts.activateNow)
      await activate(id)
    return find(id)!
  }

  /**
   * Settings → Plugins → Load from folder. In the desktop app the main
   * process reads and watches the folder; in a browser it is picked with the
   * File System Access API and looked at once a second. Null if cancelled.
   */
  async function loadFromFolder(): Promise<PluginInfo | null> {
    if (desktop?.plugins) {
      const folder = await desktop.plugins.pickDevFolder()
      if (!folder)
        return null
      try {
        return await loadDev({ kind: 'desktop', folder }, { enable: true, activateNow: true })
      }
      catch (err) {
        // Not a plugin (or not one that reads): don't bring it back next time.
        void desktop.plugins.forgetDevFolder(folder)
        throw err
      }
    }
    if (!('showDirectoryPicker' in window))
      throw new Error('This browser can\'t open folders. Use Chrome or Edge, or the desktop app.')
    let handle: FileSystemDirectoryHandle
    try {
      handle = await (window as any).showDirectoryPicker({ id: 'playhound-plugin-dev', mode: 'read' })
    }
    catch {
      return null
    }
    const info = await loadDev({ kind: 'browser', handle }, { enable: true, activateNow: true })
    await rememberHandle(handle)
    return info
  }

  async function rememberHandle(handle: FileSystemDirectoryHandle) {
    try {
      const list = (await handleDb.getList(DEV_HANDLES_KEY)) ?? []
      for (const h of list) {
        if (await h.isSameEntry(handle))
          return
      }
      await handleDb.setList(DEV_HANDLES_KEY, [...list, handle])
    }
    catch {}
  }

  async function forgetSource(src: DevSource) {
    if (src.kind === 'desktop') {
      await desktop?.plugins?.forgetDevFolder(src.folder)
      return
    }
    try {
      const list = (await handleDb.getList(DEV_HANDLES_KEY)) ?? []
      const keep: FileSystemDirectoryHandle[] = []
      for (const h of list) {
        if (!(await h.isSameEntry(src.handle)))
          keep.push(h)
      }
      await handleDb.setList(DEV_HANDLES_KEY, keep)
    }
    catch {}
  }

  /** At startup: the folders loaded last time, without asking for anything. */
  async function restoreDev() {
    const sources: DevSource[] = []
    try {
      if (desktop?.plugins) {
        for (const folder of await desktop.plugins.devFolders())
          sources.push({ kind: 'desktop', folder })
      }
      else {
        for (const handle of (await handleDb.getList(DEV_HANDLES_KEY)) ?? [])
          sources.push({ kind: 'browser', handle })
      }
    }
    catch {}
    for (const src of sources) {
      try {
        // A browser hands a folder back only after a click, unless it was told to keep it.
        if (src.kind === 'browser' && !(await canRead(src.handle)))
          throw new Error('playhound needs your permission to read it again')
        await loadDev(src, { enable: false, activateNow: false })
      }
      catch (err) {
        const key = `dev${++devFailedSeq}`
        devFailedSources.set(key, src)
        devFailed.value = [...devFailed.value, { key, label: devLabel(src), error: err instanceof Error ? err.message : String(err) }]
      }
    }
  }

  /** Try a remembered folder again (from a click, so a browser can ask for permission). */
  async function retryDev(key: string): Promise<PluginInfo> {
    const src = devFailedSources.get(key)
    if (!src)
      throw new Error('That folder is gone from the list')
    if (src.kind === 'browser' && !(await canRead(src.handle, true)))
      throw new Error('playhound wasn\'t allowed to read the folder')
    const info = await loadDev(src, { enable: false, activateNow: true })
    devFailedSources.delete(key)
    devFailed.value = devFailed.value.filter(f => f.key !== key)
    return info
  }

  async function forgetFailedDev(key: string) {
    const src = devFailedSources.get(key)
    devFailedSources.delete(key)
    devFailed.value = devFailed.value.filter(f => f.key !== key)
    if (src)
      await forgetSource(src)
  }

  /**
   * Read a dev plugin's folder again and restart it. If the folder doesn't
   * make a plugin right now (a build half written, a typo in the manifest),
   * the version running stays and the card says why.
   */
  async function reloadDev(id: string) {
    const src = devSources.get(id)
    const p = find(id)
    if (!src || !p?.dev || reloading.has(id))
      return
    reloading.add(id)
    try {
      let next: { pkg: StoredPackage, signature: string | null }
      try {
        next = await readDev(src)
        if (next.pkg.manifest.id !== id)
          throw new Error(`The id in manifest.json changed to "${next.pkg.manifest.id}": remove this one and load the folder again`)
      }
      catch (err) {
        p.dev = { ...p.dev, error: err instanceof Error ? err.message : String(err) }
        return
      }
      deactivate(id, { keepStage: true })
      devPackages.set(id, next.pkg)
      if (next.signature !== null)
        devSignatures.set(id, next.signature)
      p.manifest = next.pkg.manifest
      p.size = next.pkg.size
      p.dev = { ...p.dev, error: null }
      if (p.enabled)
        await activate(id)
    }
    finally {
      reloading.delete(id)
    }
  }

  /** Take a dev plugin out: an installed copy with the same id comes back. Its settings and data stay. */
  async function unloadDev(id: string) {
    const src = devSources.get(id)
    deactivate(id)
    devSources.delete(id)
    devPackages.delete(id)
    devSignatures.delete(id)
    if (src)
      await forgetSource(src)
    const installed = await pluginDb.get<StoredPackage>(`pkg:${id}`)
    if (installed) {
      const info = await infoFor(installed)
      upsert(info)
      if (info.enabled)
        await activate(id)
    }
    else {
      plugins.value = plugins.value.filter(p => p.manifest.id !== id)
      if (activePanel.value === id)
        activePanel.value = null
    }
  }

  // Desktop: the main process watches the folders and says when one changed.
  desktop?.plugins?.onDevChange((folder) => {
    for (const [id, src] of devSources) {
      if (src.kind === 'desktop' && src.folder === folder)
        void reloadDev(id)
    }
  })

  // Browser: no watching, so each folder is looked at once a second while any is loaded.
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let polling = false
  function pollDev() {
    if (pollTimer)
      return
    pollTimer = setInterval(async () => {
      const browserIds = [...devSources].filter(([, s]) => s.kind === 'browser')
      if (!browserIds.length) {
        clearInterval(pollTimer!)
        pollTimer = null
        return
      }
      if (polling)
        return
      polling = true
      try {
        for (const [id, src] of browserIds) {
          if (src.kind !== 'browser' || reloading.has(id))
            continue
          let sig: string
          try {
            sig = await folderSignature(src.handle)
          }
          catch (err) {
            const p = find(id)
            if (p?.dev)
              p.dev = { ...p.dev, error: `Can't read the folder: ${err instanceof Error ? err.message : String(err)}` }
            continue
          }
          if (sig !== devSignatures.get(id)) {
            // Noted first, so a folder that doesn't make a plugin right now
            // isn't read again every second until the next save.
            devSignatures.set(id, sig)
            await reloadDev(id)
          }
        }
      }
      finally {
        polling = false
      }
    }, DEV_POLL_MS)
  }

  // ─── The context ──────────────────────────────────────────────────────────

  function makeContext(info: PluginInfo, r: Running, urls: Map<string, string>): PluginContext {
    const id = info.manifest.id
    const manifestName = info.manifest.name
    // How far up the knob this plugin sees and sets: past 1 from API 11.
    const top = knobTop(info.manifest.api)
    const ui = useUiStore()
    const player = usePlayerStore()
    const scripts = useScriptStore()
    const motion = useMotionStore()
    const safety = useSafetyStore()
    const anyDevice = useAnyDevice()
    const themeStore = useThemeStore()
    const self = () => find(id) ?? info
    /** Its floating window's id in the shell, and whether that window is up. */
    const fid = pluginFloatingId(id)
    const floatingShown = () => !!self().floating && ui.isFloatingOpen(fid)
    const later = (fn: () => void) => {
      r.cleanups.push(fn)
      return () => {
        const i = r.cleanups.indexOf(fn)
        if (i >= 0)
          r.cleanups.splice(i, 1)
        fn()
      }
    }

    // What it asked for. A call outside that throws, naming the permission
    // it would need, so the author sees at once what to add to the manifest.
    const access = accessOf(info.manifest)
    const gate = <A extends unknown[], R>(p: PluginPermission, call: string, fn: (...a: A) => R) => (...a: A): R => {
      if (!allows(access, p))
        throw permissionError(manifestName, p, call)
      return fn(...a)
    }
    /** Reading the session: what the player shows anyway (`player`), or `session`. */
    const gateRead = <A extends unknown[], R>(call: string, fn: (...a: A) => R) => (...a: A): R => {
      if (!allows(access, 'player') && !allows(access, 'session'))
        throw new Error(`${manifestName} can't use ${call}: its manifest doesn't ask for the "player" or the "session" permission`)
      return fn(...a)
    }

    /** Sound coming out of the player now; null while the browser can't tell yet whether it has a sound track. */
    const audibleNow = (external: boolean): boolean | null => {
      if (!player.isPlaying || external || player.isMuted || player.volume < 0.01)
        return false
      const el = usePlaybackStore().videoElement()
      return el ? soundTrackOf(el) : null
    }

    const snapshot = (): PlayerSnapshot => {
      const external = player.videoKind === 'external'
      return {
        playing: player.isPlaying,
        title: player.videoPath ? player.videoPath.split(/[\\/]/).pop() ?? player.videoPath : null,
        time: player.currentTime,
        duration: player.videoDuration,
        hasScript: scripts.hasScripts,
        rate: player.playbackSpeed,
        width: player.videoWidth,
        height: player.videoHeight,
        muted: player.isMuted,
        volume: player.volume,
        external,
        audible: audibleNow(external),
      }
    }

    // ─── Library and playback ──────────────────────────────────────────────
    const library = useLibraryStore()
    const playback = usePlaybackStore()
    const statsStore = useStatsStore()
    const playlistStore = usePlaylistStore()
    const director = useAutoDirector()

    const listLibrary = () => videosOf(library.videos)

    /** These library entries as a plugin sees them (library.list, and what a menu item is handed). */
    async function videosOf(entries: VideoEntry[]): Promise<LibraryVideo[]> {
      // Saved info (tags, source links) is read lazily for the cards; a plugin wants it all.
      await loadUserMeta(entries).catch(() => {})
      let sums: Record<string, { meanSpeed: number, meanSpm: number, peakSpeed: number }> = {}
      try {
        sums = await summaryDb.all()
      }
      catch {}
      const inLists = new Map<string, string[]>()
      for (const pl of playlistStore.playlists) {
        for (const e of pl.entries)
          inLists.set(e.videoName, [...(inLists.get(e.videoName) ?? []), pl.name])
      }
      return entries.map((v) => {
        const st = statsStore.stats[v.name]
        const sum = v.hasScript ? sums[v.name] : undefined
        return {
          id: v.name,
          title: v.basename,
          path: v.path,
          durationS: v.duration,
          width: v.width ?? null,
          height: v.height ?? null,
          sizeBytes: v.remote ? null : v.file.size,
          hasScript: v.hasScript,
          starred: v.starred,
          intensity: sum ? { band: intensityBand(sum.meanSpeed), meanSpm: Math.round(sum.meanSpm), meanSpeed: sum.meanSpeed, peakSpeed: sum.peakSpeed } : null,
          playlists: inLists.get(v.name) ?? [],
          plays: st?.totalPlays ?? 0,
          finishes: st?.finishEvents.length ?? 0,
          watchedMin: Math.round((st?.totalWatchedMs ?? 0) / 60000),
          lastPlayedAt: st?.lastPlayedAt || null,
          tags: manualTags(v),
          sourceUrl: httpUrl(effectiveMeta(v).url),
        }
      })
    }

    async function analyseLibrary(ids: string[]) {
      const want = new Set(ids)
      for (const v of library.videos) {
        if (!want.has(v.name) || !v.hasScript)
          continue
        try {
          await director.summarise(v)
        }
        catch {}
      }
    }

    /** The primary script around the playhead, and what comes in the next minute. */
    function scriptNow(): ScriptNow | null {
      const s = scripts.primaryScript ?? scripts.activeScripts[0]
      if (!s || !s.parsed.actions.length)
        return null
      const a = analyseActions(s.parsed.actions, scriptAnalysisKey(s))
      const t = player.currentTime * 1000 + (s.offsetMs ?? 0)
      const cur = sampleEnvelope(a.envelope, t)
      if (!cur)
        return null
      const top = a.peakSpeed || 1
      const level = Math.min(1, cur.speed / top)
      let next: ScriptNow['next'] = null
      for (let dt = 3000; dt <= 60_000; dt += 1000) {
        const s2 = sampleEnvelope(a.envelope, t + dt)
        if (!s2)
          break
        const l2 = Math.min(1, s2.speed / top)
        if (level < 0.6 && l2 >= Math.max(0.6, level + 0.25)) {
          next = { inS: Math.round(dt / 1000), kind: 'harder', spm: Math.round(s2.spm), level: l2 }
          break
        }
        if (level >= 0.6 && l2 <= level - 0.35) {
          next = { inS: Math.round(dt / 1000), kind: 'easier', spm: Math.round(s2.spm), level: l2 }
          break
        }
      }
      return { spm: Math.round(cur.spm), level, next, endsInS: Math.max(0, Math.round((a.durationMs - t) / 1000)) }
    }

    /** The axis readers want `player` (what plays) or `device`. */
    const seesAxes = (call: string) => {
      if (!allows(access, 'player') && !allows(access, 'device'))
        throw new Error(`${manifestName} can't use ${call}: its manifest doesn't ask for the "player" or the "device" permission`)
    }

    const readout = (): MotionReadout => {
      // The generator's own stroke, when it is the one moving (not a script).
      const g = scripts.hasScripts && player.isPlaying ? null : generatorStroke()
      const drivable = drivableChannels()
      return {
        ...(drivable.length ? { axes: drivable } : {}),
        spm: motion.currentSpm,
        depth: motion.currentDepth,
        // What was last sent to the stroke axis (the generator's or a script's, whichever drives it), before range and invert.
        pos: axisPosition.L0 ?? motion.currentPos,
        maxSpm: motion.maxSpm,
        device: anyDevice.value,
        phase: g ? g.phase : null,
        nextStrokeInMs: g ? Math.round((1 - g.phase) * 60_000 / g.spm) : null,
        scriptDriving: scripts.hasScripts && player.isPlaying,
        shape: motion.shape,
        // How far ahead of the video's clock the axes run: the headphone delay holds them back.
        latencyMs: scriptLead(deviceLatency.value, headphoneDelay.value),
      }
    }

    /** Whether this plugin may start moving the stroke: not through a panic, switched off, or stopped. */
    const mayStartMotion = () => {
      if (safety.panicked || running.get(id) !== r)
        return false
      if (motion.mayPluginMove(id))
        return true
      // Refused on the user's own click or key: say so there and then.
      if (inUserEvent())
        motion.askToAllow(id)
      return false
    }

    function takeMotion(opts?: MotionTakeOptions): MotionControl | null {
      if (!mayStartMotion())
        return null
      const ax = axesFor()
      // Axes only: the user's generator, source and settings are not touched, and its holder stays.
      if (opts && typeof opts === 'object' && opts.stroke === false) {
        return {
          get active() {
            return ax.usable()
          },
          set() {},
          hold() {},
          release: ax.kill,
          axes: ax.control,
        }
      }
      motionHolder.value?.release()
      const before = {
        source: motion.source,
        enabled: motion.enabled,
        manualMode: motion.manualMode,
        manualSpm: motion.manualSpm,
        manualDepth: motion.manualDepth,
        center: motion.center,
        shape: motion.shape,
      }
      let active = true
      motion.source = 'manual'
      motion.manualMode = 'oscillate'
      motion.manualSpm = 0
      motion.enabled = true
      // Someone else picked a source: the plugin has lost it, nothing to restore.
      const stopWatch = watch(() => motion.source, (s) => {
        if (s !== 'manual') {
          finish(false)
          ax.kill()
        }
      })
      // Turned off by anything else: the control ends, it can't turn it on again.
      const stopOff = watch(() => motion.enabled, (on) => {
        if (!on)
          finish(motion.source === 'manual')
      }, { flush: 'sync' })
      function finish(restore: boolean) {
        if (!active)
          return
        active = false
        stopWatch()
        stopOff()
        if (motionHolder.value?.id === id)
          motionHolder.value = null
        if (restore) {
          motion.manualSpm = before.manualSpm
          motion.manualDepth = before.manualDepth
          motion.center = before.center
          motion.shape = before.shape
          motion.manualMode = before.manualMode
          motion.source = before.source
          // The settings go back, but the generator stays off: when a plugin
          // lets go, nothing may carry on moving by itself (a session that
          // ended, a plugin switched off). Starting it again is the user's call.
          motion.enabled = false
        }
      }
      motionHolder.value = { id, release: () => finish(true) }
      const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
      return {
        get active() {
          return active
        },
        set(t) {
          if (!active || safety.panicked)
            return
          if (typeof t.spm === 'number' && Number.isFinite(t.spm))
            motion.manualSpm = clamp(t.spm, 0, motion.maxSpm)
          if (typeof t.depth === 'number' && Number.isFinite(t.depth))
            motion.manualDepth = clamp(t.depth, 0, 1)
          if (typeof t.center === 'number' && Number.isFinite(t.center))
            motion.center = clamp(t.center, 0, 1)
          if (t.shape === 'sine' || t.shape === 'ease' || t.shape === 'pulse' || t.shape === 'saw' || t.shape === 'sharp')
            motion.shape = t.shape
        },
        hold() {
          if (active)
            motion.manualSpm = 0
        },
        release: () => {
          finish(true)
          ax.kill()
          letGoAll()
        },
        axes: ax.control,
      }
    }

    /**
     * The stroke moved point by point (API 12): the Manual source in direct
     * mode, the gamepad's and the stroke pad's, following this plugin's path
     * (lib/directPath) instead of the stick, so the engine's ceiling, knob,
     * edges and the user's range all apply.
     */
    function directMotion(): DirectControl | null {
      if (!mayStartMotion())
        return null
      motionHolder.value?.release()
      const before = {
        source: motion.source,
        enabled: motion.enabled,
        manualMode: motion.manualMode,
        center: motion.center,
      }
      // Start from where the stroke is, so taking it over doesn't jump.
      const start = Math.min(1, Math.max(0, axisPosition.L0 ?? motion.currentPos))
      const path = new DirectPath(start)
      motion.currentPos = start
      motion.gamepadPosition = start
      // Positions are where the stroke goes, not offset by the stroke centre.
      motion.center = 0.5
      motion.source = 'manual'
      motion.manualMode = 'direct'
      motion.enabled = true
      let active = true
      let pending: { resolve: (e: DirectEnd) => void, timer?: ReturnType<typeof setTimeout> } | null = null
      const settle = (why: DirectEnd) => {
        const p = pending
        pending = null
        if (p) {
          clearTimeout(p.timer)
          p.resolve(why)
        }
      }
      const feed = (now: number) => path.at(now)
      directDrive.feed = feed
      directDrive.script = now => path.script(now)
      // Someone picked another source or the stick's mode: the plugin has lost it.
      const stopWatch = watch(() => [motion.source, motion.manualMode] as const, ([s, m]) => {
        if (s !== 'manual' || m !== 'direct')
          finish(false)
      })
      // Panic lets go: nothing may pick up moving again by itself afterwards.
      const stopPanic = watch(() => safety.panicked, (p) => {
        if (p)
          finish(true)
      })
      // As with take(): turned off by anything else, the control ends.
      const stopOff = watch(() => motion.enabled, (on) => {
        if (!on)
          finish(motion.source === 'manual' && motion.manualMode === 'direct')
      }, { flush: 'sync' })
      function finish(restore: boolean) {
        if (!active)
          return
        active = false
        stopWatch()
        stopPanic()
        stopOff()
        if (directDrive.feed === feed) {
          directDrive.feed = null
          directDrive.script = null
        }
        settle('released')
        if (motionHolder.value?.id === id)
          motionHolder.value = null
        if (restore) {
          motion.center = before.center
          motion.manualMode = before.manualMode
          motion.source = before.source
          // As with take(): the settings go back, the generator stays off.
          motion.enabled = false
        }
      }
      motionHolder.value = { id, release: () => finish(true) }
      /** A new move or pattern: the last one resolves 'replaced'; this one 'done' at `end` (null: never). */
      function begin(end: number | null): Promise<DirectEnd> {
        settle('replaced')
        return new Promise((resolve) => {
          const p: { resolve: (e: DirectEnd) => void, timer?: ReturnType<typeof setTimeout> } = { resolve }
          if (end !== null) {
            p.timer = setTimeout(() => {
              if (pending === p)
                settle('done')
            }, Math.max(0, end - performance.now()))
          }
          pending = p
        })
      }
      return {
        get active() {
          return active
        },
        move(pos, inMs = 0) {
          if (typeof pos !== 'number' || !Number.isFinite(pos))
            throw new TypeError('motion.direct move takes (pos 0–1, inMs?)')
          if (!active || safety.panicked)
            return Promise.resolve('released')
          const ms = typeof inMs === 'number' && Number.isFinite(inMs) ? inMs : 0
          return begin(path.move(pos, ms, performance.now()))
        },
        play(actions, opts) {
          const points = pathPointsOf(actions)
          if (!points)
            throw new TypeError('motion.direct play takes actions [{ at (ms from now), pos (0–100) }] with at least one usable point')
          if (!active || safety.panicked)
            return Promise.resolve('released')
          return begin(path.play(points, !!opts?.loop, performance.now()))
        },
        stop() {
          if (!active)
            return
          path.stop(performance.now())
          settle('stopped')
        },
        position: () => path.at(performance.now()),
        release: () => {
          finish(true)
          letGoAll()
        },
      }
    }

    // ─── Extra axes (API 13) ───────────────────────────────────────────────
    /** The extra channels a plugin may drive now: the enabled ones, with a TCode device connected and output on (only TCode has them). */
    function drivableChannels(): string[] {
      const d = useDeviceStore()
      if (!d.connected || !d.deviceEnabled)
        return []
      const on = new Set(d.enabledAxes.map(a => a.channel))
      return PLUGIN_AXES.filter(c => on.has(c))
    }

    /** Channels this plugin has driven; one it no longer owns was taken over, and it must not take it back. */
    const claimed = new Set<string>()
    /** The plugin's one axes control: every take() hands out this one until it ends, so none pile up. */
    let liveAxes: ReturnType<typeof makeAxes> | null = null
    const ownedAxes = () => Object.entries(motion.heldAxes).filter(([, h]) => h.owner === id)
    const letGo = ([ch, h]: [string, HeldAxis]) => {
      stillAxisRun(h.run)
      h.releasing = true
      claimed.delete(ch)
    }
    /** A plugin letting go of the stroke stops every axis it drives. */
    function letGoAll() {
      ownedAxes().forEach(letGo)
    }
    const killAxes = () => liveAxes?.kill()
    /** The live axes control, or a new one once the last has ended. Taking again re-opens channels it gave back. */
    function axesFor() {
      if (liveAxes && !liveAxes.ended()) {
        liveAxes.reopen()
        return liveAxes
      }
      liveAxes = makeAxes()
      return liveAxes
    }
    later(() => {
      killAxes()
      letGoAll()
    })
    // Panic ends every axes control, as it ends the stroke control; so do a Stop,
    // the user stopping this plugin, and losing the TCode link.
    later(watch(() => safety.panicked, on => on && killAxes(), { flush: 'sync' }))
    later(watch(() => motion.pluginsHeld, on => on && killAxes(), { flush: 'sync' }))
    later(watch(() => motion.stoppedPlugins.includes(id), on => on && killAxes(), { flush: 'sync' }))
    later(watch(() => useDeviceStore().connected, on => on || killAxes(), { flush: 'sync' }))

    /** One AxisControl; every call is wrapped so host code never throws into the plugin. */
    function makeAxes() {
      let dead = false
      const gone = new Set<string>()
      const usable = () => !dead && running.get(id) === r && useDeviceStore().connected
      const guard = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
        try {
          fn(...a)
        }
        catch (err) {
          console.error(`[plugin ${id}] axes call failed`, err)
        }
      }
      function kill() {
        if (dead)
          return
        dead = true
        try {
          ownedAxes().forEach(letGo)
        }
        catch (err) {
          console.error(`[plugin ${id}] axes release failed`, err)
        }
      }
      const control: AxisControl = {
        get channels() {
          return usable() ? drivableChannels() : []
        },
        set: guard((channel: string, target: AxisTarget) => {
          if (!usable() || safety.panicked || typeof channel !== 'string' || gone.has(channel) || !drivableChannels().includes(channel))
            return
          // A script is playing: nothing a plugin sets counts.
          if (scripts.activeScripts.length && player.isPlaying && !motion.handHeld)
            return
          let held = motion.heldAxes[channel]
          if (held && held.owner !== id && claimed.has(channel))
            return
          const clean = cleanAxisTarget(target)
          // Nothing valid: no new hold, no take-over, and a still axis stays still.
          // Nor after a Stop, until the user starts again.
          if (!Object.keys(clean).length || !motion.mayPluginMove(id))
            return
          // Where the channel was last sent (a link, the secondary axes, a script): the run starts there.
          const at = axisPosition[channel]
          if (!held) {
            motion.heldAxes[channel] = { owner: id, ownerName: manifestName, run: newAxisRun(useDeviceStore().axisConfigs[channel]?.defaultPos ?? 0.5, at) }
            held = motion.heldAxes[channel]
          }
          // A new holder starts from no speed: neither another plugin's nor what was given back.
          if (held.owner !== id || held.releasing) {
            Object.assign(held.run.goal, { spm: 0, ratio: null, depth: 0 })
            held.run.spm = 0
          }
          // The later set wins the channel; the run carries on from where it is.
          held.owner = id
          held.ownerName = manifestName
          delete held.releasing
          claimed.add(channel)
          applyAxisTarget(held.run, clean, at)
        }),
        still: guard((channel: string) => {
          const held = dead || gone.has(channel) ? undefined : motion.heldAxes[channel]
          if (held?.owner === id)
            stillAxisRun(held.run)
        }),
        stopAll: guard(() => {
          if (!dead)
            ownedAxes().filter(([ch]) => !gone.has(ch)).forEach(([, h]) => stillAxisRun(h.run))
        }),
        release: guard((channel?: string) => {
          if (channel === undefined) {
            kill()
            return
          }
          if (dead || typeof channel !== 'string')
            return
          gone.add(channel)
          const held = motion.heldAxes[channel]
          if (held?.owner === id)
            letGo([channel, held])
        }),
      }
      return { control, kill, usable, ended: () => dead, reopen: () => gone.clear() }
    }

    // ─── Scripts ───────────────────────────────────────────────────────────
    const device = useDeviceStore()
    const videoName = () => (player.videoPath ? player.videoPath.split(/[\\/]/).pop() ?? player.videoPath : null)

    /** A plugin's script as a loaded file's; null with no usable actions. Throws for an unknown axis. */
    function scriptFileOf(s: { actions: { at: number, pos: number }[], axis?: string, name?: string }, call: string): ScriptFile | null {
      if (!s || typeof s !== 'object')
        throw new TypeError(`${call} takes { actions, axis?, name? }`)
      const key = axisKeyFor(s.axis)
      if (!key)
        throw new Error(`${call}: there is no axis "${String(s.axis)}" (try L0, R0, V0, or twist, roll, vib…)`)
      const actions = cleanActions(s.actions)
      if (!actions.length)
        return null
      const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim() : `${manifestName}.funscript`
      // Through the same parser as a file, so it is shaped exactly like one.
      const axis = parseFunscriptContent(JSON.stringify({ version: '1.0', actions }), name, '', key).axes[0]
      return {
        path: `plugin:${id}/${name}`,
        filename: name,
        channel: axis.channel,
        axisKey: axis.axisKey,
        label: axis.label,
        enabled: true,
        isAlt: false,
        altName: '',
        offsetMs: 0,
        parsed: axis,
      }
    }

    function loadScript(s: { actions: { at: number, pos: number }[], axis?: string, name?: string }): boolean {
      if (!s || typeof s !== 'object')
        throw new TypeError('scripts.load takes { actions, axis?, name? }')
      if (!axisKeyFor(s.axis))
        throw new Error(`scripts.load: there is no axis "${String(s.axis)}" (try L0, R0, V0, or twist, roll, vib…)`)
      if (!player.videoPath)
        return false
      const file = scriptFileOf(s, 'scripts.load')
      if (!file)
        return false
      const axis = file.parsed
      scripts.setScripts([...scripts.scripts.filter(x => x.channel !== axis.channel), file])
      // As a loaded file does: the axis it drives is switched on.
      const cfg = device.axisConfigs[axis.channel]
      if (cfg)
        cfg.enabled = true
      return true
    }

    // ─── Motion filter ─────────────────────────────────────────────────────
    function setFilter(fn: MotionFilter): () => void {
      if (typeof fn !== 'function')
        throw new TypeError('motion.filter takes a function (pos, { axis, t }) => pos')
      motionFilters.set(id, fn)
      filterOf.set(id, fn)
      // A remover for this filter only: one set after it stays.
      return later(() => {
        if (filterOf.get(id) === fn) {
          filterOf.delete(id)
          motionFilters.remove(id)
        }
      })
    }

    // ─── Clock and fingerprints ────────────────────────────────────────────
    const steady = createSteadyClock()
    function clockNow(): number {
      // Playing in another app: its clock, steadied already.
      if (playback.external)
        return playback.external.media.currentTime
      const v = document.querySelector<HTMLVideoElement>('video[data-ph-main]')
      if (!v || !player.videoUrl)
        return player.currentTime
      const running = !v.paused && !v.seeking && v.readyState >= 3
      return steady.read(v.currentTime * 1000, performance.now(), v.playbackRate, running) / 1000
    }

    async function fingerprint(videoId: string): Promise<string | null> {
      const v = library.videos.find(x => x.name === videoId)
      return v ? fingerprintFile(v.file) : null
    }

    /** The library video with this fingerprint, or null. */
    async function entryByFingerprint(fp: string): Promise<VideoEntry | null> {
      const size = fingerprintSize(fp)
      if (size === null)
        return null
      // Only files of the same size can match, and those are few: no need to read the rest.
      for (const v of library.videos.filter(x => !x.remote && x.file.size === size)) {
        if (await fingerprintFile(v.file) === fp)
          return v
      }
      return null
    }

    async function playFingerprint(fp: string): Promise<boolean> {
      const v = await entryByFingerprint(fp)
      if (!v)
        return false
      await playback.play(v, [v], manifestName)
      return true
    }

    // ─── Playing in another app ────────────────────────────────────────────
    async function playExternal(opts: ExternalPlaybackOptions): Promise<ExternalPlayback | null> {
      if (!opts || typeof opts !== 'object' || typeof opts.label !== 'string' || !opts.label.trim())
        throw new TypeError('playback.external takes { label, video?, fingerprint?, title?, scripts?, duration?, onCommand? }')
      if (opts.onCommand !== undefined && typeof opts.onCommand !== 'function')
        throw new TypeError('playback.external: onCommand must be a function')
      let entry: VideoEntry | null = null
      if (typeof opts.video === 'string' && opts.video)
        entry = library.videos.find(v => v.name === opts.video) ?? null
      else if (typeof opts.fingerprint === 'string' && opts.fingerprint)
        entry = await entryByFingerprint(opts.fingerprint)
      const given = Array.isArray(opts.scripts) ? opts.scripts.map(s => scriptFileOf(s, 'playback.external')).filter((f): f is ScriptFile => !!f) : []
      // Nothing to play to its clock: no library video and no scripts.
      if (!entry && !given.length)
        return null
      const onCommand = opts.onCommand
      const s = await playback.playExternal({
        owner: id,
        label: opts.label.trim().slice(0, 40),
        entry,
        title: typeof opts.title === 'string' ? opts.title.slice(0, 200) : undefined,
        // One per axis: the last wins, as with scripts.load.
        scripts: given.length ? [...new Map(given.map(f => [f.channel, f])).values()] : undefined,
        duration: typeof opts.duration === 'number' && Number.isFinite(opts.duration) ? opts.duration : undefined,
        onCommand: onCommand
          ? (c) => {
              try {
                onCommand(c)
              }
              catch (err) {
                console.error(`[plugin ${id}] external onCommand failed`, err)
              }
            }
          : undefined,
      })
      if (!s)
        return null
      // Switched off, it stops being followed.
      const drop = later(() => {
        if (playback.external === s)
          playback.endExternal('ended')
      })
      s.onEnd(() => drop())
      return {
        update(x) {
          if (!x || typeof x !== 'object' || typeof x.time !== 'number' || !Number.isFinite(x.time))
            throw new TypeError('update takes { time (seconds), playing, rate?, duration? }')
          s.update({ time: x.time, playing: !!x.playing, rate: x.rate, duration: x.duration })
        },
        end() {
          if (playback.external === s)
            playback.endExternal('ended')
        },
        onEnd(fn) {
          return later(s.onEnd((reason) => {
            try {
              fn(reason)
            }
            catch (err) {
              console.error(`[plugin ${id}] external onEnd failed`, err)
            }
          }))
        },
        get active() {
          return !s.ended
        },
      }
    }

    // ─── Library sources ───────────────────────────────────────────────────
    const queue = useQueueStore()
    let source: { removed: boolean } | null = null

    async function provide(def: LibrarySourceDef): Promise<LibrarySourceHandle> {
      if (!def || typeof def !== 'object' || typeof def.label !== 'string' || !def.label.trim() || typeof def.videos !== 'function')
        throw new TypeError('library.provide takes { label, videos(), scripts?(id) }')
      if (def.scripts !== undefined && typeof def.scripts !== 'function')
        throw new TypeError('library.provide: scripts must be a function (id) => [{ axis, actions }]')
      const label = def.label.trim().slice(0, 40)
      // One source per plugin: a new one replaces the last.
      if (source)
        source.removed = true
      const mine = { removed: false }
      source = mine
      let problems: string[] = []
      const loaderFor = (vid: string) => def.scripts
        ? async () => (await def.scripts!(vid) ?? [])
          .map(s => ({ axis: axisKeyFor(s?.axis), actions: cleanActions(s?.actions) }))
          .filter((s): s is { axis: string, actions: { at: number, pos: number }[] } => !!s.axis && s.actions.length > 0)
        : undefined

      async function refresh(): Promise<number> {
        if (mine.removed || running.get(id) !== r)
          return 0
        const { videos, errors } = cleanProvidedList(await def.videos(), { loader: !!def.scripts })
        problems = errors
        if (errors.length)
          console.warn(`[plugin ${id}] library.provide: ${errors.length} left out`, errors.slice(0, 10))
        if (mine.removed || running.get(id) !== r)
          return 0
        library.provide(id, videos.map(v => entryOf(v, id, label, { loader: v.scripts.length ? undefined : loaderFor(v.id) })))
        return videos.length
      }
      function remove() {
        mine.removed = true
        library.unprovide(id)
        // What it added that is still waiting in the queue goes too.
        for (const q of queue.upcoming) {
          if (q.entry.remote?.owner === id)
            queue.remove(q.uid)
        }
      }
      later(remove)
      await refresh()
      return {
        refresh,
        remove,
        get problems() {
          return [...problems]
        },
      }
    }

    // ─── Sharing on the network ────────────────────────────────────────────
    let sharing = false
    /** Undo its sharing when it is switched off, from the first time it shares. */
    function shares() {
      if (!sharing) {
        sharing = true
        later(() => void unshareAll(id))
      }
    }
    let servedUrl: string | null = null

    async function serve(handler: HttpHandler, opts: { rootAliases?: string[] } = {}): Promise<string | null> {
      shares()
      servedUrl = await serveHttp(id, handler, Array.isArray(opts?.rootAliases) ? opts.rootAliases : [])
      return servedUrl
    }

    /** The library entry by id, as it is now (a rescan makes new ones). */
    const entryNamed = (name: string) => library.videos.find(v => v.name === name) ?? null

    async function mediaUrl(videoId: string): Promise<string | null> {
      const entry = entryNamed(videoId)
      if (!entry)
        return null
      // From another app: its own address, when it needs nothing to play.
      if (entry.remote)
        return entry.remote.headers ? null : entry.remote.url
      shares()
      return shareFile(id, `video:${entry.name}`, () => (entryNamed(entry.name) ?? entry).file, entry.name)
    }

    /** One axis of a video's scripts as a .funscript of its own (a merged script's too). */
    async function axisScript(entry: VideoEntry, channel: string): Promise<Blob | null> {
      const matches = entry.remote ? await remoteScriptMatches(entry) : entry.scriptMatches
      for (const m of matches.filter(x => !x.isAlt)) {
        const suffix = m.suffix ?? extractSuffix(entry.name, m.file.name)
        try {
          const text = await m.file.text()
          const parsed = parseFunscriptContent(text, m.file.name, entry.name, suffix)
          const axis = parsed.axes.find(a => a.channel === channel)
          if (!axis)
            continue
          const out = {
            version: '1.0',
            inverted: false,
            range: 100,
            ...(parsed.rawMetadata ? { metadata: parsed.rawMetadata } : {}),
            actions: axis.actions.map(a => ({ at: Math.round(a.at), pos: Math.round(a.pos * 100) })),
          }
          return new Blob([JSON.stringify(out)], { type: 'application/json' })
        }
        catch {}
      }
      return null
    }

    async function scriptUrl(videoId: string, axisName?: string): Promise<string | null> {
      const entry = entryNamed(videoId)
      const key = axisKeyFor(axisName)
      if (!key)
        throw new Error(`library.scriptUrl: there is no axis "${String(axisName)}" (try L0, R0, V0, or twist, roll, vib…)`)
      if (!entry)
        return null
      const channel = AXIS_MAP[key].channel
      // Only an axis it has gets a link.
      if (!await axisScript(entry, channel))
        return null
      shares()
      const base = entry.basename.replace(/[\\/:*?"<>|]/g, '_')
      const name = key === 'default' ? `${base}.funscript` : `${base}.${key}.funscript`
      return shareFile(id, `script:${entry.name}:${channel}`, async () => {
        const now = entryNamed(entry.name) ?? entry
        return (await axisScript(now, channel)) ?? new Blob(['{"actions":[]}'], { type: 'application/json' })
      }, name)
    }

    // ─── API 4: scripts, media and music for the plugin's own use ──────────
    async function libraryScripts(videoId: string): Promise<LibraryScript[] | null> {
      const entry = entryNamed(videoId)
      if (!entry)
        return null
      const matches = entry.remote ? await remoteScriptMatches(entry) : entry.scriptMatches
      return readLibraryScripts(entry.name, matches)
    }

    later(() => clearPictureFx(id))
    const opened = new Set<string>()
    later(() => {
      for (const url of opened) {
        if (url.startsWith('blob:'))
          URL.revokeObjectURL(url)
      }
      opened.clear()
    })
    async function openMedia(videoId: string): Promise<MediaHandle | null> {
      const entry = entryNamed(videoId)
      if (!entry)
        return null
      let url: string
      let kind: 'file' | 'hls' = 'file'
      if (entry.remote) {
        const r = entry.remote
        url = r.headers ? await proxiedStream(r.url, r.headers, r.kind) : r.url
        kind = r.kind
      }
      else {
        url = URL.createObjectURL(entry.file)
        opened.add(url)
      }
      let closed = false
      return {
        url,
        kind,
        close: () => {
          if (closed)
            return
          closed = true
          if (opened.delete(url))
            URL.revokeObjectURL(url)
        },
      }
    }

    /** A Blob a plugin hands in, as a File the soundtrack cache can know again: named by its size and a hash of its ends. */
    async function musicFile(blob: Blob): Promise<File> {
      if (blob instanceof File)
        return blob
      const ends = await new Blob([blob.slice(0, 65536), blob.slice(Math.max(0, blob.size - 65536))]).arrayBuffer()
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-1', ends))].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('')
      return new File([blob], `plugin-music-${blob.size}-${hash}`, { type: blob.type, lastModified: 0 })
    }

    async function analyseMusic(source: Blob | { video: string }, opts: { onProgress?: (f: number) => void } = {}): Promise<MusicAnalysis | null> {
      let file: File
      let durationHint: number | undefined
      if (source instanceof Blob) {
        file = await musicFile(source)
      }
      else if (source && typeof source === 'object' && typeof source.video === 'string') {
        if (!allows(access, 'library'))
          throw permissionError(manifestName, 'library', 'music.analyse({ video })')
        const entry = entryNamed(source.video)
        // A provided video streams: there is no file to read the sound from.
        if (!entry || entry.remote)
          return null
        file = entry.file
        durationHint = entry.duration ?? undefined
      }
      else {
        throw new TypeError('music.analyse takes a Blob (a File) or { video: id }')
      }
      const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null
      const timer = onProgress
        ? setInterval(() => {
            try {
              onProgress(soundtrackProgress(file))
            }
            catch {}
          }, 250)
        : null
      try {
        const a = await analyseSoundtrack(file, { durationHint })
        if (a)
          onProgress?.(1)
        return a ? analysisForPlugin(a) : null
      }
      finally {
        if (timer)
          clearInterval(timer)
      }
    }

    /** music.script's options, filled in from the user's own music motion settings. */
    function musicOptions(o: MusicScriptOptions = {}) {
      const num = (v: unknown, lo: number, hi: number, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback
      const bandLo = num(o.bandLo, 20, 600, motion.beatBandLo)
      return {
        bandLo,
        bandHi: Math.max(bandLo, num(o.bandHi, 20, 600, motion.beatBandHi)),
        maxSpm: motion.maxSpm,
        minDepth: num(o.minDepth, 0, 1, motion.minDepth),
        maxDepth: num(o.maxDepth, 0, 1, motion.maxDepth),
        depthFollows: typeof o.depthFollows === 'boolean' ? o.depthFollows : motion.musicDepthFollows,
        anchor: o.anchor === 'bottom' || o.anchor === 'centre' ? o.anchor : motion.musicAnchor,
        centre: motion.center,
      }
    }

    function scriptForMusic(analysis: MusicAnalysis, o: MusicScriptOptions = {}): { at: number, pos: number }[] {
      const actions = musicScript(analysisFromPlugin(analysis, ANALYSIS_VERSION), musicOptions(o))
      return actions.map(x => ({ at: Math.round(x.at), pos: Math.round(x.pos) }))
    }

    // ─── API 5 ─────────────────────────────────────────────────────────────
    function planForMusic(analysis: MusicAnalysis, o: MusicScriptOptions = {}): { actions: { at: number, pos: number }[], strokes: MusicStroke[] } {
      return musicPlan(analysisFromPlugin(analysis, ANALYSIS_VERSION), musicOptions(o))
    }

    async function libraryStrokes(videoId: string): Promise<StrokeProfile | null> {
      const entry = entryNamed(videoId)
      if (!entry)
        return null
      const matches = entry.remote ? await remoteScriptMatches(entry) : entry.scriptMatches
      return libraryStrokeProfile(entry.name, matches)
    }

    async function saveFile(name: string, data: Blob | string | Uint8Array, opts: { mime?: string } = {}): Promise<boolean> {
      const fileName = safeFileName(name)
      const blob = blobOf(data, typeof opts?.mime === 'string' ? opts.mime : undefined)
      // Android: its Save as screen, the share sheet where there is none.
      return saveWithDialog(blob, fileName)
    }

    // ─── Session ───────────────────────────────────────────────────────────
    const control = useSessionControlStore()

    function pluginEdge() {
      control.edge('plugin', {
        videoTime: player.videoUrl ? player.currentTime : null,
        videoName: videoName(),
      })
      toast(`${manifestName} called an edge`, { icon: 'i-carbon-temperature-hot', key: `plugin-edge-${id}` })
    }

    // ─── Items in a library video's menu ───────────────────────────────────
    function setMenu(raw: LibraryMenuItemDef[] | null) {
      const { items, dropped } = cleanMenuItems(raw)
      if (dropped)
        console.warn(`[plugin ${id}] library.menu: only the first ${MAX_MENU_ITEMS} items are kept, ${dropped} left out`)
      self().menu = markRaw(items.map((it): PluginMenuItem => ({ ...it, run: async entries => void await it.run(await videosOf(entries)) })))
    }

    // ─── Commands ──────────────────────────────────────────────────────────
    function registerCommand(def: Parameters<PluginContext['commands']['register']>[0]): boolean {
      if (!def || typeof def.id !== 'string' || !def.id || typeof def.title !== 'string' || typeof def.run !== 'function')
        throw new TypeError('commands.register takes { id, title, run, hint?, icon?, kbd? }')
      let kbd: Chord | null = null
      let ok = true
      // One key, or several to try in order: the first free one wins.
      const wanted = (Array.isArray(def.kbd) ? def.kbd : [def.kbd]).filter(k => k !== undefined && k !== null && k !== '')
      // The user picked this command's key (or none) in Settings → Keyboard.
      const pick = userKey(id, def.id)
      if (pick !== undefined) {
        kbd = pick
        ok = !wanted.length || !!kbd
      }
      else if (wanted.length) {
        const why: string[] = []
        for (const k of wanted) {
          const c = parseKbd(k)
          const taken = c && keyTaken(c, id, def.id)
          if (!c) {
            why.push(`"${String(k)}" is not a shortcut a plugin can have (a letter, digit or F1–F12, with Ctrl, Alt or Shift)`)
          }
          else if (taken) {
            why.push(`${String(k)} is already taken by ${taken}`)
          }
          else {
            kbd = c
            break
          }
        }
        if (!kbd)
          console.warn(`[plugin ${id}] ${why.join('; ')}; "${def.title}" has no shortcut`)
        ok = !!kbd
      }
      const cmd: PluginCommand = {
        id: def.id,
        title: def.title,
        hint: typeof def.hint === 'string' ? def.hint : undefined,
        icon: typeof def.icon === 'string' ? def.icon : undefined,
        kbd,
        wanted,
        byUser: pick !== undefined,
        pressed: typeof def.pressed === 'boolean' ? def.pressed : undefined,
        run: def.run,
      }
      self().commands = markRaw([...self().commands.filter(c => c.id !== def.id), cmd])
      // The user's pick beats another plugin's command that asked for the same key.
      if (pick)
        settleShortcuts()
      return ok
    }

    return Object.freeze({
      manifest: Object.freeze({ ...info.manifest, ...(info.manifest.permissions ? { permissions: [...info.manifest.permissions] } : {}) }),
      api: PLUGIN_API,
      settings: {
        get: <T>(key: string) => ({ ...defaults(self().fields), ...self().values })[key] as T,
        all: () => ({ ...defaults(self().fields), ...self().values }),
        set: (key: string, value: unknown) => void setValue(id, key, value),
        onChange(fn) {
          r.settingsListeners.add(fn)
          return later(() => r.settingsListeners.delete(fn))
        },
      },
      storage: {
        get: <T>(key: string) => pluginDb.get<T>(`data:${id}:${key}`),
        set: (key: string, value: unknown) => pluginDb.set(`data:${id}:${key}`, value),
        del: (key: string) => pluginDb.del(`data:${id}:${key}`),
      },
      ui: {
        settings(fields) {
          self().fields = markRaw([...fields])
        },
        panel(def) {
          self().panel = markRaw({ ...def })
          if (!activePanel.value)
            activePanel.value = id
        },
        openPanel() {
          activePanel.value = id
          ui.openInspector('plugins')
        },
        page: gate('stage', 'ui.page', (def: PageDef) => {
          self().page = markRaw({ ...def })
        }),
        openPage: gate('stage', 'ui.openPage', () => {
          if (self().page)
            ui.openPluginView(id)
        }),
        stage: () => stageOf(ui.view, ui.pluginView),
        showStage: gate('stage', 'ui.showStage', (view: Parameters<PluginContext['ui']['showStage']>[0]) => {
          const target = parseStage(view)
          if (!target)
            return false
          if ('plugin' in target) {
            if (!find(target.plugin)?.page || find(target.plugin)?.status !== 'on')
              return false
            ui.openPluginView(target.plugin)
          }
          else {
            ui.openView(target.view)
          }
          return true
        }),
        onStageChange(fn) {
          const stop = watch(() => stageOf(ui.view, ui.pluginView), (v) => {
            try {
              fn(v)
            }
            catch (err) {
              console.error(`[plugin ${id}] onStageChange failed`, err)
            }
          })
          return later(stop)
        },
        overlay: gate('stage', 'ui.overlay', (def: OverlayDef) => {
          if (!def || typeof def.mount !== 'function')
            throw new TypeError('ui.overlay takes { mount(el), interactive? }')
          const mine = markRaw({ mount: def.mount, interactive: !!def.interactive })
          self().overlay = mine
          // A remover for this layer only: one set after it stays.
          return later(() => {
            if (self().overlay === mine)
              self().overlay = null
          })
        }),
        // API 15. No permission: it's the plugin's own window, as its panel
        // is, which the user opens, moves and closes.
        floating(def: FloatingDef) {
          if (!def || typeof def.mount !== 'function')
            throw new TypeError('ui.floating takes { mount(el), title?, icon?, size?, aspect? }')
          const mine = markRaw(floatingDef(def))
          self().floating = mine
          // Switching the plugin off takes it away (and closes it, in deactivate).
          const unregister = later(() => {
            if (self().floating === mine)
              self().floating = null
          })
          // The plugin's own remover closes it too: there is nothing left to show.
          return () => {
            const was = self().floating === mine
            unregister()
            if (was)
              ui.closeFloating(fid)
          }
        },
        openFloating() {
          if (self().floating)
            ui.openFloating(fid)
        },
        closeFloating() {
          ui.closeFloating(fid)
        },
        floatingOpen: () => floatingShown(),
        onFloatingChange(fn) {
          const stop = watch(floatingShown, (open) => {
            try {
              fn(open)
            }
            catch (err) {
              console.error(`[plugin ${id}] onFloatingChange failed`, err)
            }
          })
          return later(stop)
        },
        openSettings() {
          focusSettings.value = id
          ui.settingsSection = 'plugins'
          ui.settingsOpen = true
        },
        style(css) {
          const el = document.createElement('style')
          el.dataset.plugin = id
          el.textContent = String(css)
          document.head.appendChild(el)
          later(() => el.remove())
        },
        theme: () => themeStore.current,
        onThemeChange(fn) {
          // A theme and an accent colour both change what the CSS variables
          // give, and a theme change is announced both ways: one call each,
          // told apart by what the look is now.
          const appearance = useAppearanceStore()
          const look = () => `${themeStore.current}|${appearance.state.accent ?? ''}`
          let seen = look()
          const changed = () => {
            const now = look()
            if (now === seen)
              return
            seen = now
            try {
              fn(themeStore.current)
            }
            catch (err) {
              console.error(`[plugin ${id}] onThemeChange failed`, err)
            }
          }
          // After the DOM has the new theme, so its CSS variables read the new colours.
          const stopTheme = watch(() => themeStore.current, changed, { flush: 'post' })
          const stopLook = onAppearanceChange(changed)
          return later(() => {
            stopTheme()
            stopLook()
          })
        },
        toast(text, opts = {}) {
          const act = opts.action
          const o: ToastOptions = { detail: opts.detail }
          if (typeof opts.duration === 'number' && opts.duration >= 0)
            o.duration = opts.duration
          if (act && typeof act.label === 'string' && typeof act.run === 'function') {
            o.action = {
              label: act.label.slice(0, 40),
              run: () => void Promise.resolve().then(() => act.run()).catch((err) => {
                console.error(`[plugin ${id}] a toast's button failed`, err)
                toast.error(`${manifestName}: ${err instanceof Error ? err.message : String(err)}`)
              }),
            }
            // A question needs longer than a note.
            o.duration ??= 12_000
          }
          if (opts.tone === 'success')
            toast.success(String(text), o)
          else if (opts.tone === 'error')
            toast.error(String(text), o)
          else
            toast(String(text), o)
        },
        status(st) {
          if (st === null || st === undefined) {
            self().note = null
            return
          }
          if (typeof st !== 'object' || typeof st.text !== 'string')
            throw new TypeError('ui.status takes { text, tone?, detail? } or null')
          const tones = ['ok', 'warn', 'error', 'busy', 'neutral'] as const
          self().note = markRaw({
            text: st.text.slice(0, 80),
            tone: tones.includes(st.tone as any) ? st.tone : 'neutral',
            detail: typeof st.detail === 'string' ? st.detail.slice(0, 300) : undefined,
          })
        },
      },
      commands: {
        register: registerCommand,
        unregister(cid: string) {
          self().commands = markRaw(self().commands.filter(c => c.id !== cid))
        },
        keyFree(k: string) {
          const c = parseKbd(k)
          if (!c || reservedBy(c) || hotkeys.ownerOf(c))
            return false
          // A key the user gave another plugin's command; this plugin's own can be moved.
          const picked = hotkeys.pickedBy(c)
          if (picked && !picked.startsWith(`${id}/`))
            return false
          // Another plugin's command holding it; its own can be moved.
          const want = chordId(c)
          return !plugins.value.some(p => p.manifest.id !== id && p.commands.some(cmd => cmd.kbd && chordId(cmd.kbd) === want))
        },
      },
      library: {
        list: gate('library', 'library.list', listLibrary),
        analyse: gate('library', 'library.analyse', analyseLibrary),
        onChange: gate('library', 'library.onChange', (fn: () => void) => {
          const stop = watch(() => library.loadedAt, () => fn())
          return later(stop)
        }),
        fingerprint: gate('library', 'library.fingerprint', fingerprint),
        info: gate('library', 'library.info', (id: string) => videoInfo(library, id)),
        media: gate('library', 'library.media', async (id: string) => {
          const v = library.videos.find(x => x.name === id)
          if (!v)
            return null
          await ensureMediaInfo(v).catch(() => {})
          return { durationS: v.duration, width: v.width ?? null, height: v.height ?? null, sizeBytes: v.remote ? null : v.file.size }
        }),
        thumbnail: gate('library', 'library.thumbnail', async (id: string) => {
          const v = library.videos.find(x => x.name === id)
          if (!v)
            return null
          await ensureThumb(v).catch(() => {})
          return v.thumbnailUrl ?? null
        }),
        tag: gate('library-edit', 'library.tag', (id: string, change: { add?: string[], remove?: string[] }) => tagVideo(library, id, change)),
        setSource: gate('library-edit', 'library.setSource', (id: string, url: string | null) => setVideoSource(library, id, url)),
        setCreator: gate('library-edit', 'library.setCreator', (id: string, name: string | null) => setVideoCreator(library, id, name)),
        provide: gate('library-source', 'library.provide', provide),
        maxProvided: MAX_PROVIDED,
        menu: gate('library', 'library.menu', setMenu),
        rescan: gate('library', 'library.rescan', () => library.rescanFresh()),
        pathOf: async (videoId: string) => {
          if (!allows(access, 'filesystem') && !allows(access, 'process-exec'))
            throw new Error(`${manifestName} can't use library.pathOf: its manifest doesn't ask for the "filesystem" or the "process-exec" permission`)
          const entry = entryNamed(videoId)
          return (entry && library.diskPathFor(entry)) || null
        },
        mediaUrl: gate('serve', 'library.mediaUrl', gate('library', 'library.mediaUrl', mediaUrl)),
        scriptUrl: gate('serve', 'library.scriptUrl', gate('library', 'library.scriptUrl', scriptUrl)),
        scripts: gate('library', 'library.scripts', libraryScripts),
        open: gate('library', 'library.open', openMedia),
        strokes: gate('library', 'library.strokes', libraryStrokes),
        clips: gate('library', 'library.clips', async () => clipsForPlugin(useClipStore().clips)),
        clipLists: gate('library', 'library.clipLists', async () => {
          const store = useClipStore()
          return clipListsForPlugin(store.lists, store.clips)
        }),
        onClipsChange: gate('library', 'library.onClipsChange', (fn: () => void) => {
          const store = useClipStore()
          const stop = watch(() => [store.clips, store.lists], () => fn(), { deep: true })
          return later(stop)
        }),
      },
      music: {
        browserBeat: gate('session', 'music.browserBeat', (): ReturnType<NonNullable<PluginContext['music']['browserBeat']>> => {
          if (motion.source !== 'music')
            return { state: 'select-music', beats: 0, bpm: 0 }
          if (safety.panicked || audiblePage.value === null || player.isPlaying)
            return { state: 'quiet', beats: 0, bpm: 0 }
          const grid = isPageBeatReady() ? getBeatGrid() : null
          return grid ? { state: 'locked', beats: grid.beats, bpm: grid.bpm, energy: grid.energy, confidence: grid.confidence } : { state: 'listening', beats: 0, bpm: 0 }
        }),
        pageHits: gate('web', 'music.pageHits', (fn: (hit: { at: number, strength: number }) => void) => {
          // Only the plugin's own pages: another plugin's page (and what plays in it) is none of its business.
          return later(onPageHit(id, (hit) => {
            if (pageOwner(hit.page) !== id)
              return
            try {
              fn({ at: hit.at, strength: hit.strength })
            }
            catch (err) {
              console.error(`[plugin ${id}] music.pageHits failed`, err)
            }
          }))
        }),
        pageState: gate('web', 'music.pageState', (): 'hearing' | 'quiet' | 'video' | 'panic' => {
          if (safety.panicked)
            return 'panic'
          if (player.isPlaying)
            return 'video'
          return pageOwner(pageBeingHeard()) === id ? 'hearing' : 'quiet'
        }),
        analyse: analyseMusic,
        script: scriptForMusic,
        plan: planForMusic,
      },
      files: {
        save: saveFile,
      },
      playback: {
        stage: gate('external', 'playback.stage', gate('session', 'playback.stage', (controls: Parameters<typeof bindStageTransport>[1]) => {
          const binding = bindStageTransport(id, controls)
          const stop = watch(() => player.isMuted ? 0 : player.volume, level => controls.volume(level), { immediate: true })
          return { refresh: binding.refresh, release: later(() => {
            stop()
            binding.release()
          }) }
        })),
        play: gate('playback', 'playback.play', async (videoId: string) => {
          const entry = library.videos.find(v => v.name === videoId)
          if (!entry)
            return false
          // On its own: when it ends, nothing else starts by itself.
          await playback.play(entry, [entry], manifestName)
          return true
        }),
        pause: gate('playback', 'playback.pause', () => playback.pause()),
        resume: gate('playback', 'playback.resume', () => playback.resume()),
        playFingerprint: gate('playback', 'playback.playFingerprint', playFingerprint),
        next: gate('playback', 'playback.next', () => playback.next()),
        previous: gate('playback', 'playback.previous', () => playback.prev()),
        external: gate('external', 'playback.external', playExternal),
        onEnded: gate('player', 'playback.onEnded', (fn: (id: string | null) => void) => {
          // A video that ran to its end: the playhead reached the duration while playing.
          let wasNearEnd = false
          const stop = watch(() => [player.currentTime, player.isPlaying, player.videoPath] as const, ([t, playing, path], old) => {
            const dur = player.videoDuration
            const near = !!dur && t >= dur - 0.6
            if (old && path !== old[2]) {
              wasNearEnd = false
              return
            }
            if (near && !wasNearEnd && (playing || old?.[1])) {
              wasNearEnd = true
              fn(path ? path.split(/[\\/]/).pop() ?? path : null)
            }
            else if (!near) {
              wasNearEnd = false
            }
          })
          return later(stop)
        }),
      },
      player: {
        state: gate('player', 'player.state', snapshot),
        script: gate('player', 'player.script', scriptNow),
        frame: gate('player', 'player.frame', (o: { maxWidth?: number, quality?: number } = {}) => playback.grabFrame(Math.max(64, Math.min(1280, o.maxWidth ?? 512)), Math.max(0.3, Math.min(0.95, o.quality ?? 0.72)))),
        onChange: gate('player', 'player.onChange', (fn: (s: PlayerSnapshot) => void) => {
          // What plays and whether it plays; not every tick of the clock.
          const stop = watch(() => [player.isPlaying, player.videoPath, player.videoDuration, scripts.hasScripts, player.playbackSpeed, player.videoWidth, player.videoHeight, player.isMuted, player.volume, player.videoKind], () => fn(snapshot()))
          return later(stop)
        }),
        clock: gate('player', 'player.clock', clockNow),
        picture: gate('player', 'player.picture', (): PictureRect | null => (player.pictureRect ? { ...player.pictureRect } : null)),
        onPicture: gate('player', 'player.onPicture', (fn: (r: PictureRect | null) => void) => {
          const stop = watch(() => player.pictureRect, r => fn(r ? { ...r } : null))
          return later(stop)
        }),
        seek: gate('playback', 'player.seek', (t: number) => {
          if (!player.videoUrl || typeof t !== 'number' || !Number.isFinite(t))
            return false
          playback.seek(t)
          return true
        }),
        setRate: gate('playback', 'player.setRate', (rate: number) => {
          if (typeof rate === 'number' && Number.isFinite(rate))
            playback.setSpeed(rate)
        }),
        isFullscreen: gate('player', 'player.isFullscreen', () => player.isFullscreen),
        setFullscreen: gate('playback', 'player.setFullscreen', async (on: boolean) => {
          // Never over the panic cover, which a fullscreen player would hide.
          if (on && safety.panicked)
            return false
          if (on)
            await hostGesture()
          return playback.setFullscreen(on === true)
        }),
        video: gate('player', 'player.video', () => (player.videoKind === 'external' || player.audioOnly ? null : playback.videoElement())),
        effects: gate('stage', 'player.effects', (fx: PictureEffects | null) => {
          setPictureFx(id, fx)
        }),
      },
      scripts: {
        current: gate('scripts', 'scripts.current', () => snapshotOf(scripts.scripts, videoName())),
        load: gate('scripts', 'scripts.load', loadScript),
        onChange: gate('scripts', 'scripts.onChange', (fn: (s: ReturnType<typeof snapshotOf>) => void) => {
          const stop = watch(() => scripts.scripts.map(s => [s.filename, s.channel, s.enabled, s.offsetMs, s.parsed.actions]), () => {
            try {
              fn(snapshotOf(scripts.scripts, videoName()))
            }
            catch (err) {
              console.error(`[plugin ${id}] scripts.onChange failed`, err)
            }
          })
          return later(stop)
        }),
      },
      motion: {
        take: gate('device', 'motion.take', takeMotion),
        direct: gate('device', 'motion.direct', directMotion),
        readout,
        filter: gate('device', 'motion.filter', setFilter),
        axes: () => {
          seesAxes('motion.axes')
          return { ...axisPosition }
        },
        output: () => {
          seesAxes('motion.output')
          return { ...axisOutput }
        },
        rest: () => {
          seesAxes('motion.rest')
          return restPositions(useDeviceStore().axisConfigs)
        },
        onAxis: (fn: (axis: string, pos: number, inMs: number) => void) => {
          seesAxes('motion.onAxis')
          if (typeof fn !== 'function')
            throw new TypeError('motion.onAxis takes a function')
          let failed = false
          return later(addAxisListener((axis, pos, inMs) => {
            try {
              fn(axis, Math.max(0, Math.min(1, pos)), inMs)
            }
            catch (err) {
              // Said once: it runs many times a second.
              if (!failed)
                console.error(`[plugin ${id}] motion.onAxis failed`, err)
              failed = true
            }
          }))
        },
      },
      heart: {
        reading: gate('heart', 'heart.reading', heartReading),
        onReading: gate('heart', 'heart.onReading', (fn: Parameters<PluginContext['heart']['onReading']>[0]) => {
          const stop = onHeartReading((r) => {
            try {
              fn(r)
            }
            catch (err) {
              console.error(`[plugin ${id}] heart.onReading failed`, err)
            }
          })
          return later(stop)
        }),
        provide: gate('heart', 'heart.provide', (name: string) => {
          const source = supplyHeartRate(String(name ?? manifestName))
          const drop = later(() => source.close())
          return { push: (bpm: number) => source.push(Number(bpm)), close: drop }
        }),
      },
      achievements: {
        define(list) {
          useAchievementStore().pluginDefine(id, manifestName, list)
        },
        unlock: (aid: string) => useAchievementStore().pluginUnlock(id, String(aid)),
        progress(aid: string, value: number) {
          useAchievementStore().pluginProgress(id, String(aid), Number(value))
        },
        unlocked: () => ({ ...(useAchievementStore().saved.plugins[id]?.unlocked ?? {}) }),
      },
      safety: {
        panicked: () => safety.panicked,
        onPanic(fn) {
          const stop = watch(() => safety.panicked, (on) => {
            if (on)
              fn()
          })
          return later(stop)
        },
        onResume(fn) {
          const stop = watch(() => safety.panicked, (on, was) => {
            if (!on && was)
              fn()
          })
          return later(stop)
        },
      },
      net: {
        fetch: gate('network', 'net.fetch', pluginFetch),
        socketAvailable: socketsAvailable(),
        socket: gate('socket', 'net.socket', async (o: { host: string, port: number }) => {
          const sock = await openSocket(o)
          // Closed with the plugin; once closed, nothing to do then.
          const drop = later(() => sock.close())
          sock.onClose(() => drop())
          return sock
        }),
      },
      fs: pluginFs(id, (call, fn) => gate('filesystem', call, fn)),
      process: pluginProcess(id, manifestName, (call, fn) => gate('process-exec', call, fn), later),
      http: {
        available: servingAvailable(),
        serve: gate('serve', 'http.serve', serve),
        url: () => (servedUrl && baseUrl() ? servedUrl : null),
        urls: () => (servedUrl ? baseUrls().map(b => `${b}/plugins/${id}/`) : []),
        rootAliases: () => aliasesOf(id),
        stop: gate('serve', 'http.stop', () => {
          servedUrl = null
          void unserve(id)
        }),
      },
      session: {
        edge: gate('session', 'session.edge', pluginEdge),
        endEdge: gate('session', 'session.endEdge', () => {
          if (!safety.panicked && control.phase !== 'idle')
            control.release()
        }),
        edgeState: gateRead('session.edgeState', () => ({ phase: control.phase, remainingSec: control.remainingSec, holdBack: control.holdBack, effective: control.effectiveIntensity, enabled: control.settings.enabled })),
        onEdge: gateRead('session.onEdge', (fn: (e: { at: number, videoTime: number | null, byPlugin: boolean }) => void) => {
          let seen = control.edges.length
          const stop = watch(() => control.edges.length, (n) => {
            for (const e of control.edges.slice(n < seen ? 0 : seen, n)) {
              try {
                fn({ at: e.at, videoTime: e.videoTime, byPlugin: e.source === 'plugin' })
              }
              catch (err) {
                console.error(`[plugin ${id}] session.onEdge failed`, err)
              }
            }
            seen = n
          })
          return later(stop)
        }),
        onFinish: gateRead('session.onFinish', (fn: (e: { at: number, videoTime: number | null }) => void) => {
          const stop = watch(() => control.lastFinish, (f) => {
            if (!f)
              return
            try {
              fn({ at: f.at, videoTime: f.videoTime })
            }
            catch (err) {
              console.error(`[plugin ${id}] session.onFinish failed`, err)
            }
          })
          return later(stop)
        }),
        intensity: {
          // 0.1–1 for plugins written before API 11, as they expect; from 11 the whole knob, to 2.
          get: gateRead('session.intensity.get', () => Math.min(top, control.intensityScale)),
          set: gate('session', 'session.intensity.set', (level: number) => rampIntensity(id, manifestName, level, Math.min(top, clampLimit(intensityMax.value)))),
          restore: gate('session', 'session.intensity.restore', (): number | null => {
            const mark = knobBefore.get(id)
            // Never moved it, or the user turned it since: it is theirs, leave it.
            if (!mark || !stillPlugins(id, control.intensityScale)) {
              knobBefore.delete(id)
              return null
            }
            if (Math.abs(control.intensityScale - mark.level) <= 0.004) {
              knobBefore.delete(id)
              return mark.level
            }
            return rampIntensity(id, manifestName, mark.level, Math.max(mark.level, clampLimit(intensityMax.value)), true)
          }),
          max: gateRead('session.intensity.max', () => Math.min(top, clampLimit(intensityMax.value))),
          onChange: gateRead('session.intensity.onChange', (fn: (level: number) => void) => {
            const stop = watch(() => Math.min(top, control.intensityScale), (v) => {
              try {
                fn(v)
              }
              catch (err) {
                console.error(`[plugin ${id}] session.intensity.onChange failed`, err)
              }
            })
            return later(stop)
          }),
        },
      },
      webview: {
        available: !!desktop?.web,
        create: gate('web', 'webview.create', (opts?: WebViewOptions) => {
          const view = createWebview(id, opts)
          // Its pages close with it.
          later(() => view.destroy())
          return view
        }),
      },
      asset: (path: string) => urls.get(path.replace(/^\.?\//, '')) ?? null,
      // eslint-disable-next-line no-console
      log: (...args: unknown[]) => console.log(`[plugin ${id}]`, ...args),
    } satisfies PluginContext)
  }

  /**
   * The context a plugin with this manifest would get, without a package to
   * run: for tests of what the API lets through. `stop` switches it off.
   */
  function contextFor(manifest: PluginManifest): { ctx: PluginContext, stop: () => void } {
    const id = manifest.id
    deactivate(id)
    plugins.value = plugins.value.filter(p => p.manifest.id !== id)
    plugins.value.push({ manifest, installedAt: 0, size: 0, source: null, enabled: true, status: 'on', error: null, fields: null, panel: null, page: null, overlay: null, floating: null, commands: [], values: {}, dev: null })
    const r: Running = { urls: [], cleanups: [], deactivate: null, settingsListeners: new Set() }
    running.set(id, r)
    return { ctx: makeContext(find(id)!, r, new Map()), stop: () => deactivate(id) }
  }

  // Panic releases whatever a plugin holds, before its own onPanic runs.
  const safety = useSafetyStore()
  watch(() => safety.panicked, (on) => {
    if (on)
      motionHolder.value?.release()
  }, { flush: 'sync' })

  // A Stop takes the stroke back too, so the user's next Start never carries
  // on with what a plugin had set.
  const stroke = useMotionStore()
  watch(() => stroke.pluginsHeld, (held) => {
    const holder = motionHolder.value
    if (held && holder) {
      stroke.noteHeld(holder.id)
      holder.release()
    }
  }, { flush: 'sync' })

  /** The user stops one plugin: it lets go now and stays off the stroke until allowed. */
  function stopPlugin(id: string) {
    stroke.stopPlugin(id)
    if (motionHolder.value?.id === id)
      motionHolder.value.release()
  }

  // Panic has the last word on every plugin-driven axis, without waiting for
  // its plugin: each is parked and given back, so nothing more is sent on it
  // and panic's own command home stands. Resuming restarts nothing.
  watch(() => safety.panicked, (on) => {
    if (!on)
      return
    const device = useDeviceStore()
    for (const [channel, h] of Object.entries(useMotionStore().heldAxes)) {
      try {
        parkAxisRun(h.run, device.axisConfigs[channel]?.defaultPos ?? 0.5)
        h.releasing = true
      }
      catch {}
    }
  }, { flush: 'sync' })

  // An axis switched off, or all output off, is stilled: switching it back on restarts nothing.
  const outputDevice = useDeviceStore()
  watch(() => outputDevice.deviceEnabled ? outputDevice.enabledAxes.map(a => a.channel).join(' ') : '', (on) => {
    const live = new Set(on.split(' '))
    for (const [channel, held] of Object.entries(useMotionStore().heldAxes)) {
      if (!live.has(channel))
        stillAxisRun(held.run)
    }
  }, { flush: 'sync' })

  // ─── Sources (the plugin store) ───────────────────────────────────────────

  // The store index as last read from playhound's repository: community
  // plugins, official ones newer than this copy, trusted authors. trustOf goes by it.
  const storedList = (key: string) => {
    const list = useLocalStorage<string[]>(key, [])
    if (!Array.isArray(list.value) || list.value.some(v => typeof v !== 'string'))
      list.value = []
    return list
  }
  const communityList = storedList(KEYS.pluginCommunity.key)
  const officialList = storedList(KEYS.pluginOfficialListed.key)
  const trustedList = storedList(KEYS.pluginTrusted.key)
  setCommunitySources(communityList.value)
  setTrustedOwners(trustedList.value)
  /** The official plugins: the built-in ones, then those the index names. */
  const officialSources = computed(() => [...new Set([...DEFAULT_SOURCES, ...officialList.value])])
  /** What the store lists out of the box: the official plugins, then the community ones. */
  const listed = () => [...new Set([...officialSources.value, ...COMMUNITY_SOURCES, ...communityList.value])]

  const sourceList = useLocalStorage<string[]>(KEYS.pluginSources.key, listed())
  // New official and community plugins join the list of someone who already has one, once.
  function offerListed(fresh = false) {
    let seen: string[] | null = null
    try {
      seen = JSON.parse(localStorage.getItem(KEYS.pluginDefaultsSeen.key) ?? 'null')
    }
    catch {}
    const r = addNewDefaults(sourceList.value, fresh ? listed() : Array.isArray(seen) ? seen : null, listed())
    if (r.list.length !== sourceList.value.length)
      sourceList.value = r.list
    localStorage.setItem(KEYS.pluginDefaultsSeen.key, JSON.stringify(r.seen))
  }
  offerListed(localStorage.getItem(KEYS.pluginSources.key) === null)

  /** Read the store index again; a failure keeps the one read before. */
  async function refreshCommunity() {
    try {
      const res = await pluginFetch(COMMUNITY_INDEX_URL)
      if (!res.ok)
        return
      const index = readStoreIndex(await res.json())
      const same = (a: string[], b: string[]) => a.join('\n') === b.join('\n')
      if (!same(index.community, communityList.value)) {
        communityList.value = index.community
        setCommunitySources(index.community)
      }
      if (!same(index.official, officialList.value))
        officialList.value = index.official
      if (!same(index.trusted, trustedList.value)) {
        trustedList.value = index.trusted
        setTrustedOwners(index.trusted)
      }
      offerListed()
    }
    catch {}
  }
  const checkedAt = useLocalStorage<number>(KEYS.pluginsChecked.key, 0)
  const sources = ref<Record<string, SourceState>>({})

  /** A source's entry: the reactive one, so the page sees each change. */
  function sourceFor(repo: string): SourceState {
    if (!sources.value[repo])
      sources.value[repo] = { repo, status: 'idle', error: '', release: null, checkedAt: 0 }
    return sources.value[repo]
  }

  // The releases as last checked come back from the cache, so the store
  // opens with them (and shows them offline) while a check runs.
  let cacheLoad: Promise<void> | null = null
  function loadSourceCache(): Promise<void> {
    cacheLoad ??= loadReleases().then((kept) => {
      for (const repo of sourceList.value) {
        const k = kept[repo]
        const s = sourceFor(repo)
        if (k && !s.checkedAt) {
          s.release = k.release
          s.error = k.error
          s.status = k.error ? 'error' : k.release ? 'ok' : 'idle'
          s.checkedAt = k.checkedAt
        }
      }
    })
    return cacheLoad
  }
  function keepSources() {
    const all: Record<string, { release: SourceRelease | null, error: string, checkedAt: number }> = {}
    for (const repo of sourceList.value) {
      const s = sources.value[repo]
      if (s?.checkedAt)
        all[repo] = { release: s.release, error: s.error, checkedAt: s.checkedAt }
    }
    void saveReleases(all)
  }

  /** Check one source. A failed check keeps the release seen before, and says why. */
  async function checkOne(repo: string) {
    const s = sourceFor(repo)
    s.status = 'checking'
    try {
      s.release = await fetchRelease(pluginFetch, repo)
      s.error = ''
      s.status = 'ok'
    }
    catch (err) {
      s.status = 'error'
      s.error = err instanceof Error ? err.message : String(err)
      // Gone or no longer a plugin: nothing to offer.
      if (err instanceof SourceError && (err.kind === 'not-found' || err.kind === 'no-release' || err.kind === 'no-zip'))
        s.release = null
    }
    s.checkedAt = Date.now()
  }

  /** The Plugins page opened: what was kept shows at once, and a check runs if the last one is a while ago. */
  async function refreshSources() {
    await loadSourceCache()
    if (Date.now() - checkedAt.value >= PAGE_CHECK_MS || sourceList.value.some(r => !sources.value[r]?.checkedAt))
      await checkSources()
  }

  /** Whether a check is running. */
  const checking = computed(() => sourceList.value.some(r => sources.value[r]?.status === 'checking'))

  /** The installed plugin a source's release is (by manifest id, or by where it was installed from). */
  function installedFrom(s: SourceState): PluginInfo | undefined {
    const id = s.release?.manifest?.id
    return plugins.value.find(p => (id && p.manifest.id === id) || p.source === s.repo)
  }

  /** A newer release than the installed one. */
  function updateFor(s: SourceState): SourceRelease | null {
    const p = installedFrom(s)
    return p && s.release && newer(s.release.version, p.manifest.version) ? s.release : null
  }

  async function checkSources() {
    checkedAt.value = Date.now()
    await Promise.all([loadSourceCache(), refreshCommunity()])
    await Promise.all(sourceList.value.map(checkOne))
    keepSources()
  }

  /**
   * Follow a repository: "owner/repo" or a GitHub link. It's checked first:
   * one that isn't there, or has no release with a plugin zip, isn't added,
   * and the error says which. When GitHub can't be asked right now it's added
   * anyway and checked again later. Returns the repo as followed.
   */
  async function addSource(input: string): Promise<string> {
    if (!input.trim())
      throw new Error('Paste a GitHub repository: owner/repo, or its github.com link')
    const repo = parseRepo(input)
    if (!repo)
      throw new Error('That isn\'t a GitHub repository. Paste owner/repo (like whatmekota/playmate) or its github.com link.')
    const have = sourceList.value.find(r => r.toLowerCase() === repo.toLowerCase())
    if (have)
      return have
    const s: SourceState = { repo, status: 'checking', error: '', release: null, checkedAt: 0 }
    try {
      s.release = await fetchRelease(pluginFetch, repo)
      s.status = 'ok'
    }
    catch (err) {
      if (!(err instanceof SourceError) || err.kind === 'not-found' || err.kind === 'no-release' || err.kind === 'no-zip' || err.kind === 'other')
        throw err
      s.status = 'error'
      s.error = err.message
    }
    s.checkedAt = Date.now()
    sources.value[repo] = s
    sourceList.value = [...sourceList.value, repo]
    keepSources()
    return repo
  }

  function removeSource(repo: string) {
    sourceList.value = sourceList.value.filter(r => r !== repo)
    delete sources.value[repo]
    keepSources()
  }

  /**
   * Download a source's latest release and install it (or update the
   * installed one); null if the user said no. `agreed`: see install().
   */
  async function installFromSource(repo: string, agreed?: PluginManifest): Promise<PluginInfo | null> {
    const s = sourceFor(repo)
    const rel = s.release ?? await fetchRelease(pluginFetch, repo)
    s.release = rel
    const res = await pluginFetch(rel.zipUrl)
    if (!res.ok)
      throw new Error(`Download failed: ${res.status}`)
    return install(new Uint8Array(await res.arrayBuffer()), repo, agreed)
  }

  /** At startup: look at the sources once a day, and say if something can be updated. */
  async function checkDaily() {
    if (Date.now() - checkedAt.value < CHECK_EVERY_MS)
      return
    await checkSources()
    const ups = Object.values(sources.value).map(s => ({ s, rel: updateFor(s) })).filter(x => x.rel)
    if (ups.length) {
      const ui = useUiStore()
      toast(ups.length === 1 ? `${installedFrom(ups[0].s)?.manifest.name ?? ups[0].s.repo} ${ups[0].rel!.version} is out` : `${ups.length} plugin updates are out`, {
        icon: 'i-carbon-application',
        action: { label: 'Plugins', run: () => {
          focusTab.value = 'updates'
          ui.settingsSection = 'plugins'
          ui.settingsOpen = true
        } },
        duration: 8000,
      })
    }
  }

  /** A file of an installed (or dev) plugin's package, for the store's icon and screenshots. */
  async function pluginFile(id: string, path: string): Promise<Blob | null> {
    const pkg = devPackages.get(id) ?? await pluginDb.get<StoredPackage>(`pkg:${id}`).catch(() => undefined)
    return pkg?.files[path.replace(/^\.?\//, '')] ?? null
  }

  /** Plugins that are on and have a panel, in the order they're listed. */
  const panels = computed(() => plugins.value.filter(p => p.panel && p.status === 'on'))
  /** The panel the Plugins drawer shows: the chosen one, else the first. */
  const shownPanel = computed(() => panels.value.find(p => p.manifest.id === activePanel.value) ?? panels.value[0] ?? null)

  /** Plugins that are on and have a stage page, in the order they're listed. */
  const pages = computed(() => plugins.value.filter(p => p.page && p.status === 'on'))

  /** Plugins that are on and draw over the video. */
  const overlays = computed(() => plugins.value.filter(p => p.overlay && p.status === 'on'))

  /** Plugins that are on and have a floating window (API 15), open or not. */
  const floatings = computed(() => plugins.value.filter(p => p.floating && p.status === 'on'))

  /** Plugins that are on and have commands, with them. */
  const commandGroups = computed(() => plugins.value.filter(p => p.status === 'on' && p.commands.length))

  /** Plugins that are on and add items to a library video's menu, with them. */
  const menuGroups = computed(() => plugins.value.filter(p => p.status === 'on' && p.menu?.length))

  /** Run a plugin's menu item on these videos, saying so if it fails. A plugin switched off since the menu opened does nothing. */
  function runMenuItem(p: PluginInfo, item: PluginMenuItem, entries: VideoEntry[]): Promise<void> {
    if (p.status !== 'on' || !running.has(p.manifest.id) || !entries.length)
      return Promise.resolve()
    return Promise.resolve().then(() => item.run(entries)).catch((err) => {
      console.error(`[plugin ${p.manifest.id}] menu item ${item.id} failed`, err)
      toast.error(`${item.label} failed`, { detail: `${p.manifest.name}: ${err instanceof Error ? err.message : String(err)}` })
    })
  }

  return {
    plugins,
    panels,
    shownPanel,
    pages,
    overlays,
    floatings,
    commandGroups,
    menuGroups,
    runMenuItem,
    activePanel,
    focusSettings,
    focusTab,
    ready,
    loaded,
    start,
    install,
    pendingInstall,
    answerInstall,
    remove,
    setEnabled,
    setValue,
    motionHolder,
    stopPlugin,
    intensityMax,
    knobHolder,
    contextFor,
    runCommand,
    runShortcut,
    loadFromFolder,
    reloadDev,
    unloadDev,
    devFailed,
    retryDev,
    forgetFailedDev,
    sourceList,
    officialSources,
    sources,
    checkSources,
    refreshSources,
    checking,
    checkedAt,
    pluginFile,
    addSource,
    removeSource,
    installFromSource,
    installedFrom,
    updateFor,
    checkDaily,
  }
})
