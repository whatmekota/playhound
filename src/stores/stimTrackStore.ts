import type { StimKind } from '~/lib/stimTracks'
import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef } from 'vue'
import { KEYS } from '~/lib/persist'
import { pickStimTrack } from '~/lib/stimTracks'

/** An audio file next to a video that could be its stim track (lib/stimTracks). */
export interface StimTrackMatch {
  file: File
  kind: StimKind
}

/** The most videos a choice is remembered for; the oldest go first. */
const MAX = 2000

/** Video name → the file name chosen for it, or '' for none. */
function loadChoices(): Map<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.estimTracks.key) ?? '[]')
    return new Map(Array.isArray(raw) ? raw.filter(e => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') : [])
  }
  catch {
    return new Map()
  }
}

/**
 * The playing video's stim track: which audio file plays on the e-stim
 * output in step with it (useEstim plays it). Found next to the video by the
 * library, chosen in the e-stim panel, or picked by hand.
 */
export const useStimTrackStore = defineStore('stimTracks', () => {
  /** The playing video's name, '' with none. */
  const videoName = ref('')
  /** The tracks found next to it. */
  const found = shallowRef<StimTrackMatch[]>([])
  /** A file picked by hand for this video; the next video drops it. */
  const picked = shallowRef<File | null>(null)
  const choices = shallowReactive(loadChoices())

  const choice = computed(() => (videoName.value ? choices.get(videoName.value) : undefined))
  /** The file that plays, or null: the e-stim signal follows the stroke then. */
  const current = computed<File | null>(() => picked.value ?? pickStimTrack(found.value, choice.value)?.file ?? null)
  /** Named like the video but not used, with no choice made yet: worth asking about. */
  const offered = computed(() => (current.value || choice.value !== undefined ? [] : found.value.filter(t => t.kind === 'same')))

  function remember(fileName: string | null) {
    const name = videoName.value
    if (!name)
      return
    choices.delete(name)
    if (fileName !== null)
      choices.set(name, fileName)
    while (choices.size > MAX)
      choices.delete(choices.keys().next().value!)
    try {
      localStorage.setItem(KEYS.estimTracks.key, JSON.stringify([...choices]))
    }
    catch {}
  }

  /** A new video: what was found next to it (none for a stream). */
  function load(name: string, matches: StimTrackMatch[] = []) {
    videoName.value = name
    found.value = matches
    picked.value = null
  }

  function clear() {
    load('')
  }

  /** The panel's choice for this video, remembered: one of the files found, or '' for none. */
  function choose(fileName: string) {
    picked.value = null
    remember(fileName)
  }

  /** A file picked by hand: plays for this video until the next one. */
  function pick(file: File) {
    picked.value = file
  }

  return { videoName, found, picked, choice, current, offered, load, clear, choose, pick }
})
