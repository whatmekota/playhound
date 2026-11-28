import type { Sniff } from '~/lib/codecSniff'
import { isAndroidApp } from '~/lib/android/detect'
import { sniffBlob } from '~/lib/codecSniff'
import { isAudioName } from '~/lib/mediaFiles'
import { explainNoPicture } from '~/lib/noPicture'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { toast } from './useToast'

/**
 * A video file that loads with no picture (0×0) or will not open: read its
 * codec from the file (lib/codecSniff) and say so, on the stage
 * (player.noPicture, NoPictureStage) and once in a toast, with how to
 * convert it. A file that turns out to hold sound only is audio after all.
 *
 * Only for files: an audio file (by its library kind or its name) and a
 * stream keep what they always did.
 */

/** Videos already toasted about, so playing one again does not repeat it. */
const told = new Set<string>()

/** Whether what is loaded should have a picture, so a missing one needs explaining. */
export function expectsPicture(): boolean {
  const player = usePlayerStore()
  const playback = usePlaybackStore()
  return player.videoKind === 'file'
    && !!playback.currentFile
    && playback.currentEntry?.kind !== 'audio'
    && !isAudioName(player.videoPath ?? '')
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('Copied', { detail: text, icon: 'i-carbon-copy', key: 'no-picture-copy' })
  }
  catch {
    toast.error('Could not copy it')
  }
}

/**
 * Find out why the loaded file shows no picture. `failed`: it would not open
 * at all (the <video> errored), rather than playing without a picture.
 */
export async function explainLoadedNoPicture(failed: boolean): Promise<void> {
  const player = usePlayerStore()
  const playback = usePlaybackStore()
  const file = playback.currentFile
  if (!file || !expectsPicture())
    return
  const path = player.videoPath
  const seq = playback.trackSeq
  let s: Sniff
  try {
    s = await sniffBlob(file)
  }
  catch {
    s = { container: null }
  }
  // Another video started meanwhile.
  if (playback.trackSeq !== seq || player.videoPath !== path)
    return
  // Sound only, whatever the name says (an .mp4 holding a song), or a format
  // only an audio file has: what the player always called it.
  if (!failed && (s.video === null || (s.video === undefined && s.container === null))) {
    player.audioOnly = true
    return
  }
  const info = explainNoPicture(s, failed, file.name, isAndroidApp ? 'phone' : 'computer')
  player.noPicture = info
  if (path && !told.has(path)) {
    told.add(path)
    // The stage under it has the ffmpeg line, with its copy button.
    toast.warn(info.title, {
      detail: info.toast,
      wrap: true,
      icon: 'i-carbon-video-off',
      duration: 12_000,
      key: 'no-picture',
    })
  }
}
