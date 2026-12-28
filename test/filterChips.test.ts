import { describe, expect, it } from 'vitest'
import { durationText, filterChips } from '~/lib/filterChips'
import { noFilters } from '~/lib/topicFilters'

const name = (_: string, v: string) => v.toUpperCase()

describe('filter chips', () => {
  it('has none while nothing is picked', () => {
    expect(filterChips(noFilters(), name)).toEqual([])
  })

  it('makes one chip per picked value, in a fixed order, named by the caller', () => {
    const f = { ...noFilters(), tags: ['pov', 'vr'], status: ['seen' as const, 'unseen' as const], formats: ['2d'], downloaded: ['downloaded'] }
    expect(filterChips(f, name).map(c => c.text)).toEqual(['Status: SEEN', 'Status: UNSEEN', 'Downloaded: DOWNLOADED', 'Format: 2D', 'Tag: POV', 'Tag: VR'])
  })

  it('leaves authors out, they have their own control', () => {
    expect(filterChips({ ...noFilters(), creators: ['ann'] }, name)).toEqual([])
  })

  it('says what removing a chip does', () => {
    const [chip] = filterChips({ ...noFilters(), axes: ['multi'] }, name)
    expect(chip!.action).toEqual({ kind: 'pick', field: 'axes', value: 'multi' })
  })

  it('shows the new-only, streamable-only and length switches too', () => {
    const f = { ...noFilters(), onlyNew: true, streamableOnly: true, minDuration: 300, maxDuration: 1200 }
    const chips = filterChips(f, name)
    expect(chips.map(c => c.text)).toEqual(['New only', 'Streamable only', 'Length 5–20 min'])
    expect(chips.map(c => c.action.kind)).toEqual(['new', 'streamable', 'duration'])
  })

  it('shows script only as its own chip, which takes the Video filter off', () => {
    const chips = filterChips({ ...noFilters(), scriptOnly: true }, name)
    expect(chips.map(c => c.text)).toEqual(['Script only'])
    expect(chips[0]!.action).toEqual({ kind: 'streamable' })
  })

  it('shows several videos as its own chip, which takes the Video filter off', () => {
    const chips = filterChips({ ...noFilters(), multiOnly: true }, name)
    expect(chips.map(c => c.text)).toEqual(['Several videos'])
    expect(chips[0]!.action).toEqual({ kind: 'streamable' })
  })

  it('writes a length with one open end', () => {
    expect(durationText(300, null)).toBe('5+ min')
    expect(durationText(null, 90)).toBe('up to 1.5 min')
  })
})
