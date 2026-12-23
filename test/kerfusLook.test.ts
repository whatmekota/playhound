import { describe, expect, it } from 'vitest'
import { DEFAULT_EXPR_TIMING } from '~/lib/faceState'
import { KERFUS_COLORS } from '~/lib/kerfus'
import {
  ALLOWED_EXPRS,
  DEFAULT_LOOK,
  DEFAULT_MOOD,
  defaultFaceScreen,
  moodSummary,
  moodTiming,
  normaliseFaceScreen,
  remapExpression,
  resolveInk,
  wornExpression,
} from '~/lib/kerfusLook'

describe('normaliseFaceScreen', () => {
  it('keeps an old install\'s colour and dot-matrix choice and fills in the rest', () => {
    const s = normaliseFaceScreen({ color: 'pink', led: false })
    expect(s).toEqual({ ...defaultFaceScreen(), color: 'pink', led: false })
    expect(normaliseFaceScreen(null)).toEqual(defaultFaceScreen())
    expect(normaliseFaceScreen('nonsense')).toEqual(defaultFaceScreen())
  })

  it('puts unknown values back to their defaults', () => {
    const s = normaliseFaceScreen({ color: 'mauve', eyes: 'huge', blink: 3, glow: 'yes', custom: 'red', mood: { lively: 'manic', sleepAfterSec: 7, onEdge: 0 } })
    expect(s).toEqual(defaultFaceScreen())
    expect(normaliseFaceScreen({ color: 'custom', custom: '#A1B2C3' })).toMatchObject({ color: 'custom', custom: '#a1b2c3' })
  })

  it('drops expression names it does not know, and never leaves him without a ladder face', () => {
    expect(normaliseFaceScreen({ mood: { allowed: ['focused', 'smug', 'shocked'] } }).mood.allowed).toEqual(['focused'])
    // Stored out of order: back in ladder order, so the list reads the same everywhere.
    expect(normaliseFaceScreen({ mood: { allowed: ['sleepy', 'excited', 'calm'] } }).mood.allowed).toEqual(['calm', 'excited', 'sleepy'])
    expect(normaliseFaceScreen({ mood: { allowed: ['sleepy'] } }).mood.allowed).toEqual([...ALLOWED_EXPRS])
    expect(normaliseFaceScreen({ mood: { allowed: [] } }).mood.allowed).toEqual([...ALLOWED_EXPRS])
    expect(normaliseFaceScreen({ mood: { allowed: 'focused' } }).mood.allowed).toEqual([...ALLOWED_EXPRS])
  })
})

describe('remapExpression', () => {
  const all = [...ALLOWED_EXPRS]

  it('changes nothing while everything is allowed', () => {
    for (const e of [...all, 'shocked'] as const)
      expect(remapExpression(e, all)).toBe(e)
  })

  it('always lets panic through', () => {
    expect(remapExpression('shocked', ['focused'])).toBe('shocked')
    expect(remapExpression('shocked', [])).toBe('shocked')
  })

  it('makes everything Focused when only Focused is allowed', () => {
    for (const e of ['calm', 'focused', 'excited', 'flustered', 'sleepy'] as const)
      expect(remapExpression(e, ['focused'])).toBe('focused')
  })

  it('picks the nearest allowed face, the calmer of two equally near', () => {
    expect(remapExpression('excited', ['calm', 'focused', 'flustered'])).toBe('focused')
    expect(remapExpression('focused', ['calm', 'excited'])).toBe('calm')
    expect(remapExpression('flustered', ['calm', 'focused'])).toBe('focused')
    expect(remapExpression('calm', ['excited', 'flustered'])).toBe('excited')
  })

  it('keeps him awake on his calmest face when Sleepy is off, and lets him sleep when it is on', () => {
    expect(remapExpression('sleepy', ['focused', 'flustered'])).toBe('focused')
    expect(remapExpression('sleepy', ['calm', 'focused', 'excited', 'flustered'])).toBe('calm')
    expect(remapExpression('sleepy', ['excited', 'sleepy'])).toBe('sleepy')
  })
})

