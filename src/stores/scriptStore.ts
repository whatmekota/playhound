import type { FunscriptAction, ParsedAxis } from '~/lib/funscriptParser'
import type { VideoMeta } from '~/lib/idb'
import type { TakeChoice } from '~/lib/scriptTakes'
import type { SavedTweaks, ScriptTweaks } from '~/lib/scriptTweaks'
import { defineStore } from 'pinia'
import { computed, markRaw, ref, toRaw, watch } from 'vue'
import { isEstimChannel } from '~/lib/axisMap'
import { videoMetaDb } from '~/lib/idb'
import { activeMainTake, cleanTakeName, playMainTake, readTakeChoice, takeIdOf, withTakeChoice } from '~/lib/scriptTakes'
import { applyTweaks, DEFAULT_TWEAKS, isDefaultTweaks, normaliseTweaks, repeats, shapeIsIdentity } from '~/lib/scriptTweaks'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'

export interface ScriptFile {
  path: string
  filename: string
  channel: string
  axisKey: string
  label: string
  enabled: boolean
  isAlt: boolean
  altName: string
  offsetMs: number
  /**
   * What plays: `source` with this video's tweaks applied. Everything that
   * drives a device, draws the script or hands it to a plugin reads this.
   */
  parsed: ParsedAxis
  /**
   * The axis as written, or as edited in the script editor: what Save
   * writes. Set by the store when missing (the same object as `parsed`
   * until a tweak or an edit makes them differ).
   */
  source?: ParsedAxis
  /** The file it was read from, for saving back. Absent for plugin and generated scripts. */
  file?: File
  /** Where Save writes when it is not next to `file` (after Save as). */
  handle?: FileSystemFileHandle
  /** Edited and not saved yet. */
  edited?: boolean
}

/** Every new version of a script gets a number, so caches keyed on it know it changed. */
let revSeq = 0
export const nextRev = () => ++revSeq

/**
 * Scripts are replaced whole, never changed in place, so their points are
 * kept out of Vue's reach: with every point reactive, each reader of a
 * 60k-point script walked 60k proxies, and every edit took half a second.
 * Swapping `parsed` or `source` for a new object is still seen.
 */
const frozen = (a: ParsedAxis): ParsedAxis => markRaw(toRaw(a))

export function sourceOf(s: ScriptFile): ParsedAxis {
  return s.source ?? s.parsed
}

