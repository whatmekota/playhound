/**
 * A write that waits for things to settle: `touch()` (re)starts the wait,
 * `flush()` writes at once when one is waiting and does nothing otherwise.
 * For state saved to localStorage that can change on every pointer move (a
 * drawer being resized, a slider): one write once it rests, and a flush when
 * the page is going away.
 */
export interface LaterWrite {
  /** Something changed: write once nothing has for `ms`. */
  touch: () => void
  /** Write now if a write is waiting. */
  flush: () => void
  /** Whether a write is waiting. */
  pending: () => boolean
  /** Drop a waiting write without writing. */
  cancel: () => void
}

export function laterWrite(write: () => void, ms: number): LaterWrite {
  let timer: ReturnType<typeof setTimeout> | null = null
  function cancel() {
    if (timer !== null)
      clearTimeout(timer)
    timer = null
  }
  function flush() {
    if (timer === null)
      return
    cancel()
    write()
  }
  function touch() {
    cancel()
    timer = setTimeout(flush, ms)
  }
  return { touch, flush, cancel, pending: () => timer !== null }
}

/**
 * Flush when the page is hidden or going away (a reload, the window closing,
 * the Android app sent to the background). Returns the undo.
 */
export function flushOnLeave(w: LaterWrite): () => void {
  const onHide = () => document.visibilityState === 'hidden' && w.flush()
  window.addEventListener('pagehide', w.flush)
  document.addEventListener('visibilitychange', onHide)
  return () => {
    window.removeEventListener('pagehide', w.flush)
    document.removeEventListener('visibilitychange', onHide)
  }
}
