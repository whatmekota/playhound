import type { Sniff } from './codecSniff'
import { describeVideo, playableHere } from './codecSniff'

/**
 * A video that shows no picture here, in words: what it is and what to do.
 * The player shows it in place of the picture (NoPictureStage) and says it
 * once in a toast, instead of calling the video "audio" or showing black.
 */
export interface NoPicture {
  /** For the chip: "HEVC", "WMV", "AVI"; null when the file did not say. */
  short: string | null
  /** It would not open at all (no sound either), rather than playing with no picture. */
  failed: boolean
  hevc: boolean
  /** One line: "No picture: this video is HEVC". */
  title: string
  /** What it is, why, and what to do (on the stage, above the ffmpeg line). */
  detail: string
  /** The same, shorter, for the toast. */
  toast: string
  /** Converting it with ffmpeg; null when converting would not help (a damaged file). */
  command: string | null
}

const CONVERT = 'Convert it to H.264 with HandBrake, or with ffmpeg.'
const CONVERT_SHORT = 'Convert it to H.264 with HandBrake or ffmpeg.'

/** The ffmpeg line that makes an H.264 MP4 of `name`, beside it. */
export function convertCommand(name: string): string {
  const file = name.replace(/^.*[\\/]/, '') || 'video'
  const base = file.replace(/\.[^.]+$/, '') || 'video'
  const out = /\.mp4$/i.test(file) ? `${base} (H.264).mp4` : `${base}.mp4`
  const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`
  return `ffmpeg -i ${q(file)} -c:v libx264 -crf 18 -c:a aac ${q(out)}`
}

/**
 * Why `fileName` has no picture, from what its bytes say. `failed`: the
 * player could not open it at all, as opposed to playing its sound only.
 */
export function explainNoPicture(s: Sniff, failed: boolean, fileName: string, device: 'computer' | 'phone' = 'computer'): NoPicture {
  const label = describeVideo(s)
  const short = label?.short ?? null
  const command = convertCommand(fileName)

  // A codec that plays here, in a container that opens: the file itself is the trouble.
  if (failed && label && s.video && playableHere(s) === 'yes') {
    const detail = `It's ${label.name}, which plays here, so the file may be damaged or cut short.`
    return { short, failed, hevc: false, title: 'Can\'t play this video', detail, toast: detail, command: null }
  }
  if (label && short === 'HEVC') {
    return {
      short,
      failed,
      hevc: true,
      title: failed ? 'Can\'t play this video: it\'s HEVC' : 'No picture: this video is HEVC',
      detail: `It's ${label.name}, and this ${device}'s graphics card can't decode this kind of HEVC (it has no HEVC decoder, or the video is 4:2:2, 4:4:4 or 12-bit). ${CONVERT}`,
      toast: `This ${device}'s graphics card can't decode this kind of HEVC (no HEVC decoder, or 4:2:2, 4:4:4 or 12-bit). ${CONVERT_SHORT}`,
      command,
    }
  }
  if (label) {
    return {
      short,
      failed,
      hevc: false,
      title: failed ? `Can't play this video: it's ${short}` : `No picture: this video is ${short}`,
      detail: failed
        ? `playhound can't play ${label.name}. ${CONVERT}`
        : `playhound can't decode ${label.name}, so only the sound plays. ${CONVERT}`,
      toast: failed
        ? `playhound can't play ${label.name}. ${CONVERT_SHORT}`
        : `playhound can't decode ${label.name}; only the sound plays. ${CONVERT_SHORT}`,
      command,
    }
  }
  return {
    short,
    failed,
    hevc: false,
    title: failed ? 'Can\'t play this video' : 'No picture',
    detail: failed
      ? `playhound can't read this kind of file. ${CONVERT}`
      : `playhound can't decode this video's picture, so only the sound plays. ${CONVERT}`,
    toast: failed
      ? `playhound can't read this kind of file. ${CONVERT_SHORT}`
      : `playhound can't decode this video's picture; only the sound plays. ${CONVERT_SHORT}`,
    command,
  }
}
