import type { LinkKind, SessionTrace } from '~/lib/sessionTrace'
import { effectScope, shallowRef, triggerRef, watch } from 'vue'
import { sampleEnvelope } from '~/lib/funscriptAnalysis'
import { traceDb } from '~/lib/idb'
import { KEYS } from '~/lib/persist'
import {
  addSample,
  createMotionMeter,
  emptyTrace,
  meterAdd,
  meterRead,
  normaliseTrace,
  TRACE_STEP_MS,
  TRACE_TAIL_MS,
} from '~/lib/sessionTrace'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStatsStore } from '~/stores/statsStore'
import { useAutoblow } from './useAutoblow'
import { useButtplug } from './useButtplug'
import { useCoyote } from './useCoyote'
import { useHandy } from './useHandy'
import { heartRate } from './useHeartRate'
import { analyseActions, scriptAnalysisKey } from './useScriptAnalysis'
import { addAxisListener } from './useTCode'
import { netIsRestim } from './useTCodeNet'

/**
 * What a session looked like over time, for Stats → History (lib/sessionTrace):
 * a sample every few seconds while a session runs, and when each device was
 * connected.
 *
 * The samples of the running session are kept here and written to
 * IndexedDB every half minute and when the session ends; closing the app puts
 * them in localStorage first (IndexedDB can't be waited for then) and the
 * next start moves them over.
 */

/** The running session's samples, for the graph to follow live. */
export const liveTrace = shallowRef<SessionTrace | null>(null)

/** Written to IndexedDB after this many new samples. */
const FLUSH_EVERY = 6
/** How often a connected device's link is written. */
const TOUCH_MS = 60_000

let started = false

export function startSessionHistory() {
  if (started || typeof window === 'undefined')
    return
  started = true
  effectScope(true).run(run)
}

