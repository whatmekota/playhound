import type { SaveAsResult } from '~/lib/scriptFiles'
import { fileHandleOf } from '~/lib/browserApi'
import { fileExists, saveTextAs, writeTextFile } from '~/lib/scriptFiles'
import { useLibraryStore } from '~/stores/libraryStore'

/**
 * Where a file dialog for this video should open: the video's own folder (a
 * file picked by hand gives its handle, which opens beside it; a library
 * video its folder in the library). Null when there's none to give (a
 * stream, a dropped file): the dialog opens where it last was.
 */
export async function videoFolder(video: File | null): Promise<FileSystemHandle | null> {
  if (!video)
    return null
  return fileHandleOf(video) ?? await useLibraryStore().writableDirOf(video, false).catch(() => null)
}

/**
 * Save a new funscript beside a video: straight into the video's library
 * folder when the app can write there (never over a file that exists: a
 * number is added instead), otherwise through the save dialog or a
 * download. For anything that makes a script from scratch (a recording, a
 * generated script); edits to a loaded script save through the editor.
 * Call from a click: it may ask for permission to write to the folder.
 */
export async function saveScriptBeside(
  video: File | null,
  name: string,
  text: string,
): Promise<SaveAsResult | { kind: 'beside', file: File }> {
  const dir = video ? await useLibraryStore().writableDirOf(video) : null
  if (!dir)
    return saveTextAs(text, name, await videoFolder(video))
  const base = name.replace(/\.funscript$/i, '')
  let free = name
  for (let n = 2; await fileExists(dir, free); n++)
    free = `${base} ${n}.funscript`
  return { kind: 'beside', file: await writeTextFile(dir, free, text) }
}
