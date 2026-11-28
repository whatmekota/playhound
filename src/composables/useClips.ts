import type { Clip } from '~/lib/clips'
import { computed } from 'vue'
import { analyseActions, scriptAnalysisKey } from '~/composables/useScriptAnalysis'
import { toast } from '~/composables/useToast'
import { chapterAt, chaptersForScript } from '~/lib/chapters'
import { defaultClipLabel, rangeLabel } from '~/lib/clips'
import { forgetClipFrame } from '~/lib/thumbs'
import { useClipStore } from '~/stores/clipStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useUiStore } from '~/stores/uiStore'
import { useCompactLayout } from './useCompactLayout'

/**
 * Clip actions shared by the loop popover, the timeline's menu, the
 * Bookmarks panel, the Clips view, the command palette and Shift + A:
 * keeping the A–B loop as a clip, deleting one, opening Clips.
 */

/** The video's file name, the key clips (and bookmarks) use. */
export function loadedVideoName(): string | null {
  const player = usePlayerStore()
  if (!player.videoPath || player.videoKind === 'external')
    return null
  return player.videoPath.split(/[\\/]/).pop() ?? null
}

/** The script's chapter at a moment of the loaded video, when it has chapters. */
export function chapterNameAt(seconds: number): string | null {
  const scripts = useScriptStore()
  const s = scripts.primaryScript ?? scripts.activeScripts[0] ?? null
  if (!s)
    return null
  const peaks = analyseActions(s.parsed.actions, scriptAnalysisKey(s)).peaks
  const chapters = chaptersForScript(s, usePlayerStore().videoDuration, peaks, usePlaybackStore().scriptMetadata)
  // A hair past the moment, so a loop set to a chapter's start names that chapter.
  return chapters.length > 1 ? chapterAt(chapters, seconds * 1000 + 1)?.name ?? null : null
}

/** Open the Clips view; on a phone, out from under any panel covering it. */
export function openClips() {
  const ui = useUiStore()
  if (useCompactLayout().value) {
    if (ui.pinned)
      ui.closeInspector(ui.pinned)
    ui.closeInspector()
  }
  ui.openView('clips')
}

/** The loop as it stands, when there is one to keep. */
function currentLoop(): { videoName: string, start: number, end: number } | null {
  const player = usePlayerStore()
  const videoName = loadedVideoName()
  if (!videoName || player.loopStart === null || player.loopEnd === null)
    return null
  return { videoName, start: Math.min(player.loopStart, player.loopEnd), end: Math.max(player.loopStart, player.loopEnd) }
}

/** The saved clip the A–B loop is on right now, if it is one. */
export function useSavedLoop() {
  const clips = useClipStore()
  const player = usePlayerStore()
  return computed<Clip | null>(() => {
    if (!player.hasLoop)
      return null
    const loop = currentLoop()
    return loop ? clips.findSame(loop.videoName, loop.start, loop.end) ?? null : null
  })
}

/** A clip's name and where it is, unless the name already says (a range, or a chapter and its start). */
const withRange = (label: string, range: string) => (/\d:\d\d/.test(label) ? label : `${label} · ${range}`)

/** Keep the A–B loop as a clip, named after the chapter at A, and say so. */
export function saveLoopAsClip(): Clip | null {
  const clips = useClipStore()
  const loop = currentLoop()
  if (!loop) {
    toast('Set A and B first', { detail: 'A clip is the stretch between them', icon: 'i-carbon-cut', key: 'clip-save' })
    return null
  }
  const range = rangeLabel(loop.start, loop.end)
  const action = { label: 'Open Clips', run: openClips }
  const same = clips.findSame(loop.videoName, loop.start, loop.end)
  if (same) {
    toast('Already saved', { detail: withRange(same.label, range), icon: 'i-carbon-cut', key: 'clip-save', action })
    return same
  }
  const label = defaultClipLabel(loop.start, loop.end, chapterNameAt(loop.start), clips.forVideo(loop.videoName).map(c => c.label))
  const clip = clips.add(loop.videoName, loop.start, loop.end, label)
  if (!clip) {
    toast('Too short for a clip', { detail: 'Make the loop at least half a second', icon: 'i-carbon-cut', key: 'clip-save' })
    return null
  }
  toast.success('Clip saved', { detail: withRange(label, range), icon: 'i-carbon-cut', key: 'clip-save', action })
  return clip
}

/** Delete a clip (from its lists too), with Undo. */
export function deleteClip(clip: Clip) {
  const clips = useClipStore()
  const removed = clips.remove(clip.id)
  if (!removed)
    return
  forgetClipFrame(clip)
  toast('Clip deleted', {
    detail: clip.label,
    icon: 'i-carbon-trash-can',
    key: 'clip-delete',
    action: { label: 'Undo', run: () => clips.restore(removed) },
  })
}

/** Whether the A–B loop is on and set to this clip (of the video playing). */
export function isLoopingClip(clip: Clip): boolean {
  const player = usePlayerStore()
  return player.loopActive
    && loadedVideoName() === clip.videoName
    && Math.abs((player.loopStart ?? -1) - clip.start) < 0.05
    && Math.abs((player.loopEnd ?? -1) - clip.end) < 0.3
}