describe('wornExpression', () => {
  const EXPRS = ['calm', 'focused', 'excited', 'flustered', 'sleepy', 'shocked'] as const

  it('tells the board exactly what it was told before, at the defaults', () => {
    for (const expr of EXPRS) {
      for (const pending of [null, ...EXPRS]) {
        for (const finishing of [false, true]) {
          const w = wornExpression({ expr, pending }, DEFAULT_MOOD, finishing)
          expect(w.board).toBe(expr)
          expect(w.shown).toBe(expr)
          expect(w.pending).toBe(pending === expr ? null : pending)
        }
      }
    }
  })

  it('never tells the board an expression that is switched off, panic aside', () => {
    const mood = { ...DEFAULT_MOOD, allowed: ['focused' as const], finishOnBoard: true }
    for (const expr of EXPRS) {
      for (const finishing of [false, true])
        expect(wornExpression({ expr, pending: null }, mood, finishing).board).toBe(expr === 'shocked' ? 'shocked' : 'focused')
    }
    // Nothing is pending when it would look the same.
    expect(wornExpression({ expr: 'calm', pending: 'excited' }, mood, false).pending).toBeNull()
    expect(wornExpression({ expr: 'calm', pending: 'shocked' }, mood, false).pending).toBe('shocked')
  })

  it('celebrates a finish on the screens, and on the board only when asked', () => {
    expect(wornExpression({ expr: 'calm', pending: null }, DEFAULT_MOOD, true)).toMatchObject({ celebrate: true, board: 'calm' })
    expect(wornExpression({ expr: 'calm', pending: null }, DEFAULT_MOOD, false).celebrate).toBe(false)
    expect(wornExpression({ expr: 'calm', pending: null }, { ...DEFAULT_MOOD, finishOnBoard: true }, true)).toMatchObject({ celebrate: true, board: 'flustered', shown: 'calm' })
    expect(wornExpression({ expr: 'calm', pending: null }, { ...DEFAULT_MOOD, onFinish: false, finishOnBoard: true }, true)).toMatchObject({ celebrate: false, board: 'calm' })
    // Flustered switched off: the board gets the nearest face it may show.
    expect(wornExpression({ expr: 'calm', pending: null }, { ...DEFAULT_MOOD, allowed: ['calm', 'focused', 'excited'], finishOnBoard: true }, true).board).toBe('excited')
    // Panic wins.
    expect(wornExpression({ expr: 'shocked', pending: null }, { ...DEFAULT_MOOD, finishOnBoard: true }, true)).toMatchObject({ celebrate: false, board: 'shocked' })
  })
})

describe('moodTiming', () => {
  it('is the built-in timing at the defaults', () => {
    expect(moodTiming(DEFAULT_MOOD)).toEqual(DEFAULT_EXPR_TIMING)
  })

  it('stretches or shortens the dwell and the band, and sets when he nods off', () => {
    expect(moodTiming({ lively: 'steady', sleepAfterSec: 300 })).toEqual({ dwellMs: 3000, band: 0.12, sleepAfterMs: 300_000 })
    expect(moodTiming({ lively: 'lively', sleepAfterSec: 20 })).toEqual({ dwellMs: 500, band: 0.04, sleepAfterMs: 20_000 })
  })
})

describe('resolveInk', () => {
  it('gives a preset\'s hex, leaves the accent to CSS, and refuses a malformed custom colour', () => {
    expect(resolveInk(DEFAULT_LOOK)).toBe(KERFUS_COLORS.blue)
    expect(resolveInk({ color: 'green', custom: '' })).toBe(KERFUS_COLORS.green)
    expect(resolveInk({ color: 'accent', custom: '' })).toBe('var(--accent)')
    expect(resolveInk({ color: 'custom', custom: '#12ab9f' })).toBe('#12ab9f')
    expect(resolveInk({ color: 'custom', custom: 'url(x)' })).toBe(KERFUS_COLORS.blue)
  })
})

describe('moodSummary', () => {
  it('says what a closed section is set to', () => {
    expect(moodSummary(DEFAULT_MOOD)).toBe('all')
    expect(moodSummary({ ...DEFAULT_MOOD, allowed: ['focused'] })).toBe('Focused only')
    expect(moodSummary({ ...DEFAULT_MOOD, allowed: ['calm', 'focused', 'excited', 'sleepy'], lively: 'lively' })).toBe('4 of 5 · lively')
  })
})
