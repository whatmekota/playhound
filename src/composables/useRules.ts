import type { DescribeContext, Rule, RuleAction, RuleEvent, RuleLogEntry, RuleMemory, RulesConfig, RuleState } from '~/lib/rules'
import type { VideoEntry } from '~/stores/libraryStore'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, ref, shallowRef, watch } from 'vue'
import { sampleEnvelope } from '~/lib/funscriptAnalysis'
import { KEYS } from '~/lib/persist'
import { TEMPO_TEXT } from '~/lib/playerControls'
import {
  CAUSE_WINDOW_MS,
  cloneRule,
  defaultRulesConfig,
  describeAction,
  emptyMemory,
  evaluate,
  findPluginCommand,
  intensityTarget,
  MIN_INTENSITY_PCT,
  MOTION_SOURCE_NAMES,
  ruleId as newRuleId,
  normaliseRulesConfig,
  pushLog,
  RAMP_PER_SEC,
  rampStep,
  TEMPLATES,
  VIBE_CURVE_OPTIONS,
  vibeCeiling,
} from '~/lib/rules'
import { momentIntensity, speedDistribution } from '~/lib/scriptIntensity'
import { summaryFor, tagSet } from '~/lib/tags'
import { formatTime } from '~/lib/time'
import { useAudioStore } from '~/stores/audio'
import { useBookmarkStore } from '~/stores/bookmarkStore'
import { useHypnoStore } from '~/stores/hypnoStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useProgrammeStore } from '~/stores/programmeStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStatsStore } from '~/stores/statsStore'
import { useAutoDirector } from './useAutoDirector'
import { useBinauralBeats } from './useBinauralBeats'
import { useButtplug } from './useButtplug'
import { sayOnFaceScreen } from './useFaceScreen'
import { heartRate } from './useHeartRate'
import { useScriptAnalysis } from './useScriptAnalysis'
import { useSessionActions } from './useSessionActions'
import { useSessionEngine } from './useSessionEngine'

/**
 * Runs the rules from the Rules panel against the live session.
 *
 * The deciding is in ~/lib/rules (pure, tested). This samples the stores
 * twice a second, turns what happens into events, and carries out what fires
 * through the same functions a key press, the phone or a programme use:
 * edges through the session actions, the intensity knob through the session
 * control store, videos through playbackStore. Nothing here touches the speed
 * ceiling or turns generated motion on, and in a panic nothing runs at all.
 *
 * Started once by the shell; the panel reads the same state.
 */

const STEP_MS = 500
/** Ticks of the intensity ramp. */
const RAMP_TICK_MS = 100

const config = useLocalStorage<RulesConfig>(KEYS.rules.key, defaultRulesConfig(), {
  serializer: {
    read: (v) => {
      try {
        return normaliseRulesConfig(JSON.parse(v))
      }
      catch {
        return defaultRulesConfig()
      }
    },
    write: v => JSON.stringify(v),
  },
})

const log = ref<RuleLogEntry[]>([])
/** Firings since the app started. */
const firedCount = ref(0)
/** When each rule last fired, for the panel. */
const lastFired = ref<Record<string, number>>({})
/** Edges this session and the resting rate, for the panel to say where a heart line that comes down is now. */
const live = shallowRef<DescribeContext>({ edges: 0, resting: null })

const SOURCE_WORDS: Record<string, string> = {
  key: 'key',
  gamepad: 'gamepad',
  remote: 'phone',
  heart: 'heart rate',
  programme: 'programme',
  ui: 'button',
  rule: 'rule',
}

/** Told of every rule that fires (by name), for the session's graph. */
const firedListeners = new Set<(name: string, at: number) => void>()

/** Hear of each rule that fires, by its name and when (wall clock, ms). Returns how to stop. */
export function onRuleFired(fn: (name: string, at: number) => void): () => void {
  firedListeners.add(fn)
  return () => firedListeners.delete(fn)
}

let started = false
let tryRule: (id: string) => void = () => {}
/** A rule's ramp is moving the intensity knob right now. */
let ramping = false

