import type { Chord, HotkeyPrefs } from '~/lib/hotkeys'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import {
  bindingIndex,
  chordFromString,
  chordId,
  chordToString,
  defaultKeys,
  effectiveBindings,
  emptyPrefs,
  HOTKEY_ACTIONS,
  keyName,
  MAX_KEYS,
  normalizePrefs,
  whyNot,
} from '~/lib/hotkeys'
import { KEYS } from '~/lib/persist'
import { useHotkeyStore } from '~/stores/hotkeyStore'

const k = (s: string) => chordFromString(s)!
function press(code: string, mods: { shift?: boolean, ctrl?: boolean, alt?: boolean } = {}) {
  return { code, shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, metaKey: false }
}
const ids = (list: Chord[]) => list.map(chordToString)

describe('the list of shortcuts', () => {
  it('gives every action keys that can be shortcuts, and no key to two actions', () => {
    const seen = new Map<string, string>()
    for (const a of HOTKEY_ACTIONS) {
      expect(a.keys.length, a.id).toBeLessThanOrEqual(MAX_KEYS)
      for (const raw of a.keys) {
        const c = chordFromString(raw)
        expect(c, `${a.id}: ${raw}`).not.toBeNull()
        expect(whyNot(c!), `${a.id}: ${raw}`).toBeNull()
        expect(seen.get(chordId(c!)), `${raw} is on ${seen.get(chordId(c!))} and ${a.id}`).toBeUndefined()
        seen.set(chordId(c!), a.id)
      }
    }
  })

  it('has X and Shift X for "never use" in programmes, on nothing else', () => {
    const index = bindingIndex(effectiveBindings(emptyPrefs()))
    expect(index.get(chordId(k('KeyX')))).toBe('ban-clip')
    expect(index.get(chordId(k('Shift+KeyX')))).toBe('ban-video')
    expect(HOTKEY_ACTIONS.filter(a => a.keys.some(key => key.endsWith('KeyX'))).map(a => a.id)).toEqual(['ban-clip', 'ban-video'])
    expect(HOTKEY_ACTIONS.find(a => a.id === 'ban-clip')!.owner).toBe('shell')
  })

  it('keeps Esc on panic, Ctrl K on the palette and ? on the list, as fixed keys', () => {
    const byId = new Map(HOTKEY_ACTIONS.map(a => [a.id, a]))
    expect(byId.get('panic')!.fixed).toEqual(['Esc'])
    expect(byId.get('panic')!.keys).toEqual(['Backquote'])
    expect(byId.get('palette')!.fixed).toEqual(['Ctrl + K'])
    expect(byId.get('help')!.fixed).toEqual(['?'])
  })
})

describe('chords', () => {
  it('are kept as text and read back', () => {
    for (const s of ['KeyS', 'Shift+KeyS', 'Ctrl+Shift+KeyY', 'Alt+Digit2', 'Shift+ArrowLeft', 'PageDown', 'Numpad5', 'Backquote'])
      expect(chordToString(k(s))).toBe(s)
  })

  it('refuse what isn\'t one', () => {
    for (const s of ['', 'Shift+', 'Hyper+KeyS', 'Shift+Shift+KeyS', 'KeyS+Shift', 'CapsLock', 'MediaPlayPause', 'Escape', 'Tab', 'Enter', 42, null, 'x'.repeat(80)])
      expect(chordFromString(s), String(s)).toBeNull()
  })

  it('name keys as the keyboard has them, where the browser says', () => {
    expect(keyName('KeyZ')).toBe('Z')
    expect(keyName('ArrowLeft')).toBe('←')
    expect(keyName('NumpadAdd')).toBe('Num +')
    expect(keyName('Numpad7')).toBe('Num 7')
    const german = new Map([['KeyZ', 'y'], ['Minus', 'ß'], ['Digit1', '1'], ['Backquote', 'Dead']])
    expect(keyName('KeyZ', german)).toBe('Y')
    expect(keyName('Minus', german)).toBe('ß') // not SS, as 'ß'.toUpperCase() has it
    expect(keyName('Digit1', german)).toBe('1')
    expect(keyName('Backquote', german)).toBe('`')
  })
})

