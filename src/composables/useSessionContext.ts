import type { ContextSnapshot } from '~/lib/sessionContext'
import { LINKABLE_AXES } from '~/lib/axisLink'
import { describeTweaks } from '~/lib/scriptTweaks'
import { contextMoments, describeContext } from '~/lib/sessionContext'
import { TRACE_STEP_MS } from '~/lib/sessionTrace'
import { planMotors, VIBE_SOURCES } from '~/lib/vibeMap'
import { motionFilters } from '~/plugins/filters'
import { useAudioStore } from '~/stores/audio'
import { useClipRunStore } from '~/stores/clipRunStore'
import { useHypnoStore } from '~/stores/hypnoStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useProgrammeStore } from '~/stores/programmeStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useSlideshowStore } from '~/stores/slideshow'
import { useStatsStore } from '~/stores/statsStore'
import { useUiStore } from '~/stores/uiStore'
import { achievementCounts, countMoment } from './achievementEvents'
import { useButtplug } from './useButtplug'
import { useFaceLink } from './useFaceLink'
import { faceWindowOpen } from './useFaceScreen'
import { heartRate, useHeartRate } from './useHeartRate'
import { useHeartSteer } from './useHeartSteer'
import { onRuleFired } from './useRules'
import { setTraceContext, traceRuleFired } from './useSessionHistory'
import { allMoods, sessionMood } from './useSessionMood'
import { useStageTransport } from './useStageTransport'
import { useVideoPicture } from './useVideoPicture'

/**
 * What was going on in each moment of a session, for Stats → History: reads
 * the stores into a snapshot with every sample the session history takes
 * (lib/sessionContext names it), and puts the rules that fire on its graph.
 * Started once by the shell, after the session history.
 */

let started = false

export function startSessionContext() {
  if (started || typeof window === 'undefined')
    return
  started = true

  const stats = useStatsStore()
  const player = usePlayerStore()
  const motion = useMotionStore()
  const scripts = useScriptStore()
  const control = useSessionControlStore()
  const ui = useUiStore()
  const audio = useAudioStore()
  const hypno = useHypnoStore()
  const plugins = usePluginStore()
  const programme = useProgrammeStore()
  const clipRun = useClipRunStore()
  const slideshow = useSlideshowStore()
  const picture = useVideoPicture()
  const stage = useStageTransport()
  const bp = useButtplug()
  const face = useFaceLink()
  const { guard } = useHeartRate()
  const { settings: steer } = useHeartSteer()

  const pluginName = (id: string | null | undefined) =>
    id ? (plugins.plugins.find(p => p.manifest.id === id)?.manifest.name ?? id) : null
  const axisLabel = (channel: string) => LINKABLE_AXES.find(a => a.channel === channel)?.label ?? channel
  const sourceLabel = (source: string) => VIBE_SOURCES.find(s => s.value === source)?.label ?? source

  function snapshot(): ContextSnapshot {
    const playing = stats.live !== null
    // A plugin's page on the stage with its own transport, or one holding the stroke.
    const onStage = stage.value && ui.view === 'plugin' ? pluginName(ui.pluginView) : null
    const holding = pluginName(plugins.motionHolder?.id)
    const tweaked = scripts.activeScripts
      .filter(s => scripts.isTweaked(s.channel))
      .map(s => ({ axis: s.channel === 'L0' || s === scripts.primaryScript ? null : axisLabel(s.channel), labels: describeTweaks(scripts.tweaksFor(s.channel)) }))
    const toys = bp.connected.value ? bp.strengthToys.value : []
    const covering = picture.covering.value
    return {
      plugin: onStage ?? holding,
      programme: programme.active ? (programme.plan?.name ?? 'A programme') : null,
      clips: clipRun.active ? (clipRun.label || 'A clip list') : null,
      slideshow: slideshow.isPlaying.value || (playing && covering === 'slideshow'),
      wall: ui.view === 'wall' || (playing && covering === 'wall'),
      motion: motion.running
        ? {
            source: motion.source,
            direct: motion.manualMode === 'direct',
            mood: motion.source === 'session' ? (allMoods.value.find(m => m.id === sessionMood.value)?.label ?? null) : null,
            moodId: motion.source === 'session' ? sessionMood.value : null,
          }
        : null,
      playing: playing ? (player.audioOnly ? 'audio' : 'video') : null,
      binaural: audio.isPlaying.value,
      hypno: hypno.enabled || (playing && covering === 'hypno'),
      kerfus: {
        floating: ui.isFloatingOpen('kerfus'),
        window: faceWindowOpen(performance.now()),
        cyd: face.faceSeen.value,
      },
      tweaks: tweaked,
      filters: motionFilters.owners().map(id => pluginName(id) ?? id),
      heart: {
        connected: heartRate.status === 'connected',
        steer: steer.value.mode,
        guard: !!guard.value.enabled && control.settings.enabled,
      },
      vibe: toys.length
        ? {
            sources: toys.map(d => bp.vibeFor(d).source).filter(s => s !== 'off').map(sourceLabel),
            // A later vibrator of a toy set a little above or below the first.
            harmony: toys.some(d => planMotors(bp.motorsOf(d), bp.vibeFor(d), false).some(p => p.harmony !== 0)),
            edge: control.settings.enabled ? (control.settings.vibe ?? 'follow') : null,
          }
        : null,
    }
  }

  /** Moods of the user's own come and go; their counters stop being added past this many. */
  const MOOD_KEYS_MAX = 40
  /** Seconds each of these was on, for the achievements about time ("ten hours with Kerfus"). */
  function countTime(s: ContextSnapshot) {
    for (const k of contextMoments(s)) {
      const key = `t:${k}`
      if (k.startsWith('mood:') && !(key in achievementCounts) && Object.keys(achievementCounts).filter(c => c.startsWith('t:mood:')).length >= MOOD_KEYS_MAX)
        continue
      countMoment(key, TRACE_STEP_MS / 1000)
    }
  }

  // Read with each sample of a running session, so the time counted is session time.
  setTraceContext(() => {
    const s = snapshot()
    countTime(s)
    return describeContext(s)
  })
  onRuleFired((name, at) => {
    traceRuleFired(name, at)
    countMoment('rule-fired')
  })
}
