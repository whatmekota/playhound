import { ref } from 'vue'

/**
 * Which layer is on top: dialogs, popovers and menus push themselves here
 * while open, so Escape (and anything else meant for "the thing in front")
 * is handled by the top one only, and the shell can tell that something is
 * open over it.
 *
 *   const id = pushOverlay()      // on open
 *   if (isTopOverlay(id)) …       // in the key handler
 *   popOverlay(id)                // on close
 *
 * The Android back stack (lib/android/back.ts) is the same shape.
 */
const stack = ref<symbol[]>([])

/** Put a layer on top. Keep the id it returns for the other calls. */
export function pushOverlay(name = 'overlay'): symbol {
  const id = Symbol(name)
  stack.value = [...stack.value, id]
  return id
}

/** Take a layer off, wherever it is in the stack. Unknown or already gone: nothing happens. */
export function popOverlay(id: symbol | null | undefined): void {
  if (id && stack.value.includes(id))
    stack.value = stack.value.filter(x => x !== id)
}

export function isTopOverlay(id: symbol | null | undefined): boolean {
  const s = stack.value
  return !!id && s.length > 0 && s[s.length - 1] === id
}

/** How many layers are open (reactive). 0 means the shell has the keys. */
export function overlayDepth(): number {
  return stack.value.length
}

/**
 * Escape pressed inside an open native select picker closes the picker and
 * nothing else: the browser does that itself, so the layer holding the select
 * must neither close nor let the press through to the shell (where Escape with
 * nothing open is the panic key).
 */
export function escapeIsForPicker(e: KeyboardEvent): boolean {
  const t = e.target
  if (t instanceof HTMLOptionElement)
    return true
  if (t instanceof HTMLSelectElement) {
    try {
      return t.matches(':open')
    }
    catch {
      return false
    }
  }
  return false
}