/**
 * A rule is moving the intensity knob right now. Heart-rate steering
 * (useHeartSteer) waits while one does: a rule wins for that moment, and
 * steering carries on from wherever it leaves the knob.
 */
export function ruleMovingKnob(): boolean {
  return ramping
}

function addLog(entry: Omit<RuleLogEntry, 'at'>) {
  log.value = pushLog(log.value, { at: Date.now(), ...entry })
}

function start() {
  if (started)
    return
  started = true

  effectScope(true).run(() => {
    const ctl = useSessionControlStore()
    const player = usePlayerStore()
    const playback = usePlaybackStore()
    const library = useLibraryStore()
    const motion = useMotionStore()
    const hypno = useHypnoStore()
    const safety = useSafetyStore()
    const stats = useStatsStore()
    const audio = useAudioStore()
    const director = useAutoDirector()
    const binaural = useBinauralBeats()
    const engine = useSessionEngine()
    const actions = useSessionActions()
    const scripts = useScriptStore()
    const bookmarks = useBookmarkStore()
    const prog = useProgrammeStore()
    const plugins = usePluginStore()
    const bp = useButtplug()
    const { analysis, source } = useScriptAnalysis()

    let memory: RuleMemory = emptyMemory()
    let pending: RuleEvent[] = []
    /** The rule whose action ran last, while what it did may still be arriving as events. */
    let cause: { id: string, until: number } | null = null

    function causedBy(): string | null {
      return cause && Date.now() < cause.until ? cause.id : null
    }

    // ─── What the session looks like now ─────────────────────────────────────

    const distributions = new WeakMap<object, Float64Array>()
    function scriptLevel(): number | null {
      const a = analysis.value
      const s = source.value
      if (!a || !s || !a.envelope.length)
        return null
      const sample = sampleEnvelope(a.envelope, player.currentTime * 1000 + (s.offsetMs ?? 0))
      if (!sample)
        return null
      let sorted = distributions.get(a)
      if (!sorted) {
        sorted = speedDistribution(a.envelope)
        distributions.set(a, sorted)
      }
      return Math.round(momentIntensity(sample.speed, sorted) * 100)
    }

    const summaryOf = (name: string) => director.summaries.value[name]
    function tagsOf(entry: VideoEntry | null): string[] {
      return entry ? [...tagSet(entry, summaryFor(entry, summaryOf))] : []
    }

    function snapshot(): RuleState {
      const now = Date.now()
      const phase = audio.phase.value
      const stroke = scripts.primaryScript
      const edges = stats.edgesThisSession(now)
      // heartRate.baseline is the resting rate set by hand when there is one.
      const resting = heartRate.baseline
      if (live.value.edges !== edges || live.value.resting !== resting)
        live.value = { edges, resting }
      return {
        now,
        bpm: heartRate.bpm,
        heartRise: heartRate.bpm === null ? null : heartRate.rise,
        phase: phase === 'idle' ? null : phase,
        // Playing time, as a session's length: a pause doesn't count.
        sessionMinutes: stats.sessionMinutes(now),
        intensity: Math.round(ctl.intensityScale * 100),
        script: player.isPlaying ? scriptLevel() : null,
        tags: tagsOf(playback.currentEntry),
        playing: player.isPlaying,
        panicked: safety.panicked,
        resting,
        edges,
        speed: player.playbackSpeed,
        strokes: stroke ? scripts.tweaksFor(stroke.channel).strokes : null,
      }
    }

    // ─── Events ───────────────────────────────────────────────────────────────

    let queued = false
    function push(e: RuleEvent) {
      pending.push(e)
      if (!queued) {
        queued = true
        queueMicrotask(() => {
          queued = false
          step()
        })
      }
    }

    const videoName = () => {
      const p = player.videoPath
      return p ? (p.split(/[\\/]/).pop() ?? p).replace(/\.[^.]+$/, '') : undefined
    }

    watch(audio.phase, (p, was) => {
      if (p !== 'idle' && p !== was)
        push({ kind: 'phase', phase: p, causedBy: causedBy() })
    })

    watch(() => playback.trackSeq, () => {
      // A video unloaded (the player cleared, a file let go of to rename) starts nothing.
      if (player.videoPath)
        push({ kind: 'video-start', detail: videoName(), causedBy: causedBy() })
    })

    // A video that ran to its end: the playhead reached the duration while playing.
    let wasNearEnd = false
    watch(() => [player.currentTime, player.isPlaying, player.videoPath] as const, ([t, playing, path], old) => {
      const dur = player.videoDuration
      const near = !!dur && t >= dur - 0.6
      if (old && path !== old[2]) {
        wasNearEnd = false
        return
      }
      if (near && !wasNearEnd && (playing || old?.[1])) {
        wasNearEnd = true
        push({ kind: 'video-end', detail: videoName(), causedBy: causedBy() })
      }
      else if (!near) {
        wasNearEnd = false
      }
    })

    // Chapters: moving into the next one while playing. Loading a video or
    // seeking about does not count.
    const chapterHere = computed(() => {
      const list = actions.chapters.value
      if (list.length < 2)
        return -1
      const ms = player.currentTime * 1000
      let i = -1
      for (let k = 0; k < list.length && list[k].start <= ms; k++)
        i = k
      return i
    })
    let chapterPath: string | null = null
    watch(chapterHere, (i, was) => {
      const path = player.videoPath
      const sameVideo = path === chapterPath
      chapterPath = path
      if (!sameVideo || !player.isPlaying || i < 0 || i !== was + 1)
        return
      push({ kind: 'chapter', detail: actions.chapters.value[i]?.name, causedBy: causedBy() })
    })

    // Edges arrive through the session control log, whoever called them.
    let edgesSeen = ctl.edges.length
    let edgeRule: { id: string, at: number } | null = null
    watch(() => ctl.edges.length, (n) => {
      if (n < edgesSeen)
        edgesSeen = 0
      for (const e of ctl.edges.slice(edgesSeen, n)) {
        const byRule = e.source === 'rule' && edgeRule && e.at - edgeRule.at < CAUSE_WINDOW_MS ? edgeRule.id : null
        push({ kind: 'edge', detail: SOURCE_WORDS[e.source] ?? e.source, causedBy: byRule })
      }
      edgesSeen = n
    })

    watch(() => ctl.phase, (p, was) => {
      if (p === 'idle' && was !== 'idle')
        push({ kind: 'edge-end', causedBy: causedBy() })
    })

    watch(() => stats.finishSeq, () => push({ kind: 'finish', causedBy: causedBy() }))

    // ─── Intensity ramps ──────────────────────────────────────────────────────

    let ramp: ReturnType<typeof setInterval> | null = null
    let coolTimer: ReturnType<typeof setTimeout> | null = null
    /** Where the intensity was when the running cool-down began; null with none running. */
    let coolingFrom: number | null = null

    function stopRamp() {
      if (ramp !== null)
        clearInterval(ramp)
      ramp = null
      ramping = false
      coolingFrom = null
    }

    /**
     * Move the knob to `target` a step at a time. Someone else moving it
     * meanwhile (a key, the phone) takes over: the ramp just stops.
     * Heart-rate steering doesn't count: it waits while this runs
     * (ruleMovingKnob), so the rule wins for that moment.
     */
    function startRamp(target: number, perSec = RAMP_PER_SEC, onDone?: () => void) {
      stopRamp()
      ramping = true
      let value = ctl.intensityScale
      let written = value
      let t = performance.now()
      ramp = setInterval(() => {
        if (safety.panicked || Math.abs(ctl.intensityScale - written) > 0.001) {
          stopRamp()
          return
        }
        const now = performance.now()
        value = rampStep(value, target, (now - t) / 1000, perSec)
        t = now
        ctl.setIntensityScale(value, 'rule')
        written = ctl.intensityScale
        if (value === target) {
          stopRamp()
          onDone?.()
        }
      }, RAMP_TICK_MS)
    }

    // A finish taken back (a mis-click's Undo) while its cool-down still eases: back to where it was.
    watch(() => stats.finishUndoSeq, () => {
      if (coolingFrom === null || ramp === null)
        return
      const from = coolingFrom
      stopRamp()
      startRamp(from)
    })

    watch(() => safety.panicked, (p) => {
      if (!p)
        return
      stopRamp()
      if (coolTimer !== null)
        clearTimeout(coolTimer)
      coolTimer = null
      if (config.value.enabled && config.value.rules.some(r => r.enabled)) {
        const lock = safety.cause === 'lock'
        addLog({ ruleId: '', name: lock ? 'Locked' : 'Panic', reason: 'Rules are paused', did: lock ? 'Nothing fires until it is unlocked' : 'Nothing fires until you resume', tone: 'warn' })
      }
    })

    function pct(v: number) {
      return `${Math.round(v * 100)}%`
    }

    function coolDown(seconds: number, name: string): string {
      const floor = MIN_INTENSITY_PCT / 100
      const from = ctl.intensityScale
      const finish = () => {
        if (safety.panicked)
          return
        playback.pause()
        // A cool-down is a Stop: plugins stay off until the user starts again.
        motion.holdPlugins()
        // Generated motion stops the way it always does: depth eases out
        // and the axes go home. A script stops with the video.
        if (motion.enabled && motion.isGenerated)
          motion.enabled = false
        actions.notify({ icon: 'i-carbon-temperature-frigid', text: 'Cooled down', sub: `${name} · intensity left at ${pct(ctl.intensityScale)}` }, 'rule-cool')
      }
      if (seconds <= 0 || from <= floor) {
        ctl.setIntensityScale(Math.min(from, floor), 'rule')
        finish()
        return 'paused'
      }
      startRamp(floor, Math.max(RAMP_PER_SEC, (from - floor) / seconds), finish)
      coolingFrom = from
      return `easing to ${pct(floor)} over ${seconds}s, then pausing`
    }

    /** Every vibrator connected gets the same; each keeps its own settings otherwise. */
    function setVibes(patch: (cur: ReturnType<typeof bp.vibeFor>) => Partial<ReturnType<typeof bp.vibeFor>>): number {
      const toys = bp.strengthToys.value
      for (const d of toys)
        bp.setVibe(d, patch(bp.vibeFor(d)))
      return toys.length
    }

    function randomTagged(tag: string): VideoEntry | null {
      const current = playback.currentEntry?.name
      const pool = library.videos.filter(v => v.name !== current && tagsOf(v).includes(tag))
      return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null
    }

    // ─── Doing it ─────────────────────────────────────────────────────────────

    function perform(a: RuleAction, ruleId: string, name: string): { did: string, ok: boolean } {
      if (safety.panicked)
        return { did: 'skipped: panic', ok: false }
      switch (a.kind) {
        case 'edge':
          edgeRule = { id: ruleId, at: Date.now() }
          actions.edge('rule')
          return { did: 'edge called', ok: true }
        case 'intensity-set':
        case 'intensity-nudge': {
          const target = intensityTarget(a, ctl.intensityScale)
          if (target === ctl.intensityScale)
            return { did: `intensity already ${pct(target)}`, ok: true }
          startRamp(target, RAMP_PER_SEC, () => actions.notify({
            icon: 'i-carbon-meter-alt',
            text: pct(ctl.intensityScale),
            sub: `Intensity · ${name}`,
            level: ctl.intensityScale,
          }, 'intensity'))
          return { did: `intensity ${pct(ctl.intensityScale)} → ${pct(target)}`, ok: true }
        }
        case 'vibe-strength': {
          const v = a.value ?? 70
          const n = setVibes(cur => vibeCeiling(cur, v))
          if (!n)
            return { did: 'no vibrator connected', ok: false }
          actions.notify({ icon: 'i-carbon-activity', text: `Vibration ${v}%`, sub: name }, 'rule-vibe')
          return { did: `vibration strength ${v}%${n > 1 ? ` on ${n} toys` : ''}`, ok: true }
        }
        case 'vibe-curve': {
          const curve = a.curve ?? 'linear'
          const label = VIBE_CURVE_OPTIONS.find(o => o.value === curve)?.label ?? curve
          const n = setVibes(() => ({ curve }))
          if (!n)
            return { did: 'no vibrator connected', ok: false }
          actions.notify({ icon: 'i-carbon-activity', text: `Vibration ${label.toLowerCase()}`, sub: name }, 'rule-vibe')
          return { did: `vibration curve ${label}`, ok: true }
        }
        case 'strokes': {
          const s = scripts.primaryScript
          const want = a.strokes ?? 'as-is'
          if (!s)
            return { did: 'no stroke script playing', ok: false }
          if (scripts.tweaksFor(s.channel).strokes === want)
            return { did: `strokes already ${TEMPO_TEXT[want]}`, ok: true }
          scripts.setTweaks(s.channel, { strokes: want })
          const text = { 'as-is': 'Strokes as written', 'double': 'Double strokes', 'half': 'Half strokes' }[want]
          actions.notify({ icon: 'i-carbon-chart-line', text, sub: `${TEMPO_TEXT[want]} · ${name}` }, 'tempo')
          return { did: `strokes ${TEMPO_TEXT[want]}`, ok: true }
        }
        case 'play-video': {
          const entry = a.video ? library.videos.find(v => v.name === a.video) : undefined
          if (!entry)
            return { did: a.video ? `"${a.label || a.video}" is not in the library` : 'no video picked', ok: false }
          if (playback.currentEntry?.name === entry.name)
            return { did: `already on ${entry.basename}`, ok: true }
          void playback.play(entry)
          return { did: `playing ${entry.basename}`, ok: true }
        }
        case 'keep-longer':
          // What the programme's own button does, only while it is playing a reel of clips.
          if (prog.mode !== 'reel' || prog.status !== 'running' || prog.offReel)
            return { did: 'no programme of clips running', ok: false }
          prog.keepLonger()
          return { did: 'kept this clip longer', ok: true }
        case 'bookmark': {
          const path = player.videoPath
          if (!path)
            return { did: 'nothing playing to bookmark', ok: false }
          const at = player.currentTime
          bookmarks.add(path.split(/[\\/]/).pop() ?? path, at, name)
          actions.notify({ icon: 'i-carbon-bookmark', text: 'Bookmark added', sub: name }, 'bookmark')
          return { did: `bookmark at ${formatTime(at)}`, ok: true }
        }
        case 'plugin': {
          const found = findPluginCommand(plugins.plugins, a)
          if ('why' in found)
            return { did: `${found.why}, so nothing ran`, ok: false }
          plugins.runCommand(found.plugin, found.command)
          return { did: `ran ${found.plugin.manifest.name}: ${found.command.title}`, ok: true }
        }
        case 'motion-source': {
          const src = a.source ?? 'funscript'
          motion.source = src
          const label = MOTION_SOURCE_NAMES.find(s => s.value === src)?.label ?? src
          return motion.enabled || src === 'funscript'
            ? { did: `motion from ${label}`, ok: true }
            : { did: `motion from ${label} (generated motion is off, so nothing moves until you start it)`, ok: true }
        }
        case 'next':
          void playback.next()
          return { did: 'next video', ok: true }
        case 'random':
          void playback.random()
          return { did: 'random video', ok: true }
        case 'random-tag': {
          const pick = a.tag ? randomTagged(a.tag) : null
          if (!pick)
            return { did: `no other video tagged "${a.tag}"`, ok: false }
          void playback.play(pick)
          return { did: `playing ${pick.basename}`, ok: true }
        }
        case 'binaural-start':
          if (audio.isPlaying.value)
            return { did: 'binaural already on', ok: true }
          binaural.start(audio.baseFrequency.value, audio.beatDelta.value, audio.volume.value, audio.waveType.value)
          audio.isPlaying.value = true
          return { did: 'binaural on', ok: true }
        case 'binaural-stop':
          if (!audio.isPlaying.value)
            return { did: 'binaural already off', ok: true }
          audio.isPlaying.value = false
          binaural.fadeOut(2)
          if (engine.isRunning())
            engine.stopSession()
          return { did: 'binaural off', ok: true }
        case 'hypno-on':
        case 'hypno-off':
          hypno.enabled = a.kind === 'hypno-on'
          return { did: a.kind === 'hypno-on' ? 'hypno on' : 'hypno off', ok: true }
        case 'cool-down':
        {
          const did = coolDown(a.value ?? 20, name)
          // Only a finish's own cool-down goes back when that finish is undone.
          if (config.value.rules.find(r => r.id === ruleId)?.trigger.kind !== 'finish')
            coolingFrom = null
          return { did, ok: true }
        }
        case 'pause':
          playback.pause()
          return { did: 'paused', ok: true }
        case 'toast':
          actions.notify({ icon: 'i-carbon-rule', text: a.text || name, sub: a.text ? name : undefined }, `rule-${ruleId}`)
          return { did: `said "${a.text}"`, ok: true }
        case 'face':
          return sayOnFaceScreen(a.text || name)
            ? { did: `face said "${a.text}"`, ok: true }
            : { did: 'no face window open', ok: false }
      }
    }

    function run(ruleId: string, reason: string) {
      const rule = config.value.rules.find(r => r.id === ruleId)
      if (!rule)
        return
      cause = { id: rule.id, until: Date.now() + CAUSE_WINDOW_MS }
      const results = rule.actions.map(a => perform(a, rule.id, rule.name))
      firedCount.value++
      lastFired.value = { ...lastFired.value, [rule.id]: Date.now() }
      for (const fn of firedListeners) {
        try {
          fn(rule.name, Date.now())
        }
        catch {}
      }
      addLog({
        ruleId: rule.id,
        name: rule.name,
        reason,
        did: results.map(r => r.did).join(' · ') || rule.actions.map(describeAction).join(' · '),
        tone: results.every(r => r.ok) ? 'ok' : 'warn',
      })
    }

    function step() {
      const events = pending
      pending = []
      const res = evaluate(config.value, snapshot(), events, memory)
      memory = res.memory
      for (const r of res.capped) {
        addLog({
          ruleId: r.id,
          name: r.name,
          reason: `${config.value.maxPerMinute} rules fired in the last minute`,
          did: 'Held back by the limit',
          tone: 'warn',
        })
      }
      for (const f of res.fired)
        run(f.rule.id, f.reason)
    }

    tryRule = (id: string) => {
      if (safety.panicked) {
        addLog({ ruleId: id, name: config.value.rules.find(r => r.id === id)?.name ?? 'Rule', reason: 'Tried from the panel', did: 'skipped: panic', tone: 'warn' })
        return
      }
      run(id, 'Tried from the panel')
    }

    setInterval(step, STEP_MS)
  })
}

