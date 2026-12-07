const BY_HAND = ['click', 'keydown', 'pointerdown', 'pointerup', 'touchend']

/**
 * Whether a click, tap or key of the user's own is being handled right now.
 * Not navigator.userActivation, which stays on for seconds, so a timer would
 * pass for the user too. Esc and ` are panic's keys and don't count.
 */
export function inUserEvent(): boolean {
  const e = window.event as KeyboardEvent | undefined
  return !!e?.isTrusted && BY_HAND.includes(e.type) && !e.repeat && e.key !== 'Escape' && e.key !== '`'
}