function run() {
  const stats = useStatsStore()
  const control = useSessionControlStore()
  const player = usePlayerStore()
  const scripts = useScriptStore()
  const motion = useMotionStore()
  const device = useDeviceStore()
  const bp = useButtplug()
  const handy = useHandy()
  const coyote = useCoyote()
  const autoblow = useAutoblow()

  // ─── Samples ───────────────────────────────────────────────────────────────

  const meter = createMotionMeter()
  addAxisListener((channel, position) => {
    if (channel === 'L0')
      meterAdd(meter, position)
  })

  let trace: SessionTrace | null = null
  let loadingFor: number | null = null
  let dirty = 0
  let lastTick = Date.now()

  async function flush() {
    if (!trace || !dirty)
      return
    dirty = 0
    // A copy: samples keep arriving while it is written.
    const copy = JSON.parse(JSON.stringify(trace)) as SessionTrace
    try {
      await traceDb.set(copy.start, copy)
    }
    catch {}
  }

  /** The samples of the session that started at `start`, read back once (an app restarted mid-session carries on). */
  function traceFor(start: number): SessionTrace | null {
    if (trace?.start === start)
      return trace
    if (loadingFor === start)
      return null
    void flush()
    trace = null
    liveTrace.value = null
    loadingFor = start
    traceDb.get(start)
      .then(raw => normaliseTrace(raw), () => null)
      .then((got) => {
        if (loadingFor !== start)
          return
        loadingFor = null
        trace = got ?? emptyTrace(start)
        liveTrace.value = trace
      })
    return null
  }

  /** Strokes a minute and speed from the script at the playhead, when nothing measured the stroke. */
  function scriptPace(): { spm: number, speed: number } | null {
    const s = scripts.primaryScript ?? scripts.activeScripts[0]
    if (!s || !s.parsed.actions.length)
      return null
    const a = analyseActions(s.parsed.actions, scriptAnalysisKey(s))
    const e = sampleEnvelope(a.envelope, player.currentTime * 1000 + (s.offsetMs ?? 0))
    return e ? { spm: e.spm, speed: e.speed * 100 } : null
  }

  function tick() {
    const now = Date.now()
    const pace = meterRead(meter, now - lastTick)
    lastTick = now
    const start = stats.sessionStartedAt(now)
    const last = stats.history.sessions.at(-1)
    if (start === null || !last || last.start !== start) {
      void flush()
      return
    }
    const playing = stats.live !== null
    if (!playing && !motion.running && now - last.end > TRACE_TAIL_MS) {
      void flush()
      return
    }
    const tr = traceFor(start)
    if (!tr)
      return
    let { spm, speed } = pace
    if (!pace.moved && playing) {
      const sp = scriptPace()
      spm = sp?.spm ?? 0
      speed = sp?.speed ?? 0
    }
    addSample(tr, {
      at: now,
      bpm: heartRate.status === 'connected' ? heartRate.bpm : null,
      knob: control.intensityScale,
      hold: control.holdBack,
      video: stats.live?.videoName ?? null,
      pos: playing ? player.currentTime : null,
      spm,
      speed,
    })
    triggerRef(liveTrace)
    if (++dirty >= FLUSH_EVERY)
      void flush()
  }

  // Left from the last time the app closed mid-session.
  try {
    const pending = localStorage.getItem(KEYS.statsTracePending.key)
    if (pending) {
      const t = normaliseTrace(JSON.parse(pending))
      if (t)
        void traceDb.set(t.start, t).catch(() => {})
      localStorage.removeItem(KEYS.statsTracePending.key)
    }
  }
  catch {}

  // Graphs of sessions no longer in the log (the oldest fall off it, a restore
  // replaces it): once, a little after startup.
  setTimeout(() => {
    const keep = new Set(stats.history.sessions.map(s => String(s.start)))
    traceDb.keys()
      .then(keys => Promise.all(keys.filter(k => !keep.has(k)).map(k => traceDb.del(Number(k)))))
      .catch(() => {})
  }, 30_000)

  setInterval(tick, TRACE_STEP_MS)
  window.addEventListener('pagehide', () => {
    if (!trace || !dirty)
      return
    try {
      localStorage.setItem(KEYS.statsTracePending.key, JSON.stringify(trace))
    }
    catch {}
  })

  // ─── Device links ──────────────────────────────────────────────────────────

  /** Follow one device: its name while connected, null when not. */
  function follow(kind: LinkKind, name: () => string | null) {
    watch(name, (now, was) => {
      if (was && was !== now)
        stats.linkDown(kind, was)
      if (now)
        stats.linkUp(kind, now)
    }, { immediate: true })
  }

  follow('tcode', () => (device.serialUp ? 'TCode device (USB)' : null))
  follow('tcode-net', () => (device.netUp ? (netIsRestim() ? 'restim' : 'TCode device (network)') : null))
  follow('handy', () => (handy.connected.value ? (handy.info.value?.model || 'The Handy') : null))
  follow('coyote', () => (coyote.connected.value ? (coyote.coyote.deviceName || 'Coyote 3') : null))
  follow('autoblow', () => (autoblow.connected.value ? (autoblow.autoblow.kind === 'vacupump' ? 'Autoblow VacuPump' : 'Autoblow VacuGlide') : null))
  follow('heart', () => (heartRate.status === 'connected' ? (heartRate.deviceName || 'Heart-rate monitor') : null))
  // Intiface: each toy on its own.
  watch(() => bp.devices.value.map(d => d.name).sort().join('\n'), (now, was) => {
    const a = new Set(now ? now.split('\n') : [])
    const b = new Set(was ? was.split('\n') : [])
    for (const n of b) {
      if (!a.has(n))
        stats.linkDown('intiface', n)
    }
    for (const n of a) {
      if (!b.has(n))
        stats.linkUp('intiface', n)
    }
  }, { immediate: true })
  setInterval(() => stats.linkTouch(), TOUCH_MS)
}