export const useScriptStore = defineStore('script', () => {
  const scripts = ref<ScriptFile[]>([])
  const autoDetected = ref(false)

  /** What drives the devices: the scripts that are on, without restim's e-stim scripts. */
  const activeScripts = computed(() => scripts.value.filter(s => s.enabled && !isEstimChannel(s.channel)))
  /** restim's scripts that are on ("Track.volume.funscript"…): they shape the e-stim signal only (useEstim). */
  const estimScripts = computed(() => scripts.value.filter(s => s.enabled && isEstimChannel(s.channel)))
  const hasScripts = computed(() => scripts.value.length > 0)
  const primaryScript = computed(() =>
    scripts.value.find(s => s.channel === 'L0' && s.enabled && !s.isAlt)
    ?? scripts.value.find(s => s.channel === 'L0' && s.enabled)
    ?? activeScripts.value[0] ?? null,
  )

  // ─── Tweaks ─────────────────────────────────────────────────────────────
  /** The video (file name) the tweaks belong to; they are saved under it. */
  const tweakVideo = ref<string | null>(null)
  /** This video's tweaks, by channel. Channels with nothing set are absent. */
  const tweaks = ref<Record<string, ScriptTweaks>>({})
  /**
   * The video's take choice (lib/scriptTakes): the take picked as its main
   * one, and names given to takes. Only what the Scripts panel shows and
   * which take plays when the video opens; the files are never renamed.
   * Read with the tweaks (useTweaksFor), from the same saved info.
   */
  const takeChoice = ref<TakeChoice>({ mainTake: null, names: {} })

  function tweaksFor(channel: string): ScriptTweaks {
    return tweaks.value[channel] ?? { ...DEFAULT_TWEAKS }
  }

  const isTweaked = (channel: string) => !!tweaks.value[channel] && !isDefaultTweaks(tweaks.value[channel])
  const anyTweaked = computed(() => scripts.value.some(s => isTweaked(s.channel)))
  const anyEdited = computed(() => scripts.value.some(s => s.edited))

  /**
   * The video's length, ms, once the player knows it (0 before): a repeated
   * stretch fills up to it. Read from the player rather than handed in, so
   * it follows wherever the length comes from (a file, a stream, a headset).
   */
  const player = usePlayerStore()
  const videoMs = computed(() => {
    const d = player.videoDuration
    return Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : 0
  })

  /**
   * The take of `channel` whose script others play: the one playing, else
   * the main one. Null when the channel is not loaded.
   */
  function takeOf(channel: string, list: ScriptFile[]): ScriptFile | null {
    const takes = list.filter(x => x.channel === channel)
    return takes.find(x => x.enabled) ?? takes.find(x => !x.isAlt) ?? takes[0] ?? null
  }

  /**
   * What an axis's tweaks are applied to: another loaded axis's script when
   * it plays one, else its own. Always the other's script as written (or as
   * edited), never what that axis plays, so two axes playing each other's
   * scripts swap them instead of going round in a loop. An axis that is not
   * loaded on this video leaves this one on its own script.
   */
  function inputOf(s: ScriptFile, t: ScriptTweaks, list: ScriptFile[]): readonly FunscriptAction[] {
    const other = t.plays && t.plays !== s.channel ? takeOf(t.plays, list) : null
    return toRaw(sourceOf(other ?? s)).actions
  }

  /** What plays for `s` under `t`: a new axis, so caches keyed on its version see the change. */
  function shaped(s: ScriptFile, t: ScriptTweaks, list: ScriptFile[]): ParsedAxis {
    const src = toRaw(sourceOf(s))
    const actions = applyTweaks(inputOf(s, t, list), t, {
      videoMs: videoMs.value,
      // Humanising plays the same every time for this video and axis.
      seed: `${tweakVideo.value ?? ''}\u0000${s.channel}`,
      // What Filler and Rebound add stays under the speed ceiling as it is
      // now. Read here only (when a script loads, or a tweak or the script
      // changes), never watched: a programme moves the ceiling at every
      // phase, and a Handy would be sent the whole script again mid-play.
      maxSpm: t.filler || t.rebound ? useMotionStore().maxSpm : undefined,
    }) as FunscriptAction[]
    return frozen({
      ...src,
      actions,
      duration: actions.length ? actions[actions.length - 1].at : 0,
      rev: nextRev(),
    })
  }

  /** Recompute what plays from the source and the tweaks. Keeps `parsed` as is when nothing changes it. */
  function applyTo(s: ScriptFile) {
    s.source ??= frozen(s.parsed)
    const src = toRaw(s.source)
    const t = tweaks.value[s.channel]
    s.offsetMs = t?.offsetMs ?? 0
    if (!t || shapeIsIdentity(t)) {
      if (toRaw(s.parsed) !== src)
        s.parsed = src
      return
    }
    s.parsed = shaped(s, t, scripts.value)
  }

  /** The axes that play `channel`'s script follow it when what it says, or which take plays, changes. */
  function refollow(channel: string) {
    scripts.value.filter(s => s.channel !== channel && tweaks.value[s.channel]?.plays === channel).forEach(applyTo)
  }

  function prepare(list: ScriptFile[]) {
    for (const s of list) {
      s.parsed = frozen(s.parsed)
      s.source = s.source ? frozen(s.source) : s.parsed
    }
    // Every source first, so an axis playing another's script finds it in the new list.
    for (const s of list) {
      // Through the same rules as a change, so a new list plays tweaked from the start.
      const t = tweaks.value[s.channel]
      s.offsetMs = t?.offsetMs ?? s.offsetMs ?? 0
      if (t && !shapeIsIdentity(t))
        s.parsed = shaped(s, t, list)
    }
    return list
  }

  // The length arrives after the scripts (when the video's metadata loads):
  // a repeated stretch then reaches the real end. Going back to 0 is a new
  // video on its way, whose scripts are prepared afresh.
  watch(videoMs, (ms) => {
    if (ms)
      scripts.value.filter(s => repeats(tweaks.value[s.channel])).forEach(applyTo)
  })
  /**
   * A repeated stretch is waiting for that length: what plays until then is
   * a first go that ends with the script. A device that takes the whole
   * script at once (the Handy over WiFi) waits for the real one rather than
   * upload twice.
   */
  const awaitingLength = computed(() => !videoMs.value && scripts.value.some(s => repeats(tweaks.value[s.channel])))

  /**
   * Writes to a video's saved info, one after another: each reads what is
   * there and changes its own part, so the tweaks and the takes never write
   * over each other's.
   */
  let metaWrites: Promise<void> = Promise.resolve()
  function saveMeta(video: string, change: (stored: VideoMeta) => VideoMeta, what: string): Promise<void> {
    metaWrites = metaWrites.then(async () => {
      try {
        await videoMetaDb.set(video, change((await videoMetaDb.get(video)) ?? {}))
      }
      catch (err) {
        console.warn(`Could not save ${what}`, err)
      }
    })
    return metaWrites
  }

  // One pending write per video: switching videos must not drop the last one's.
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Write this video's tweaks into its saved info, a moment after the last change. */
  function persist() {
    const video = tweakVideo.value
    if (!video)
      return
    const snapshot: SavedTweaks = {}
    for (const [ch, t] of Object.entries(tweaks.value)) {
      if (!isDefaultTweaks(t))
        snapshot[ch] = { ...t }
    }
    clearTimeout(saveTimers.get(video))
    saveTimers.set(video, setTimeout(() => {
      saveTimers.delete(video)
      void saveMeta(video, (stored) => {
        const next = { ...stored, scriptTweaks: Object.keys(snapshot).length ? snapshot : undefined }
        if (!next.scriptTweaks)
          delete next.scriptTweaks
        return next
      }, 'script tweaks')
    }, 300))
  }

  function setTweaks(channel: string, patch: Partial<ScriptTweaks>) {
    const next = normaliseTweaks({ ...tweaksFor(channel), ...patch }, channel)
    if (isDefaultTweaks(next)) {
      const { [channel]: _gone, ...rest } = tweaks.value
      tweaks.value = rest
    }
    else {
      tweaks.value = { ...tweaks.value, [channel]: next }
    }
    scripts.value.filter(s => s.channel === channel).forEach(applyTo)
    persist()
  }

  /** Back to the script as written: one channel, or every one. */
  function resetTweaks(channel?: string) {
    if (channel)
      return setTweaks(channel, DEFAULT_TWEAKS)
    tweaks.value = {}
    scripts.value.forEach(applyTo)
    persist()
  }

  /**
   * Switch to what is saved for `video` (its tweaks, and which take is its
   * main one), before its scripts are set, so they play as they should from
   * the first moment (the Handy uploads once, not twice). Scripts already
   * loaded are re-applied unless `reapply` is false (they are the last
   * video's, about to be replaced).
   */
  async function useTweaksFor(video: string | null, reapply = true) {
    tweakVideo.value = video
    let loaded: Record<string, ScriptTweaks> = {}
    let choice: TakeChoice = { mainTake: null, names: {} }
    if (video) {
      try {
        const meta = await videoMetaDb.get(video)
        const saved = meta?.scriptTweaks
        if (saved && typeof saved === 'object') {
          for (const [ch, t] of Object.entries(saved)) {
            const n = normaliseTweaks(t, ch)
            if (!isDefaultTweaks(n))
              loaded[ch] = n
          }
        }
        choice = readTakeChoice(meta)
      }
      catch {
        loaded = {}
      }
    }
    // A newer video took over while this one was being read.
    if (tweakVideo.value !== video)
      return
    tweaks.value = loaded
    takeChoice.value = choice
    if (reapply)
      scripts.value.forEach(applyTo)
  }

  // ─── Takes ──────────────────────────────────────────────────────────────
  /**
   * The take a loaded script belongs to (takeIdOf), for one of the video's
   * own scripts: found next to it, not loaded by hand, a plugin's or
   * generated. Null otherwise: no choice is kept for it.
   */
  function takeIdOfScript(s: ScriptFile): string | null {
    return autoDetected.value && s.file && tweakVideo.value ? takeIdOf(s.filename, tweakVideo.value) : null
  }

  /** The picked main take, while one of the loaded scripts is of it; null for the usual one. */
  const mainTakeNow = computed(() =>
    autoDetected.value && tweakVideo.value ? activeMainTake(scripts.value.filter(s => s.file), tweakVideo.value, takeChoice.value.mainTake) : null)

  /**
   * Whether a script is of the video's main take: the picked one, or with
   * none picked, a script the library paired as main.
   */
  function isMainTake(s: ScriptFile): boolean {
    return mainTakeNow.value === null ? !s.isAlt : takeIdOfScript(s) === mainTakeNow.value
  }

  /** The name given to a script's take here, or '' for none. */
  function takeNameOf(s: ScriptFile): string {
    const id = takeIdOfScript(s)
    return id === null ? '' : takeChoice.value.names[id] ?? ''
  }

  function saveTakeChoice() {
    const video = tweakVideo.value
    if (!video)
      return Promise.resolve()
    const choice: TakeChoice = { mainTake: takeChoice.value.mainTake, names: { ...takeChoice.value.names } }
    return saveMeta(video, stored => withTakeChoice(stored, choice), 'the main take')
  }

  /**
   * Make `s`'s take the video's main take: it plays now, on every axis it
   * has, and again whenever the video opens. The usual one (the take the
   * library pairs as main) is kept as no choice at all. Axes it has no
   * script for play what they would on opening; the rest are left as they are.
   */
  function setMainTake(s: ScriptFile): Promise<void> {
    const video = tweakVideo.value
    const id = takeIdOfScript(s)
    if (!video || id === null)
      return Promise.resolve()
    const take = scripts.value.filter(x => takeIdOfScript(x) === id)
    const before = mainTakeNow.value
    const channels = new Set(take.map(x => x.channel))
    if (before !== null) {
      for (const x of scripts.value) {
        if (takeIdOfScript(x) === before)
          channels.add(x.channel)
      }
    }
    takeChoice.value = { ...takeChoice.value, mainTake: take.every(x => !x.isAlt) ? null : id }
    playMainTake(scripts.value.filter(x => x.file), video, takeChoice.value.mainTake ?? id, channels)
    channels.forEach(refollow)
    return saveTakeChoice()
  }

  /** Give `s`'s take a name of its own for this video; '' goes back to the name from its file. */
  function setTakeName(s: ScriptFile, name: string): Promise<void> {
    const id = takeIdOfScript(s)
    if (id === null)
      return Promise.resolve()
    const { [id]: _was, ...names } = takeChoice.value.names
    const clean = cleanTakeName(name)
    takeChoice.value = { ...takeChoice.value, names: clean ? { ...names, [id]: clean } : names }
    return saveTakeChoice()
  }

  // Offsets are changed in several places (the dock, the Scripts inspector)
  // by writing `offsetMs`; they belong to the video's tweaks, so follow them
  // there, and keep every take of an axis on the same offset.
  watch(() => scripts.value.map(s => s.offsetMs), () => {
    const seen = new Set<string>()
    for (const s of scripts.value) {
      if (seen.has(s.channel))
        continue
      const want = tweaks.value[s.channel]?.offsetMs ?? 0
      const changed = scripts.value.find(x => x.channel === s.channel && x.offsetMs !== want)
      if (changed) {
        seen.add(s.channel)
        setTweaks(s.channel, { offsetMs: changed.offsetMs })
      }
    }
  })

  // ─── Edits ──────────────────────────────────────────────────────────────
  /**
   * Replace what an axis says (the script editor). The tweaks are applied on
   * top as usual, so the device plays the edit at once.
   */
  function setSourceActions(s: ScriptFile, actions: FunscriptAction[], edited = true) {
    const src = toRaw(sourceOf(s))
    s.source = frozen({ ...src, actions, duration: actions.length ? actions[actions.length - 1].at : 0, rev: nextRev() })
    s.edited = edited
    applyTo(s)
    refollow(s.channel)
  }

  // ─── Loading ────────────────────────────────────────────────────────────
  function setScripts(newScripts: ScriptFile[]) {
    scripts.value = prepare(newScripts)
    autoDetected.value = false
  }

  /** A video's own scripts, found next to it: its picked main take plays (useTweaksFor read which). */
  function setAutoDetected(newScripts: ScriptFile[]) {
    if (tweakVideo.value && takeChoice.value.mainTake !== null)
      playMainTake(newScripts.filter(s => s.file), tweakVideo.value, takeChoice.value.mainTake)
    scripts.value = prepare(newScripts)
    autoDetected.value = true
  }

  function toggleScript(path: string, channel: string) {
    const s = scripts.value.find(x => x.path === path && x.channel === channel)
    if (!s)
      return
    if (!s.enabled) {
      scripts.value
        .filter(x => x.channel === channel && !(x.path === path && x.channel === channel))
        .forEach((x) => { x.enabled = false })
    }
    s.enabled = !s.enabled
    refollow(channel)
  }

  function clearScripts() {
    scripts.value = []
    autoDetected.value = false
  }

  /**
   * Script files deleted from the disk go from what is loaded, the rest
   * playing on. What is left is main or alternate as `matches` (the video's
   * scripts as the library pairs them now) says, so a take standing in for a
   * deleted main one is the main one here too; and an axis that was on and
   * lost its take plays the picked main take's script for it, else the main
   * take left for it, else the first by name.
   */
  function dropFiles(gone: ReadonlySet<File>, matches: readonly { file: File, isAlt: boolean, altName: string }[]) {
    const isGone = (s: ScriptFile) => !!s.file && gone.has(s.file)
    const lost = scripts.value.filter(isGone)
    if (!lost.length)
      return
    const kept = scripts.value.filter(s => !isGone(s))
    for (const s of kept) {
      const m = matches.find(x => x.file === s.file)
      if (m) {
        s.isAlt = m.isAlt
        s.altName = m.altName
      }
    }
    const channels = new Set(lost.map(s => s.channel))
    for (const ch of new Set(lost.filter(s => s.enabled).map(s => s.channel))) {
      const takes = kept.filter(s => s.channel === ch)
      if (takes.some(s => s.enabled))
        continue
      const picked = mainTakeNow.value
      const next = (picked !== null ? takes.find(s => takeIdOfScript(s) === picked) : undefined)
        ?? takes.find(s => !s.isAlt)
        ?? [...takes].sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }))[0]
      if (next)
        next.enabled = true
    }
    scripts.value = kept
    channels.forEach(refollow)
  }

  return {
    scripts,
    awaitingLength,
    autoDetected,
    activeScripts,
    estimScripts,
    hasScripts,
    primaryScript,
    tweakVideo,
    tweaks,
    anyTweaked,
    anyEdited,
    tweaksFor,
    isTweaked,
    setTweaks,
    resetTweaks,
    useTweaksFor,
    setSourceActions,
    setScripts,
    setAutoDetected,
    toggleScript,
    clearScripts,
    dropFiles,
    takeChoice,
    mainTakeNow,
    takeIdOfScript,
    isMainTake,
    takeNameOf,
    setMainTake,
    setTakeName,
  }
})