describe('keys a shortcut can\'t have', () => {
  it('keeps typing, moving around and the browser\'s own keys working', () => {
    expect(whyNot(k('Ctrl+KeyC'))).toContain('browser')
    expect(whyNot(k('Ctrl+KeyK'))).toContain('palette')
    expect(whyNot(k('Ctrl+Alt+KeyQ'))).toContain('browser') // AltGr types with this
    expect(whyNot(k('Ctrl+Shift+KeyI'))).toContain('browser')
    expect(whyNot(k('F5'))).toContain('browser')
    expect(whyNot(k('F11'))).toContain('browser')
    expect(whyNot(k('Alt+ArrowLeft'))).toContain('browser') // back
    expect(whyNot(k('Alt+F4'))).toContain('window')
    expect(whyNot({ code: 'Escape', ctrl: false, alt: false, shift: false })).toContain('panic')
    expect(whyNot({ code: 'Tab', ctrl: false, alt: false, shift: false })).toContain('Tab')
    expect(whyNot({ code: 'Enter', ctrl: false, alt: false, shift: false })).toContain('Enter')
    expect(whyNot({ code: 'CapsLock', ctrl: false, alt: false, shift: false })).not.toBeNull()
    // ? is the list's, on whichever key the layout has it
    expect(whyNot(k('Shift+Slash'), '?')).toContain('?')
    expect(whyNot(k('Shift+Slash'), '_')).toBeNull()
  })

  it('takes plain keys, Shift, Alt and Ctrl+Shift where nothing else needs them', () => {
    for (const s of ['KeyK', 'Shift+KeyK', 'Alt+Digit2', 'Ctrl+Shift+KeyY', 'PageDown', 'Numpad5', 'Shift+ArrowUp', 'F8', 'Backspace'])
      expect(whyNot(k(s)), s).toBeNull()
  })
})

describe('what is kept', () => {
  it('drops what it can\'t use, and forgets an action back on its defaults', () => {
    const raw = {
      app: {
        'next': ['KeyK', 'KeyK', 'Escape', 'Ctrl+KeyC', 'nonsense', 'KeyJ', 'KeyU', 'KeyI'],
        'prev': ['KeyP'], // its default
        'no-such-action': ['KeyZ'],
        'panic': ['Shift+F9'],
        'star': [],
        'random': 'KeyR',
      },
      plugins: { 'demo/go': ['Shift+KeyY', 'Shift+KeyU'], 'demo/off': [], 'bad key': ['KeyQ'], 'demo/bad': ['Ctrl+KeyC'] },
    }
    expect(normalizePrefs(raw)).toEqual({
      app: { next: ['KeyK', 'KeyJ', 'KeyU'], panic: ['F9'], star: [] },
      plugins: { 'demo/go': ['Shift+KeyY'], 'demo/off': [], 'demo/bad': [] },
    } satisfies HotkeyPrefs)
  })

  it('never throws on a broken copy', () => {
    for (const raw of [null, 42, 'x', [], { app: [] }, { app: { next: [1, {}, null] } }, { plugins: 'x' }])
      expect(() => normalizePrefs(raw)).not.toThrow()
    expect(normalizePrefs({ app: [] })).toEqual(emptyPrefs())
  })
})

describe('which key does what', () => {
  it('lays your keys over the defaults, taking a key you moved off its old action', () => {
    const b = effectiveBindings({ app: { next: ['KeyP'] }, plugins: {} })
    expect(ids(b.next)).toEqual(['KeyP'])
    expect(b.prev).toEqual([]) // its default went to next
    expect(ids(b.random)).toEqual(['KeyR'])
  })

  it('gives a key two of your own claim to the first in the list', () => {
    const b = effectiveBindings({ app: { next: ['KeyK'], came: ['KeyK', 'KeyJ'] }, plugins: {} })
    expect(ids(b.next)).toEqual(['KeyK'])
    expect(ids(b.came)).toEqual(['KeyJ'])
  })

  it('runs panic\'s keys with Shift held or not', () => {
    const index = bindingIndex(effectiveBindings(emptyPrefs()))
    expect(index.get(chordId(k('Backquote')))).toBe('panic')
    expect(index.get(chordId(k('Shift+Backquote')))).toBe('panic')
    expect(index.get(chordId(k('KeyS')))).toBe('star')
    expect(index.get(chordId(k('Shift+KeyS')))).toBe('shuffle')
  })
})

