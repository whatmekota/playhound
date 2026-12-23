import { isMac, MOD_KEY } from '~/lib/platform'

/**
 * Every keyboard shortcut, in one place, and the keys you gave them.
 *
 * The cheat sheet (?) and Settings → Keyboard render from HOTKEY_GROUPS, and
 * both key handlers dispatch from it: the shell (pages/index.vue) runs the
 * actions marked `owner: 'shell'`, VideoPlayer, which owns the media element,
 * those marked 'player'. So a key cannot exist without being listed.
 *
 * Keys are matched by position (KeyboardEvent.code), so a shortcut sits in the
 * same place on any layout; its label follows the layout where the browser
 * says what it is (keycaps()).
 *
 * Every action has keys of its own (`keys`), and Settings → Keyboard can
 * change them, add more (up to MAX_KEYS) or take them all away. Only what was
 * changed is kept (KEYS.hotkeys, normalizePrefs), and effectiveBindings() lays
 * it over the defaults. A few keys are fixed (`fixed`): they always work and
 * can't be changed or given to anything else.
 *
 * - Esc panics. Panic can have more keys besides (` until you change it), but
 *   never none: it is the key that has to work without looking, from any
 *   screen, and the panic cover, the phone's notification and the README all
 *   say Esc. Panic's keys work with Shift held or not, for the same reason.
 * - Ctrl K opens the palette, even from inside a text field.
 * - ? shows the list, where the way to change keys is; it is matched by the
 *   character, so it is wherever ? is on the layout.
 *
 * Rows that are not keys you can change (mouse gestures, the script editor's
 * keys, F11 in the pop-out) are listed as they are (HotkeyInfo).
 */

// ─── Chords ──────────────────────────────────────────────────────────────────

export interface Chord {
  /** KeyboardEvent.code: where the key is, whatever the layout. */
  code: string
  /** Ctrl, or Cmd on a Mac. */
  ctrl: boolean
  alt: boolean
  shift: boolean
}

/**
 * The keys a shortcut can be on. Not Esc (panic, and closing things), Tab and
 * Enter (moving between buttons and pressing them), modifiers on their own,
 * or the lock, media and system keys.
 */
const CODE_RE = /^(?:Key[A-Z]|Digit\d|Numpad(?:\d|Add|Subtract|Multiply|Divide|Decimal)|F(?:[1-9]|1[0-2])|Arrow(?:Up|Down|Left|Right)|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|IntlBackslash|Minus|Equal|Backquote)$/

/** Codes that only say a modifier went down: a shortcut waits for the key after them. */
export const isModifierCode = (code: string) => /^(?:Shift|Control|Alt|Meta|OS)(?:Left|Right)?$|^AltGraph$|^CapsLock$|^Fn/.test(code)

/** One string per chord, for comparing. */
export const chordId = (c: Chord) => `${c.ctrl ? 'C' : ''}${c.alt ? 'A' : ''}${c.shift ? 'S' : ''}-${c.code}`

/** The chord a key press makes. Cmd counts as Ctrl. */
export function chordOf(e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): Chord {
  return { code: e.code, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey }
}

