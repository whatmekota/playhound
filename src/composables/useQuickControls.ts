import type { PhoneItem } from '~/lib/playerControls'
import { computed } from 'vue'
import { nextChapter, prevChapter } from '~/lib/chapters'
import { nextSpeed, nextTempo, TEMPO_ICON } from '~/lib/playerControls'
import { formatTime } from '~/lib/time'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useProgrammeStore } from '~/stores/programmeStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useLoopSection } from './useLoopSection'
import { KNOB_STEP, useSessionActions } from './useSessionActions'
import { useSessionMood } from './useSessionMood'

/** 1.5×, ½× */
export const speedText = (s: number) => `${s === 0.5 ? '½' : s === 0.75 ? '¾' : Number(s.toFixed(2))}×`

/**
 * What the quick buttons do (lib/playerControls): on the phone's player bar
 * (CompactDock) and the strip over the video (PhoneStrip). Each one says
 * what it did over the video (the session OSD), as the keys do, since the
 * buttons are small and the picture is where the eyes are.
 */
export function useQuickControls() {
  const player = usePlayerStore()
  const playback = usePlaybackStore()
  const control = useSessionControlStore()
  const prog = useProgrammeStore()
  const session = useSessionActions()
  const loop = useLoopSection()
  const scripts = useScriptStore()
  const mood = useSessionMood()

  const edgeLive = computed(() => control.phase !== 'idle')
  const edgeCountdown = computed(() => {
    const holding = control.phase === 'falling' || control.phase === 'holding'
    return formatTime(Math.ceil(holding ? Math.max(0, control.remainingSec - control.settings.rebuildSec) : control.remainingSec), '0:00')
  })
  const inReel = computed(() => prog.mode === 'reel' && prog.status === 'running' && !prog.offReel)
  /** The stroke script's strokes: as written, doubled or halved (its tweak in the Scripts panel). */
  const tempo = computed(() => {
    const s = scripts.primaryScript
    return s ? scripts.tweaksFor(s.channel).strokes : 'as-is'
  })

  /** Whether it has anything to do for what is playing (hidden otherwise). */
  function usable(id: PhoneItem): boolean {
    switch (id) {
      case 'edge': return control.settings.enabled
      case 'chapters': return session.chapters.value.length > 1
      case 'reel': return inReel.value
      case 'reelBan': return prog.active && (prog.canBan.clip || prog.canBan.video)
      case 'star': return playback.canStar
      case 'tempo': return !!scripts.primaryScript
      default: return true
    }
  }

  function skipChapter(dir: -1 | 1) {
    const ms = player.currentTime * 1000
    const c = dir > 0 ? nextChapter(session.chapters.value, ms) : prevChapter(session.chapters.value, ms)
    if (!c)
      return
    playback.seek(c.start / 1000)
    session.notify({ icon: dir > 0 ? 'i-carbon-skip-forward-outline' : 'i-carbon-skip-back-outline', text: c.name, sub: formatTime(c.start / 1000, '0:00') }, 'chapter')
  }

  function seekBy(sec: number) {
    playback.seekRelative(sec)
    session.notify({ icon: sec < 0 ? 'i-carbon-rewind-10' : 'i-carbon-forward-10', text: `${sec > 0 ? '+' : '−'}${Math.abs(sec)} s` }, 'seek')
  }

  function stepSpeed() {
    const s = nextSpeed(player.playbackSpeed)
    playback.setSpeed(s)
    session.notify({ icon: 'i-carbon-meter', text: speedText(s), sub: 'Playback speed' }, 'speed')
  }

  /** A, then B (and it loops), then off. */
  function stepLoop() {
    if (player.hasLoop) {
      loop.clearLoop()
      session.notify({ icon: 'i-carbon-repeat', text: 'Loop off' }, 'loop')
    }
    else if (player.loopStart === null) {
      loop.setLoopStart()
      session.notify({ icon: 'i-carbon-repeat', text: 'A', sub: `${formatTime(player.currentTime, '0:00')} · tap again for B` }, 'loop')
    }
    else {
      loop.setLoopEnd()
      player.loopEnabled = true
      session.notify({ icon: 'i-carbon-repeat', text: 'Looping', sub: `${formatTime(player.loopStart ?? 0, '0:00')} – ${formatTime(player.loopEnd ?? 0, '0:00')}` }, 'loop')
    }
  }

  /** As written, ×2, ×½: the stroke script's tweak, kept for this video like the rest. */
  function stepTempo() {
    const s = scripts.primaryScript
    if (!s)
      return
    const next = nextTempo(tempo.value)
    scripts.setTweaks(s.channel, { strokes: next })
    const text = { 'as-is': 'Strokes as written', 'double': 'Double strokes', 'half': 'Half strokes' }[next]
    session.notify({ icon: TEMPO_ICON, text, sub: 'Double / half strokes' }, 'tempo')
  }

  /** "Let playhound move it" in the mood last picked (Motion panel), or stop it. */
  function toggleMood() {
    const was = mood.running.value
    mood.toggle()
    // Refused (panic is on, and it said so): nothing changed to report.
    if (mood.running.value === was)
      return
    session.notify(mood.running.value
      ? { icon: 'i-carbon-magic-wand', text: mood.mood.value.label, sub: 'playhound is moving it' }
      : { icon: 'i-carbon-magic-wand', text: 'Stopped', sub: 'Let playhound move it' }, 'mood')
  }

  function keepLonger() {
    prog.keepLonger()
    session.notify({ icon: 'i-carbon-time', text: 'Keeping this one longer' }, 'reel')
  }

  function nextClip() {
    void prog.nextClip()
  }

  /** Never use what plays in the programme: the clip of a reel, the video when it plays whole videos. */
  function banClip() {
    const what = prog.mode === 'reel' ? 'clip' : 'video'
    if (prog.banCurrent(what))
      session.notify({ icon: 'i-carbon-view-off', text: what === 'clip' ? 'Never again: this clip' : 'Never again: this video' }, 'reel')
  }

  function toggleStar() {
    if (!playback.canStar)
      return
    playback.toggleStar()
    if (!playback.currentEntry)
      return
    session.notify({ icon: playback.starred ? 'i-carbon-star-filled' : 'i-carbon-star', text: playback.starred ? 'Starred' : 'Unstarred' }, 'star')
  }

  return {
    player,
    playback,
    control,
    session,
    edgeLive,
    edgeCountdown,
    usable,
    skipChapter,
    seekBy,
    stepSpeed,
    tempo,
    stepTempo,
    stepLoop,
    mood,
    toggleMood,
    keepLonger,
    nextClip,
    banClip,
    toggleStar,
    nudge: (dir: -1 | 1) => session.nudgeIntensity(dir * KNOB_STEP),
  }
}