describe('the hotkey store', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('matches a key press to the shell\'s or the player\'s action', () => {
    const h = useHotkeyStore()
    expect(h.match(press('KeyN'), 'shell')).toBe('next')
    expect(h.match(press('KeyN'), 'player')).toBeNull()
    expect(h.match(press('Space'), 'player')).toBe('play-pause')
    expect(h.match(press('ArrowLeft', { shift: true }), 'player')).toBe('seek-back-far')
    expect(h.match(press('KeyN', { ctrl: true }), 'shell')).toBeNull()
  })

  it('keeps a change, and reads it back checked', async () => {
    const h = useHotkeyStore()
    h.setKeys('next', [k('KeyK'), k('PageDown')])
    expect(h.match(press('PageDown'), 'shell')).toBe('next')
    expect(h.match(press('KeyN'), 'shell')).toBeNull()
    await nextTick()
    expect(JSON.parse(localStorage.getItem(KEYS.hotkeys.key)!).app.next).toEqual(['KeyK', 'PageDown'])

    localStorage.setItem(KEYS.hotkeys.key, JSON.stringify({ app: { next: ['Escape', 'KeyJ'], help: ['F1'] }, plugins: 7 }))
    setActivePinia(createPinia())
    const again = useHotkeyStore()
    expect(again.prefs).toEqual({ app: { next: ['KeyJ'], help: ['F1'] }, plugins: {} })
    expect(again.match(press('F1'), 'shell')).toBe('help')
  })

  it('forgets an action put back on its own keys', () => {
    const h = useHotkeyStore()
    h.setKeys('next', [k('KeyK')])
    h.setKeys('next', defaultKeys('next'))
    expect(h.prefs.app).toEqual({})
    expect(h.changed('next')).toBe(false)
  })

  it('moves a key that something else has, or swaps it', () => {
    const h = useHotkeyStore()
    // N onto random, in place of R: next loses N
    h.assign({ kind: 'app', id: 'random' }, k('KeyN'), k('KeyR'), { kind: 'app', id: 'next' })
    expect(ids(h.keysOf('random'))).toEqual(['KeyN'])
    expect(h.keysOf('next')).toEqual([])
    // swapping: star takes P from prev, and prev gets S
    h.assign({ kind: 'app', id: 'star' }, k('KeyP'), k('KeyS'), { kind: 'app', id: 'prev' }, true)
    expect(ids(h.keysOf('star'))).toEqual(['KeyP'])
    expect(ids(h.keysOf('prev'))).toEqual(['KeyS'])
  })

  it('adds a key, and takes one off', () => {
    const h = useHotkeyStore()
    h.assign({ kind: 'app', id: 'next' }, k('PageDown'), null, null)
    expect(ids(h.keysOf('next'))).toEqual(['KeyN', 'PageDown'])
    h.remove({ kind: 'app', id: 'next' }, k('KeyN'))
    expect(ids(h.keysOf('next'))).toEqual(['PageDown'])
    h.remove({ kind: 'app', id: 'panic' }, k('Backquote'))
    expect(h.keysOf('panic')).toEqual([])
    // Esc stays panic's whatever happens to its other keys
    expect(h.shown('panic')).toEqual([['Esc']])
  })

  it('puts an action back on its keys, taking them back from where they went', () => {
    const h = useHotkeyStore()
    h.assign({ kind: 'app', id: 'came' }, k('KeyN'), null, { kind: 'app', id: 'next' })
    expect(h.keysOf('next')).toEqual([])
    const taken = h.resetKeys('next')
    expect(ids(h.keysOf('next'))).toEqual(['KeyN'])
    expect(ids(h.keysOf('came'))).toEqual(['KeyC'])
    expect(taken).toEqual([{ chord: k('KeyN'), from: { kind: 'app', id: 'came' } }])
  })

  it('puts everything back', () => {
    const h = useHotkeyStore()
    h.setKeys('next', [k('KeyK')])
    h.setPluginPick('demo/go', k('KeyJ'))
    h.resetAll()
    expect(h.prefs).toEqual(emptyPrefs())
    expect(h.match(press('KeyN'), 'shell')).toBe('next')
  })

  it('says the keys in use for tooltips, the palette and sentences', () => {
    const h = useHotkeyStore()
    expect(h.tip('shuffle')).toBe('Shift S')
    expect(h.tip('intensity-down', 'intensity-up')).toBe('- / =')
    expect(h.capsOf('record')).toEqual(['Shift', 'C'])
    expect(h.say('record')).toBe('Shift + C')
    expect(h.capsOf('palette')).toEqual(['Ctrl', 'K'])
    expect(h.capsOf('panic')).toEqual(['Esc'])
    h.setKeys('record', [])
    expect(h.tip('record')).toBeUndefined()
    expect(h.say('record')).toBeNull()
    h.setKeys('shuffle', [k('Alt+KeyS')])
    expect(h.tip('shuffle')).toBe('Alt S')
  })

  it('keeps panic\'s keys without Shift, since they work either way', () => {
    const h = useHotkeyStore()
    h.setKeys('panic', [k('Shift+F9')])
    expect(ids(h.keysOf('panic'))).toEqual(['F9'])
    expect(h.match(press('F9', { shift: true }), 'shell')).toBe('panic')
    expect(h.ownerOf(k('Shift+F9'))).toBe('panic')
  })
})