/** As kept: "Ctrl+Shift+KeyY", "ArrowLeft". */
export function chordToString(c: Chord): string {
  return [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', c.code].filter(Boolean).join('+')
}

/** "Shift+KeyS" → a chord; null if it isn't one a shortcut can be. */
export function chordFromString(input: unknown): Chord | null {
  if (typeof input !== 'string' || input.length > 40)
    return null
  const parts = input.split('+')
  const code = parts.pop()!
  if (!CODE_RE.test(code))
    return null
  const c: Chord = { code, ctrl: false, alt: false, shift: false }
  for (const m of parts) {
    const k = m === 'Ctrl' ? 'ctrl' : m === 'Alt' ? 'alt' : m === 'Shift' ? 'shift' : null
    if (!k || c[k])
      return null
    c[k] = true
  }
  return c
}

const sameChord = (a: Chord, b: Chord) => chordId(a) === chordId(b)

/**
 * Who has this chord among the browser and the window, whatever playhound
 * does; null if neither. Plugins can't have these either (plugins/shortcuts).
 */
export function browserHas(c: Chord): 'the browser' | 'the window' | null {
  // Ctrl with any key and no Shift is the browser's and the app's: copy,
  // paste, select all, undo, the palette, interface size…
  if (c.ctrl && !c.shift)
    return 'the browser'
  // Reload, caret browsing, fullscreen, devtools.
  if (!c.ctrl && !c.alt && ['F5', 'F7', 'F11', 'F12'].includes(c.code))
    return 'the browser'
  if (c.ctrl && c.shift && !c.alt && ['KeyI', 'KeyJ', 'KeyC', 'KeyR', 'KeyN', 'KeyT', 'KeyW', 'KeyQ', 'KeyZ', 'KeyV', 'KeyB', 'Delete'].includes(c.code))
    return 'the browser'
  if (c.alt && !c.ctrl && !c.shift) {
    // Menus, and back and forward.
    if (['KeyD', 'KeyE', 'KeyF', 'ArrowLeft', 'ArrowRight', 'Home'].includes(c.code))
      return 'the browser'
    if (c.code === 'F4' || c.code === 'Space')
      return 'the window'
  }
  return null
}

/**
 * Why a chord can't be a shortcut, in a few words; null if it can. `key` is
 * the character the press made, when there was one: ? is the list's, on
 * whichever key it is.
 */
export function whyNot(c: Chord, key?: string): string | null {
  if (c.code === 'Escape')
    return 'Esc is kept for panic and for closing things'
  if (c.code === 'Tab')
    return 'Tab moves between buttons and fields'
  if (c.code === 'Enter' || c.code === 'NumpadEnter')
    return 'Enter presses the button you are on'
  if (!CODE_RE.test(c.code))
    return 'That key can’t be a shortcut'
  if (key === '?' && !c.ctrl && !c.alt)
    return '? always opens the list of shortcuts'
  if (c.ctrl && !c.shift)
    return `${MOD_KEY} with a key is the browser’s: copy, paste, the palette and more`
  const who = browserHas(c)
  if (who)
    return `${who === 'the window' ? 'The window' : 'The browser'} uses that key`
  return null
}

// ─── Labels ──────────────────────────────────────────────────────────────────

const NAMES: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'Space',
  Backspace: 'Backspace',
  Delete: 'Del',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: '\'',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlBackslash: '\\',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
}

/**
 * What a key is called. `layout` is the browser's keyboard layout map, where it
 * gives one (navigator.keyboard.getLayoutMap(), Chromium): on a German board
 * KeyZ is labelled Y and Minus ß. Digits keep their digit, which is on the key
 * on every layout, even where it needs Shift.
 */
export function keyName(code: string, layout?: ReadonlyMap<string, string> | null): string {
  const local = layout?.get(code)
  if (local && local.trim().length === 1 && (code.startsWith('Key') || code in NAMES) && !code.startsWith('Numpad')) {
    // ß would come out as SS.
    const up = local.toUpperCase()
    return up.length === 1 ? up : local
  }
  if (code.startsWith('Key'))
    return code.slice(3)
  if (code.startsWith('Digit'))
    return code.slice(5)
  if (code.startsWith('Numpad'))
    return NAMES[code] ?? `Num ${code.slice(6)}`
  return NAMES[code] ?? code
}

