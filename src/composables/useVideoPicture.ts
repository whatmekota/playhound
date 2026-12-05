import type { AudioVisual } from './useAudioVisual'
import { computed, effectScope, ref, shallowReactive, watch } from 'vue'
import { KEYS } from '~/lib/persist'
import { isStillVideo, STILL_CHECKABLE } from '~/lib/stillPicture'
import { useMediaWallStore } from '~/stores/mediaWall'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useSlideshowStore } from '~/stores/slideshow'
import { AUDIO_VISUALS, useAudioVisual } from './useAudioVisual'
import { toast } from './useToast'

/**
 * What the stage shows while a video plays: the video itself, or what an
 * audio file can have instead (the slideshow, the media wall, hypno, its
 * cover), drawn over it by AudioStage. The sound and the script carry on
 * underneath: the <video> keeps playing, it is only covered.
 *
 * Chosen from the player's title bar and remembered per video, by file name
 * like the VR view. "Video" is everyone's default; the one exception is a
 * video whose picture stands still (an audio script packaged as an MP4,
 * lib/stillPicture), which takes the audio files' choice when that has
 * something to show. An audio file keeps the one choice for every track
 * (useAudioVisual).
 */
export type VideoPicture = 'video' | AudioVisual

const HINTS: Record<AudioVisual, string> = {
  slideshow: 'Your slideshow in place of the picture',
  wall: 'Your media wall in place of the picture, muted',
  hypno: 'The hypno overlay in place of the picture',
  cover: 'Its thumbnail and title',
}

export const VIDEO_PICTURES: { value: VideoPicture, label: string, icon: string, hint: string }[] = [
  { value: 'video', label: 'Video', icon: 'i-carbon-video', hint: 'The video itself' },
  ...AUDIO_VISUALS.map(v => ({ ...v, hint: HINTS[v.value] })),
]

const MAX = 2000
const isPicture = (v: unknown): v is VideoPicture => VIDEO_PICTURES.some(p => p.value === v)

function load(): Map<string, VideoPicture> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.pictureByVideo.key) ?? '[]')
    return new Map(Array.isArray(raw) ? raw.filter(e => Array.isArray(e) && typeof e[0] === 'string' && isPicture(e[1])) : [])
  }
  catch {
    return new Map()
  }
}

const choices = shallowReactive(load())

function remember(name: string, v: VideoPicture | null) {
  choices.delete(name)
  if (v)
    choices.set(name, v)
  while (choices.size > MAX)
    choices.delete(choices.keys().next().value!)
  try {
    localStorage.setItem(KEYS.pictureByVideo.key, JSON.stringify([...choices]))
  }
  catch {}
}

/** Videos found to hold a still picture (or not) this session, by name. */
const stillByName = new Map<string, boolean>()
/** The loaded video's picture stands still. */
const stillNow = ref(false)
/** Said once per video, and the "you could" once per session. */
const told = new Set<string>()
let offered = false

type VideoPictureApi = ReturnType<typeof create>

let shared: VideoPictureApi | null = null

/**
 * One for the app, in a scope of its own: the first component to ask may
 * unmount, and its computeds and watchers would stop with it.
 */
export function useVideoPicture(): VideoPictureApi {
  shared ??= effectScope(true).run(create)!
  return shared
}

function create() {
  const player = usePlayerStore()
  const playback = usePlaybackStore()
  const audioVisual = useAudioVisual()
  const slideshow = useSlideshowStore()
  const wall = useMediaWallStore()

  /** The audio files' choice has something in it to show. */
  const hasContent = computed(() => {
    switch (audioVisual.value) {
      case 'slideshow': return slideshow.items.length > 0
      case 'wall': return wall.items.value.length > 0
      case 'hypno': return true
      // Over a still picture its own thumbnail adds nothing.
      default: return false
    }
  })

  const name = computed(() => player.videoPath)
  const fallback = computed<VideoPicture>(() => (stillNow.value && hasContent.value ? audioVisual.value : 'video'))

  /** What the switcher shows as picked. */
  const choice = computed<VideoPicture>(() => {
    if (player.audioOnly)
      return audioVisual.value
    return (name.value && choices.get(name.value)) || fallback.value
  })

  /** What AudioStage draws over the video; null: the video itself. */
  const covering = computed<AudioVisual | null>(() => {
    if (!player.videoUrl || player.audioOnly || player.videoKind === 'external')
      return null
    return choice.value === 'video' ? null : choice.value
  })

  function set(v: VideoPicture) {
    if (player.audioOnly) {
      if (v !== 'video')
        audioVisual.value = v
      return
    }
    const n = name.value
    if (!n)
      return
    // "Video" is what a moving video does anyway; a still one has to be told.
    remember(n, v === 'video' && !stillNow.value ? null : v)
  }

  function announce(n: string) {
    if (choices.has(n) || told.has(n))
      return
    if (fallback.value !== 'video') {
      told.add(n)
      const what = fallback.value === 'slideshow' ? 'your slideshow shows' : fallback.value === 'wall' ? 'your media wall shows' : 'hypno shows'
      toast(`Its picture stands still, so ${what} instead`, {
        detail: 'Pick Video at the top of the player to see it.',
        icon: 'i-carbon-image',
        key: 'still-picture',
        duration: 8000,
        action: { label: 'Show the video', run: () => remember(n, 'video') },
      })
    }
    else if (!offered) {
      offered = true
      told.add(n)
      toast('This video\'s picture stands still', {
        detail: 'You can show your slideshow, media wall or hypno in its place, from the top of the player.',
        icon: 'i-carbon-image',
        key: 'still-picture',
        wrap: true,
        duration: 8000,
      })
    }
  }

  // Is the loaded video's picture a still one?
  watch(() => [playback.trackSeq, player.videoWidth > 0] as const, ([seq, hasPicture]) => {
    const n = player.videoPath
    stillNow.value = !!n && stillByName.get(n) === true
    const file = playback.currentFile
    if (!hasPicture || !n || !file || player.audioOnly || player.videoKind !== 'file' || !STILL_CHECKABLE.test(file.name))
      return
    if (stillByName.has(n)) {
      if (stillNow.value)
        announce(n)
      return
    }
    // Chosen already: nothing to work out. Otherwise wait a moment, so
    // reading the index doesn't compete with the video starting.
    if (choices.has(n))
      return
    setTimeout(async () => {
      if (playback.trackSeq !== seq)
        return
      const still = await isStillVideo(file)
      stillByName.set(n, still)
      if (playback.trackSeq !== seq)
        return
      stillNow.value = still
      if (still)
        announce(n)
    }, 1500)
  }, { immediate: true })

  return { choice, covering, set, still: stillNow, options: VIDEO_PICTURES }
}
