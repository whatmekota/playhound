import type { Bindings, Chord, HotkeyId, HotkeyPrefs } from '~/lib/hotkeys'
import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import {
  bindingIndex,
  chordFromString,
  chordId,
  chordOf,
  chordToString,
  defaultKeys,
  effectiveBindings,
  emptyPrefs,
  forAction,
  hotkeyAction,
  keycaps,
  MAX_KEYS,
  normalizePrefs,
  sameKeys,
} from '~/lib/hotkeys'
import { KEYS } from '~/lib/persist'
import { keyLabel } from '~/lib/platform'

/** Something a key can be given to: one of playhound's actions, or a plugin's command (`<plugin id>/<command id>`). */
export type KeyTarget = { kind: 'app', id: HotkeyId } | { kind: 'plugin', key: string }

/**
 * The keyboard shortcuts as they are now: the defaults in lib/hotkeys with the
 * user's changes over them (Settings → Keyboard), kept in KEYS.hotkeys.
 *
 * The shell and the player ask match() which action a key press is; the list
 * (?), the palette and every tooltip that shows a key ask for its keys here,
 * so they show the keys in use rather than the defaults. The plugin store
 * reads the user's picks for plugins' commands, and keeps plugins off
 * playhound's keys, from here too.
 */
export const useHotkeyStore = defineStore('hotkeys', () => {
  const prefs = useLocalStorage<HotkeyPrefs>(KEYS.hotkeys.key, emptyPrefs(), {
    serializer: {
      read: (v) => {
        try {
          return normalizePrefs(JSON.parse(v))
        }
        catch {
          return emptyPrefs()
        }
      },
      write: v => JSON.stringify(v),
    },
  })

  /** The keyboard layout's names for keys, where the browser gives them (Chromium). */
  const layout = shallowRef<ReadonlyMap<string, string> | null>(null)
  const kb = (globalThis.navigator as { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } } | undefined)?.keyboard
  kb?.getLayoutMap?.().then((m) => {
    layout.value = new Map(m)
  }).catch(() => {})

  const bindings = computed<Bindings>(() => effectiveBindings(prefs.value))
  const index = computed(() => bindingIndex(bindings.value))

  // ─── Reading ───────────────────────────────────────────────────────────────

  /** The action a key press runs, if it is one of `owner`'s. */
  function match(e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, owner: 'shell' | 'player'): HotkeyId | null {
    const id = index.value.get(chordId(chordOf(e)))
    return id && hotkeyAction(id).owner === owner ? id : null
  }

  /** The action this key belongs to now, if any (panic's with Shift too). */
  const ownerOf = (c: Chord): HotkeyId | null => index.value.get(chordId(c)) ?? null

  /** An action's keys now (not its fixed ones). */
  const keysOf = (id: HotkeyId): Chord[] => bindings.value[id] ?? []

  /** A key's keycaps, named as on this keyboard. */
  const caps = (c: Chord): string[] => keycaps(c, layout.value)

  /** Everything that runs an action, as keycaps: its fixed keys, then its own. */
  function shown(id: HotkeyId): string[][] {
    const fixed = (hotkeyAction(id).fixed ?? []).map(f => keyLabel(f).split(' + '))
    return [...fixed, ...keysOf(id).map(caps)]
  }

  /** The first key that runs an action, as keycaps (the palette); undefined with none. */
  const capsOf = (id: HotkeyId): string[] | undefined => shown(id)[0]

  /**
   * For a tooltip's key: the first key of each action, "Shift S"; several
   * actions with " / " between ("- / =").  Undefined when none has a key, so
   * the tooltip shows no key rather than a wrong one.
   */
  function tip(...ids: HotkeyId[]): string | undefined {
    const parts = ids.map(capsOf).filter((k): k is string[] => !!k).map(k => k.join(' '))
    return parts.length ? parts.join(' / ') : undefined
  }

  /** For a sentence: "Shift + C"; null when the action has no key, for the sentence to leave it out. */
  function say(id: HotkeyId): string | null {
    const k = capsOf(id)
    return k ? k.join(' + ') : null
  }

  const changed = (id: HotkeyId) => !!prefs.value.app[id]

  /** The key the user gave a plugin's command: a chord, null for none, undefined if they didn't. */
  function pluginPick(key: string): Chord | null | undefined {
    const list = prefs.value.plugins[key]
    if (!list)
      return undefined
    return list.length ? chordFromString(list[0]) : null
  }

  /** The plugin command (by key) the user gave this chord to, other than `except`. */
  function pickedBy(c: Chord, except?: string): string | null {
    const want = chordId(c)
    for (const [key, list] of Object.entries(prefs.value.plugins)) {
      if (key === except || !list.length)
        continue
      const k = chordFromString(list[0])
      if (k && chordId(k) === want)
        return key
    }
    return null
  }

  // ─── Changing ──────────────────────────────────────────────────────────────

  /** `p` with an action on these keys; back on its defaults, the change is forgotten. */
  function withKeys(p: HotkeyPrefs, id: HotkeyId, keys: Chord[]): HotkeyPrefs {
    const seen = new Set<string>()
    const list = keys.map(c => forAction(id, c)).filter((c) => {
      const k = chordId(c)
      if (seen.has(k))
        return false
      seen.add(k)
      return true
    }).slice(0, MAX_KEYS)
    const app = { ...p.app }
    if (sameKeys(list, defaultKeys(id)))
      delete app[id]
    else
      app[id] = list.map(chordToString)
    return { ...p, app }
  }

  /** `p` with a plugin's command on this key, or none. */
  const withPick = (p: HotkeyPrefs, key: string, c: Chord | null): HotkeyPrefs =>
    ({ ...p, plugins: { ...p.plugins, [key]: c ? [chordToString(c)] : [] } })

  /** Give an action these keys; back on its defaults, the change is forgotten. */
  function setKeys(id: HotkeyId, keys: Chord[]) {
    prefs.value = withKeys(prefs.value, id, keys)
  }

  function setPluginPick(key: string, c: Chord | null) {
    prefs.value = withPick(prefs.value, key, c)
  }

  function resetPluginPick(key: string) {
    const plugins = { ...prefs.value.plugins }
    delete plugins[key]
    prefs.value = { ...prefs.value, plugins }
  }

  /** Whether `id`'s key `c` is the one pressed as `pressed` (panic's answer with Shift too). */
  const holds = (id: HotkeyId, c: Chord, pressed: Chord) => chordId(forAction(id, c)) === chordId(forAction(id, pressed))

  /**
   * Back to its own keys. One that is on another action now comes back from
   * it, and a plugin's command the user gave it loses it; what was taken, from
   * which action or command, is returned for saying so.
   */
  function resetKeys(id: HotkeyId): { chord: Chord, from: KeyTarget }[] {
    const taken: { chord: Chord, from: KeyTarget }[] = []
    for (const c of defaultKeys(id)) {
      const other = ownerOf(c)
      if (other && other !== id) {
        setKeys(other, keysOf(other).filter(k => !holds(other, k, c)))
        taken.push({ chord: c, from: { kind: 'app', id: other } })
      }
      const plugin = pickedBy(c)
      if (plugin) {
        setPluginPick(plugin, null)
        taken.push({ chord: c, from: { kind: 'plugin', key: plugin } })
      }
    }
    const app = { ...prefs.value.app }
    delete app[id]
    prefs.value = { ...prefs.value, app }
    return taken
  }

  /** Every key back as it came, plugins' commands on the keys they ask for. */
  function resetAll() {
    prefs.value = emptyPrefs()
  }

  /**
   * Put `chord` on `target`, in place of `replacing` or as one more key. If
   * `holder` has it now (as `held`: for panic, which answers with Shift too,
   * the Shift form may be what another has), it loses it — or, with `swap` and
   * something replaced, gets the replaced key in its place.
   */
  function assign(target: KeyTarget, chord: Chord, replacing: Chord | null, holder: KeyTarget | null, swap = false, held: Chord = chord) {
    // Both worked out from the keys as they are, then kept in one go: done one
    // after the other, the first change would already have moved the keys the
    // second looks at.
    let next = prefs.value
    if (holder) {
      const giveBack = swap ? replacing : null
      if (holder.kind === 'app') {
        const keys = keysOf(holder.id)
        next = withKeys(next, holder.id, giveBack
          ? keys.map(k => (holds(holder.id, k, held) ? giveBack : k))
          : keys.filter(k => !holds(holder.id, k, held)))
      }
      else {
        next = withPick(next, holder.key, giveBack)
      }
    }
    if (target.kind === 'app') {
      const keys = keysOf(target.id)
      next = withKeys(next, target.id, replacing
        ? keys.map(k => (holds(target.id, k, replacing) ? chord : k))
        : [...keys, chord])
    }
    else {
      next = withPick(next, target.key, chord)
    }
    prefs.value = next
  }

  /** Take one key off an action, or a plugin command's key away. */
  function remove(target: KeyTarget, c: Chord) {
    if (target.kind === 'app')
      setKeys(target.id, keysOf(target.id).filter(k => !holds(target.id, k, c)))
    else
      setPluginPick(target.key, null)
  }

  return {
    prefs,
    layout,
    bindings,
    match,
    ownerOf,
    keysOf,
    caps,
    shown,
    capsOf,
    tip,
    say,
    changed,
    pluginPick,
    pickedBy,
    setKeys,
    setPluginPick,
    resetPluginPick,
    resetKeys,
    resetAll,
    assign,
    remove,
  }
})