/** The rule behind "Cool down after I came": on a finish, ease down and pause. */
const coolsOnFinish = (r: Rule) => r.trigger.kind === 'finish' && !r.conditions.length && r.actions.some(a => a.kind === 'cool-down')

/**
 * "Cool down after I came", one switch for the rule that does it (Settings →
 * Edges and finishes, and the controls' menu). On switches rules on too, and
 * puts the ready-made rule back if it was deleted.
 */
export const coolAfterFinish = computed({
  get: () => config.value.enabled && config.value.rules.some(r => r.enabled && coolsOnFinish(r)),
  set: (on: boolean) => {
    const rules = config.value.rules.map(cloneRule)
    if (on) {
      config.value.enabled = true
      const have = rules.find(coolsOnFinish)
      if (have)
        have.enabled = true
      else
        rules.push({ ...cloneRule(TEMPLATES.find(r => r.id === 'tpl-finish-cool')!), id: rules.some(r => r.id === 'tpl-finish-cool') ? newRuleId() : 'tpl-finish-cool', enabled: true })
    }
    else {
      for (const r of rules.filter(coolsOnFinish))
        r.enabled = false
    }
    config.value = { ...config.value, rules }
  },
})

/**
 * Rules, as the Rules panel sees them. The shell calls this once at startup
 * so they run whichever panel is open.
 */
export function useRules() {
  start()
  const safety = useSafetyStore()
  const paused = computed(() => safety.panicked)
  return {
    config,
    log,
    firedCount,
    lastFired,
    live,
    paused,
    tryRule: (id: string) => tryRule(id),
    clearLog: () => (log.value = []),
  }
}
