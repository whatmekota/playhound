/**
 * Wraps `fn` so that however often the result is called within one tick, `fn` runs once, after
 * the tick's other work. A saved view sets several refs at once; each has a watcher that wants
 * the list reloaded, and this turns those into one request.
 */
export function oncePerTick(fn: () => void): () => void {
  let queued = false
  return () => {
    if (queued)
      return
    queued = true
    queueMicrotask(() => {
      queued = false
      fn()
    })
  }
}
