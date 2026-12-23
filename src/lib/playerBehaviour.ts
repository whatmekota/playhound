import { useLocalStorage } from '@vueuse/core'
import { KEYS } from '~/lib/persist'

/**
 * How the player behaves, as the viewer set it (Settings → Player controls →
 * Behaviour): when the controls over the video hide, how far the arrow keys
 * and a double-click seek, and whether the clock's right-hand time is the
 * video's length or what is left of it. The defaults are what the player did
 * before any of it could be changed.
 */
export interface PlayerBehaviour {
  /** The controls over the video hide after this long without the pointer moving; 0 keeps them. */
  hideAfterMs: number
  /** Arrow keys, seconds. */
  seekStep: number
  /** Shift + arrow keys, seconds. */
  seekStepFar: number
  /** A double-click (or double tap) on a side of the video, seconds. */
  doubleTap: number
  /** The clock's right-hand time. */
  clock: 'duration' | 'remaining'
}

export const HIDE_AFTER_OPTIONS = [
  { value: 1500, label: 'Soon' },
  { value: 2600, label: 'Normal' },
  { value: 5000, label: 'Late' },
  { value: 0, label: 'Never' },
] as const
export const SEEK_STEP_OPTIONS = [3, 5, 10] as const
export const SEEK_STEP_FAR_OPTIONS = [15, 30, 60] as const
export const DOUBLE_TAP_OPTIONS = [5, 10, 15, 30] as const

export const DEFAULT_BEHAVIOUR: PlayerBehaviour = {
  hideAfterMs: 2600,
  seekStep: 5,
  seekStepFar: 30,
  doubleTap: 10,
  clock: 'duration',
}

function oneOf<T>(raw: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(raw as T) ? raw as T : fallback
}

/** Whatever was stored, made into settings the player can use: anything unknown is the default. */
export function normaliseBehaviour(raw: unknown): PlayerBehaviour {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const d = DEFAULT_BEHAVIOUR
  return {
    hideAfterMs: oneOf(r.hideAfterMs, HIDE_AFTER_OPTIONS.map(o => o.value as number), d.hideAfterMs),
    seekStep: oneOf<number>(r.seekStep, SEEK_STEP_OPTIONS, d.seekStep),
    seekStepFar: oneOf<number>(r.seekStepFar, SEEK_STEP_FAR_OPTIONS, d.seekStepFar),
    doubleTap: oneOf<number>(r.doubleTap, DOUBLE_TAP_OPTIONS, d.doubleTap),
    clock: oneOf<PlayerBehaviour['clock']>(r.clock, ['duration', 'remaining'], d.clock),
  }
}

/** "+5s", "−30s": one way of writing a seek, wherever it is said. */
export function seekLabel(delta: number): string {
  return `${delta < 0 ? '−' : '+'}${Math.abs(delta)}s`
}

/** The settings, shared by everything that reads them. Change one with `setBehaviour`. */
export const playerBehaviour = useLocalStorage<PlayerBehaviour>(KEYS.playerBehaviour.key, { ...DEFAULT_BEHAVIOUR }, {
  serializer: {
    read: (v) => {
      try {
        return normaliseBehaviour(JSON.parse(v))
      }
      catch {
        return normaliseBehaviour(null)
      }
    },
    write: v => JSON.stringify(v),
  },
})

export function setBehaviour(patch: Partial<PlayerBehaviour>) {
  playerBehaviour.value = normaliseBehaviour({ ...playerBehaviour.value, ...patch })
}
