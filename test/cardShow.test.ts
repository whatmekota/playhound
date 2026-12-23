import { describe, expect, it } from 'vitest'
import { CARD_SHOW_DEFAULT, cardInfoHeight, listRowHeight } from '../src/components/library/cardShow'

describe('what a card shows, and the room it takes', () => {
  it('is the height the grid had before the setting, with everything on', () => {
    expect(cardInfoHeight(220, CARD_SHOW_DEFAULT)).toBe(46)
    expect(cardInfoHeight(140, CARD_SHOW_DEFAULT)).toBe(66)
  })

  it('gives back the tag line of a narrow card when tags are off', () => {
    expect(cardInfoHeight(140, { ...CARD_SHOW_DEFAULT, tags: false })).toBe(46)
  })

  it('drops the line of details only when nothing is left on it', () => {
    const bare = { ...CARD_SHOW_DEFAULT, size: false, creator: false, rating: false, intensity: false }
    expect(cardInfoHeight(220, bare)).toBe(46)
    expect(cardInfoHeight(220, { ...bare, tags: false })).toBe(28)
    expect(cardInfoHeight(140, bare)).toBe(48)
    expect(cardInfoHeight(140, { ...bare, tags: false })).toBe(28)
  })

  it('makes a compact list row shorter', () => {
    expect(listRowHeight(CARD_SHOW_DEFAULT)).toBe(48)
    expect(listRowHeight({ ...CARD_SHOW_DEFAULT, compactList: true })).toBe(36)
  })
})
