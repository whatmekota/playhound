import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ACCENT_PRESETS,
  accentContrast,
  APPEARANCE_EVENT,
  CONTRAST_DARK,
  CONTRAST_LIGHT,
  DEFAULT_APPEARANCE,
  normaliseAppearance,
  normaliseHex,
  normaliseTheme,
  ROOT_ATTR_NAMES,
  rootAttrs,
} from '../src/lib/appearance'

describe('normaliseAppearance', () => {
  it('gives the defaults for anything that is not an object', () => {
    for (const raw of [null, undefined, '', 'nonsense', '{"accent":', 12, [], true])
      expect(normaliseAppearance(raw)).toEqual(DEFAULT_APPEARANCE)
  })

  it('keeps valid fields and drops the rest', () => {
    expect(normaliseAppearance({ accent: '#3B82F6', radius: 'round', motion: 'subtle', glass: false, extra: 1 }))
      .toEqual({ accent: '#3b82f6', radius: 'round', motion: 'subtle', glass: false })
    expect(normaliseAppearance({ accent: 'red', radius: 'huge', motion: 'fast', glass: 'no' }))
      .toEqual(DEFAULT_APPEARANCE)
  })

  it('reads the stored JSON string', () => {
    expect(normaliseAppearance('{"motion":"off","accent":"#fa0"}'))
      .toEqual({ ...DEFAULT_APPEARANCE, motion: 'off', accent: '#ffaa00' })
  })

  it('never hands back the shared default object', () => {
    const a = normaliseAppearance(null)
    a.motion = 'off'
    expect(normaliseAppearance(null).motion).toBe('system')
  })
})

describe('normaliseHex', () => {
  it('accepts #rgb and #rrggbb only', () => {
    expect(normaliseHex('#ABC')).toBe('#aabbcc')
    expect(normaliseHex(' #A21CAF ')).toBe('#a21caf')
    for (const bad of ['a21caf', '#a21ca', '#a21cafff', 'rgb(1,2,3)', 'var(--accent)', '#ggg', null, 5])
      expect(normaliseHex(bad)).toBeNull()
  })
})

describe('accentContrast', () => {
  it('puts dark text on light colours and light text on dark ones', () => {
    expect(accentContrast('#ffffff')).toBe(CONTRAST_DARK)
    expect(accentContrast('#f59e0b')).toBe(CONTRAST_DARK)
    expect(accentContrast('#cba6f7')).toBe(CONTRAST_DARK)
    expect(accentContrast('#000000')).toBe(CONTRAST_LIGHT)
    expect(accentContrast('#a21caf')).toBe(CONTRAST_LIGHT)
    expect(accentContrast('#3b3bd0')).toBe(CONTRAST_LIGHT)
  })

  it('falls back to light text for something that is not a colour', () => {
    expect(accentContrast('nope')).toBe(CONTRAST_LIGHT)
  })
})

describe('accent presets', () => {
  it('are eight distinct lower-case colours', () => {
    expect(ACCENT_PRESETS).toHaveLength(8)
    expect(new Set(ACCENT_PRESETS.map(p => p.value)).size).toBe(8)
    expect(new Set(ACCENT_PRESETS.map(p => p.id)).size).toBe(8)
    for (const p of ACCENT_PRESETS)
      expect(normaliseHex(p.value)).toBe(p.value)
  })
})

describe('rootAttrs', () => {
  it('leaves only the animation level on <html> by default', () => {
    expect(rootAttrs({ ...DEFAULT_APPEARANCE })).toEqual({
      attrs: { 'data-accent': null, 'data-radius': null, 'data-motion': 'system', 'data-glass': null },
      vars: { '--accent-user': null, '--accent-user-contrast': null },
    })
  })

  it('maps every setting to its attribute or property', () => {
    expect(rootAttrs({ accent: '#22c55e', radius: 'sharp', motion: 'off', glass: false })).toEqual({
      attrs: { 'data-accent': 'user', 'data-radius': 'sharp', 'data-motion': 'off', 'data-glass': 'off' },
      vars: { '--accent-user': '#22c55e', '--accent-user-contrast': CONTRAST_DARK },
    })
  })

  it('names every attribute it sets, for the pop-out to copy', () => {
    expect(Object.keys(rootAttrs({ ...DEFAULT_APPEARANCE }).attrs).sort()).toEqual([...ROOT_ATTR_NAMES].sort())
  })
})

describe('the change event', () => {
  it('is called ph:appearance', () => {
    expect(APPEARANCE_EVENT).toBe('ph:' + 'appearance')
  })
})

describe('normaliseTheme', () => {
  it('keeps a known theme and turns anything else into dark', () => {
    expect(normaliseTheme('dracula')).toBe('dracula')
    expect(normaliseTheme('light')).toBe('light')
    for (const raw of ['solarized', 'auto', '', null, undefined, 3, '"dark"'])
      expect(normaliseTheme(raw)).toBe('dark')
  })
})

describe('the pre-paint script in index.html', () => {
  const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8')

  it('sets the same attributes and properties as rootAttrs', () => {
    for (const name of [...ROOT_ATTR_NAMES, '--accent-user', '--accent-user-contrast'])
      expect(html).toContain(`'${name}'`)
    expect(html).toContain(`'${CONTRAST_LIGHT}' : '${CONTRAST_DARK}'`)
  })

  it('reads the registered key', async () => {
    const { KEYS } = await import('../src/lib/persist')
    expect(html).toContain(`localStorage.getItem('${KEYS.appearance.key}')`)
  })
})

describe('the plugin kit', () => {
  const css = readFileSync(join(__dirname, '..', 'src', 'styles', 'plugin-kit.css'), 'utf8')

  it('announces itself on a line of its own, so a plugin\'s copy can drop it', () => {
    expect(css.split(/\r?\n/).filter(l => l.includes('--ph-kit'))).toEqual([':root { --ph-kit: 1 }'])
  })

  it('can be pasted into a template string as it is', () => {
    expect(css).not.toMatch(/[`\\]|\$\{/)
  })

  it('uses no token without a fallback', () => {
    const body = css.replace(/\/\*[\s\S]*?\*\//g, '')
    // --ph-tone is the kit's own, always set on the elements that read it.
    const bare = [...body.matchAll(/var\((--[\w-]+)\)/g)].map(m => m[1]).filter(n => n !== '--ph-tone')
    expect(bare).toEqual([])
  })
})
