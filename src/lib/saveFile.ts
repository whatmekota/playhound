import { isAndroidApp } from './android/detect'

/**
 * Saving a file the app made (a backup, a script, a share card, a plugin's
 * files.save), one way everywhere:
 *
 * - the desktop app and Chrome / Edge: the system's save dialog
 *   (showSaveFilePicker), or with `dialog: false` a plain download;
 * - a browser without that dialog: a download (a link with `download`);
 * - the Android app: Android's own Save as screen (lib/android/app.ts
 *   saveFileAs). Its WebView does nothing with a download link, so a link
 *   there saved nothing at all. Where that screen is missing, the share
 *   sheet, which can still save to Files or Drive.
 *
 * Say "saved" only for `saved`; a `download` is up to the browser, and
 * `cancelled` means the user backed out, which needs no message.
 */

export type SaveResult
  /** Written where the user picked. `handle` is the file, where the browser gives one. */
  = | { kind: 'saved', name: string, handle?: FileSystemFileHandle }
    /** Handed to the browser as a download. */
    | { kind: 'download', name: string }
    /** Android's share sheet, where there is no Save as screen. */
    | { kind: 'shared', name: string }
    | { kind: 'cancelled' }

export interface SaveOptions {
  /**
   * The desktop app and Chrome / Edge: false for a plain download instead of
   * the save dialog (as the app always did for that file). Android asks
   * where either way.
   */
  dialog?: boolean
  /** The dialog remembers its last folder under this id. */
  id?: string
  /** The folder the dialog opens in: a handle, or 'documents', 'pictures'… */
  startIn?: FileSystemHandle | string | null
  /** The dialog's file types; by default the name's extension. */
  types?: { description: string, accept: Record<string, string[]> }[]
  /** For string data: its type, by default from the name. */
  mime?: string
}

const MIME_BY_EXT: Record<string, string> = {
  json: 'application/json',
  funscript: 'application/json',
  goon: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  txt: 'text/plain',
  csv: 'text/csv',
  vtt: 'text/vtt',
  srt: 'text/plain',
}

function extOf(name: string): string | null {
  return /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase() ?? null
}

/** A file's type from its name, for data handed over as a string. */
export function mimeFor(name: string): string {
  return MIME_BY_EXT[extOf(name) ?? ''] ?? 'text/plain'
}

/** The plain download: a link with `download`, clicked. */
export function downloadBlob(blob: Blob, name: string): void {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
}

/** The dialog's file type for `name`: its extension, under the blob's type. */
function typesFor(name: string, mime: string): SaveOptions['types'] {
  const ext = extOf(name)
  return ext ? [{ description: ext.toUpperCase(), accept: { [mime || 'application/octet-stream']: [`.${ext}`] } }] : undefined
}

function isUnavailable(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code
  return code === 'UNAVAILABLE' || code === 'UNIMPLEMENTED'
}

/**
 * Save `data` as `name` where the user picks. Call it from a click: the save
 * dialog needs one (without, it falls back to a download).
 */
export async function saveFile(data: Blob | string, name: string, opts: SaveOptions = {}): Promise<SaveResult> {
  const blob = typeof data === 'string' ? new Blob([data], { type: opts.mime ?? mimeFor(name) }) : data

  if (isAndroidApp) {
    const { saveFileAs, shareFile } = await import('./android/app')
    try {
      const r = await saveFileAs(blob, name)
      return r ? { kind: 'saved', name: r.name } : { kind: 'cancelled' }
    }
    catch (err) {
      if (!isUnavailable(err))
        throw err
      await shareFile(blob, name, name)
      return { kind: 'shared', name }
    }
  }

  const pick = opts.dialog === false ? undefined : (globalThis as any).showSaveFilePicker
  if (typeof pick !== 'function') {
    downloadBlob(blob, name)
    return { kind: 'download', name }
  }
  let handle: FileSystemFileHandle
  try {
    const types = opts.types ?? typesFor(name, blob.type)
    handle = await pick({
      suggestedName: name,
      ...(opts.id ? { id: opts.id } : {}),
      ...(opts.startIn ? { startIn: opts.startIn } : {}),
      ...(types ? { types } : {}),
    })
  }
  catch (err) {
    if ((err as DOMException)?.name === 'AbortError')
      return { kind: 'cancelled' }
    // No dialog without a click, or a type it won't take: a download instead.
    downloadBlob(blob, name)
    return { kind: 'download', name }
  }
  const w = await (handle as any).createWritable()
  await w.write(blob)
  await w.close()
  return { kind: 'saved', name: handle.name, handle }
}