/** The chord as keycaps: ['Ctrl', 'Shift', 'Y']; ⌘ for Ctrl on a Mac. */
export function keycaps(c: Chord, layout?: ReadonlyMap<string, string> | null): string[] {
  return [c.ctrl && MOD_KEY, c.alt && (isMac ? '⌥' : 'Alt'), c.shift && 'Shift', keyName(c.code, layout)]
    .filter((k): k is string => !!k)
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export type ShellAction
  = | 'bookmark' | 'save-clip' | 'star' | 'next' | 'prev' | 'random' | 'panic' | 'help'
    | 'view-player' | 'view-library' | 'view-playlists'
    | 'queue' | 'library-panel' | 'device' | 'shuffle' | 'repeat' | 'palette'
    | 'edge' | 'edge-release' | 'intensity-up' | 'intensity-down' | 'next-peak' | 'finish' | 'came'
    | 'tap-tempo' | 'tap-clear' | 'record'
    | 'ban-clip' | 'ban-video'

export type PlayerAction
  = | 'play-pause' | 'seek-back' | 'seek-forward' | 'seek-back-far' | 'seek-forward-far'
    | 'chapter-prev' | 'chapter-next' | 'fullscreen' | 'popout' | 'subtitles' | 'subtitle-track'
    | 'hide-controls' | 'volume-up' | 'volume-down' | 'mute' | 'slower' | 'faster' | 'speed-reset'

export type HotkeyId = ShellAction | PlayerAction

/** Something a key does: its keys can be changed. */
export interface HotkeyAction {
  id: HotkeyId
  label: string
  /** Which handler runs it: the shell, or the player (which owns the video). */
  owner: 'shell' | 'player'
  /** Its keys until they are changed, as kept: "Shift+KeyS". */
  keys: string[]
  /** Keys it always has besides, as shown; they can't be changed or given away. */
  fixed?: string[]
  /** Its keys work with Shift held or not (panic: easy to hit without looking). */
  loose?: true
}

/** A row of the list that isn't a key you can change: a gesture, or the editor's. */
export interface HotkeyInfo {
  /** As shown: "Double-click centre", "Ctrl + Z". */
  shown: string
  label: string
  /** The editor's keys only work while it is open, and win over the others then. */
  owner: 'player' | 'editor'
}

export type HotkeyRow = HotkeyAction | HotkeyInfo

export const isAction = (r: HotkeyRow): r is HotkeyAction => 'id' in r

export interface HotkeyGroup {
  title: string
  rows: HotkeyRow[]
}

/** Keys an action can have, besides its fixed ones. */
export const MAX_KEYS = 3

const player = (id: PlayerAction, label: string, ...keys: string[]): HotkeyAction => ({ id, label, owner: 'player', keys })
const shell = (id: ShellAction, label: string, ...keys: string[]): HotkeyAction => ({ id, label, owner: 'shell', keys })
const info = (shown: string, label: string, owner: HotkeyInfo['owner'] = 'player'): HotkeyInfo => ({ shown, label, owner })

export const HOTKEY_GROUPS: HotkeyGroup[] = [
  {
    title: 'Playback',
    rows: [
      player('play-pause', 'Play / pause', 'Space'),
      player('seek-back', 'Back a short step (5 seconds unless you changed it in Settings → Player controls)', 'ArrowLeft'),
      player('seek-forward', 'Forward a short step', 'ArrowRight'),
      player('seek-back-far', 'Back a long step (30 seconds unless changed)', 'Shift+ArrowLeft'),
      player('seek-forward-far', 'Forward a long step', 'Shift+ArrowRight'),
      player('chapter-prev', 'Previous chapter of the script', 'Comma'),
      player('chapter-next', 'Next chapter of the script', 'Period'),
      player('fullscreen', 'Fullscreen', 'KeyF'),
      player('popout', 'Pop out — a small window that stays on top; again to bring it back', 'KeyO'),
      info('F11', 'In the pop-out: full screen on its own screen (Fullscreen’s key too); Esc leaves it'),
      player('subtitles', 'Subtitles on / off', 'KeyV'),
      player('subtitle-track', 'Next subtitle track', 'Shift+KeyV'),
      player('hide-controls', 'Hide the controls over the video; moving the mouse or the key again brings them back', 'KeyH'),
      info('Double-click left / right', 'Seek 10 seconds (keep clicking to skip more)'),
      info('Double-click centre', 'Fullscreen'),
      shell('shuffle', 'Shuffle on / off', 'Shift+KeyS'),
      shell('repeat', 'Cycle repeat', 'Shift+KeyR'),
    ],
  },
  {
    title: 'Navigate',
    rows: [
      { id: 'palette', label: 'Command palette', owner: 'shell', keys: [], fixed: ['Ctrl + K'] },
      shell('view-player', 'Player', 'Digit1'),
      shell('view-library', 'Library', 'Digit2'),
      shell('view-playlists', 'Playlists', 'Digit3'),
      shell('queue', 'Queue', 'KeyQ'),
      shell('library-panel', 'Library beside the video', 'KeyL'),
      shell('device', 'Device', 'KeyD'),
    ],
  },
  {
    title: 'Library',
    rows: [
      shell('next', 'Next video', 'KeyN'),
      shell('prev', 'Previous video', 'KeyP'),
      shell('random', 'Random scripted video', 'KeyR'),
      shell('star', 'Star current video', 'KeyS'),
      shell('bookmark', 'Add bookmark here', 'KeyB'),
      shell('save-clip', 'Save the A–B loop as a clip', 'Shift+KeyA'),
    ],
  },
  {
    title: 'Audio',
    rows: [
      player('volume-up', 'Volume up', 'ArrowUp'),
      player('volume-down', 'Volume down', 'ArrowDown'),
      info('Wheel over the video', 'Volume up / down'),
      player('mute', 'Mute', 'KeyM'),
    ],
  },
  {
    title: 'Speed',
    rows: [
      player('slower', 'Slower by 0.25×', 'BracketLeft'),
      player('faster', 'Faster by 0.25×', 'BracketRight'),
      player('speed-reset', 'Reset to 1×', 'Backslash'),
    ],
  },
  {
    title: 'Session',
    rows: [
      shell('edge', 'Edge — back everything off for a while; again if still close', 'KeyE'),
      shell('edge-release', 'I’m OK — end the hold and start easing back', 'Shift+KeyE'),
      shell('intensity-down', 'Intensity down', 'Minus', 'NumpadSubtract'),
      shell('intensity-up', 'Intensity up', 'Equal', 'NumpadAdd'),
      shell('next-peak', 'Jump to the next peak', 'KeyG'),
      shell('finish', 'Jump to the finish — the most intense part', 'Shift+KeyG'),
      shell('came', 'I came — mark it on this video', 'KeyC'),
      shell('record', 'Record what the device does; again to stop', 'Shift+KeyC'),
      shell('tap-tempo', 'Tap tempo — tap on the beat a few times; once to put the beat back', 'KeyT'),
      shell('tap-clear', 'Forget the tapped tempo', 'Shift+KeyT'),
      shell('ban-clip', 'Never use this clip in programmes — while a highlight reel plays', 'KeyX'),
      shell('ban-video', 'Never use this video in programmes — while a programme plays', 'Shift+KeyX'),
    ],
  },
  {
    title: 'Script editor',
    rows: [
      info('Drag on empty space', 'Select the points in a box', 'editor'),
      info('Shift + click  or  Ctrl + click', 'Add a point to the selection, or take it out', 'editor'),
      info('Ctrl + A', 'Select every point', 'editor'),
      info('Double-click  or  I', 'Add a point — where you click, or at the playhead', 'editor'),
      info('Delete', 'Delete the selected points', 'editor'),
      info('Shift + I', 'Fill between the selected points, or insert a pattern at the playhead', 'editor'),
      info('Alt + drag', 'Mark a stretch of time to fill', 'editor'),
      info('← / →', 'Move the selection in time — 10 ms, or a frame when snapping (Shift: ×10)', 'editor'),
      info('↑ / ↓', 'Move the selection up or down by 1 (Shift: ×10)', 'editor'),
      info(', / .', 'Previous / next point', 'editor'),
      info('Ctrl + Z', 'Undo', 'editor'),
      info('Ctrl + Shift + Z  or  Ctrl + Y', 'Redo', 'editor'),
      info('Ctrl + S', 'Save', 'editor'),
      info('Ctrl + Shift + S', 'Save as…', 'editor'),
      info('Wheel  or  Shift + wheel', 'Zoom  or  scroll', 'editor'),
    ],
  },
  {
    title: 'Safety',
    rows: [
      { id: 'panic', label: 'Panic — stop everything and cover the screen; again to resume', owner: 'shell', keys: ['Backquote'], fixed: ['Esc'], loose: true },
    ],
  },
  {
    title: 'Help',
    rows: [
      { id: 'help', label: 'This list', owner: 'shell', keys: [], fixed: ['?'] },
    ],
  },
]

/** Every action, in the list's order. */
export const HOTKEY_ACTIONS: HotkeyAction[] = HOTKEY_GROUPS.flatMap(g => g.rows.filter(isAction))
const BY_ID = new Map(HOTKEY_ACTIONS.map(a => [a.id, a]))

export const hotkeyAction = (id: HotkeyId): HotkeyAction => BY_ID.get(id)!
export const isHotkeyId = (v: unknown): v is HotkeyId => typeof v === 'string' && BY_ID.has(v as HotkeyId)

/** Every chord id an action's key answers to: with and without Shift, for panic. */
function claimsOf(id: HotkeyId, c: Chord): string[] {
  return BY_ID.get(id)?.loose
    ? [chordId({ ...c, shift: false }), chordId({ ...c, shift: true })]
    : [chordId(c)]
}

/** A key as an action keeps it: panic's without Shift, since it works either way. */
export function forAction(id: HotkeyId, c: Chord): Chord {
  return BY_ID.get(id)?.loose ? { ...c, shift: false } : c
}

/** The action's keys until changed. */
export function defaultKeys(id: HotkeyId): Chord[] {
  return (BY_ID.get(id)?.keys ?? []).map(k => chordFromString(k)!)
}

export const sameKeys = (a: Chord[], b: Chord[]) => a.length === b.length && a.every((c, i) => sameChord(c, b[i]))

// ─── What is kept ────────────────────────────────────────────────────────────

/**
 * The keys you changed (KEYS.hotkeys). Only changes are kept, so a default
 * added in a later version reaches everyone who didn't touch that action.
 */
export interface HotkeyPrefs {
  /** Actions whose keys were changed: their keys now, as kept ("Shift+KeyS"); [] for none. */
  app: Partial<Record<HotkeyId, string[]>>
  /**
   * Plugins' commands given a key here, by `<plugin id>/<command id>`: [] for
   * none, or the one key. These beat what the plugin asks for.
   */
  plugins: Record<string, string[]>
}

export const emptyPrefs = (): HotkeyPrefs => ({ app: {}, plugins: {} })

/** Enough for any setup; a broken copy can't grow without end. */
const MAX_PLUGIN_PICKS = 200
const isPluginKey = (v: string) => v.length <= 200 && /^[^/\s]+\/\S/.test(v)

/** Clean chords for one action: valid, its own form, no repeats, at most MAX_KEYS. */
function cleanKeys(id: HotkeyId, list: unknown): Chord[] | null {
  if (!Array.isArray(list))
    return null
  const out: Chord[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    const parsed = chordFromString(raw)
    if (!parsed || whyNot(parsed))
      continue
    const c = forAction(id, parsed)
    if (seen.has(chordId(c)))
      continue
    seen.add(chordId(c))
    out.push(c)
    if (out.length >= MAX_KEYS)
      break
  }
  return out
}

/**
 * What was kept, made safe to use: unknown actions, keys that can't be
 * shortcuts and anything malformed are dropped, and an action back on its
 * defaults is forgotten. Never throws.
 */
export function normalizePrefs(raw: unknown): HotkeyPrefs {
  const out = emptyPrefs()
  if (!raw || typeof raw !== 'object')
    return out
  const r = raw as { app?: unknown, plugins?: unknown }
  if (r.app && typeof r.app === 'object' && !Array.isArray(r.app)) {
    for (const [id, list] of Object.entries(r.app)) {
      if (!isHotkeyId(id))
        continue
      const keys = cleanKeys(id, list)
      if (keys && !sameKeys(keys, defaultKeys(id)))
        out.app[id] = keys.map(chordToString)
    }
  }
  if (r.plugins && typeof r.plugins === 'object' && !Array.isArray(r.plugins)) {
    for (const [key, list] of Object.entries(r.plugins)) {
      if (Object.keys(out.plugins).length >= MAX_PLUGIN_PICKS)
        break
      if (!isPluginKey(key) || !Array.isArray(list))
        continue
      const c = list.map(chordFromString).find((k): k is Chord => !!k && !whyNot(k))
      out.plugins[key] = c ? [chordToString(c)] : []
    }
  }
  return out
}

// ─── Which key does what ─────────────────────────────────────────────────────

export type Bindings = Record<HotkeyId, Chord[]>

/**
 * Every action's keys now: yours where you changed them, the defaults
 * elsewhere. A key you put on one action is taken off any other action's
 * defaults (a later version may give a new action a key you already use), and
 * if two of your own ever claim one key, the first in the list keeps it.
 */
export function effectiveBindings(prefs: HotkeyPrefs): Bindings {
  const out = {} as Bindings
  const taken = new Set<string>()
  const take = (id: HotkeyId, keys: Chord[]) => keys.filter((c) => {
    const ids = claimsOf(id, c)
    if (ids.some(k => taken.has(k)))
      return false
    ids.forEach(k => taken.add(k))
    return true
  })
  for (const a of HOTKEY_ACTIONS) {
    const mine = prefs.app[a.id]
    if (mine)
      out[a.id] = take(a.id, mine.map(chordFromString).filter((c): c is Chord => !!c).map(c => forAction(a.id, c)))
  }
  for (const a of HOTKEY_ACTIONS) {
    if (!prefs.app[a.id])
      out[a.id] = take(a.id, defaultKeys(a.id))
  }
  return out
}

/** Chord id → the action it runs; panic's keys are there with Shift and without. */
export function bindingIndex(b: Bindings): Map<string, HotkeyId> {
  const out = new Map<string, HotkeyId>()
  for (const a of HOTKEY_ACTIONS) {
    for (const c of b[a.id] ?? []) {
      for (const k of claimsOf(a.id, c))
        out.set(k, a.id)
    }
  }
  return out
}

/** Typing in one of these: no shortcut runs, so typing never sets one off. */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

/**
 * Space on a button reached with Tab presses that button, whatever Space is a
 * shortcut for. One that merely kept focus after a mouse click doesn't
 * swallow it.
 */
export function pressesButton(e: Pick<KeyboardEvent, 'code' | 'target'>): boolean {
  const t = e.target as HTMLElement | null
  return e.code === 'Space' && !!t && (t.tagName === 'BUTTON' || t.getAttribute?.('role') === 'button') && t.matches?.(':focus-visible')
}
