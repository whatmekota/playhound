import { useLocalStorage } from '@vueuse/core'
import { KEYS } from '~/lib/persist'

/** What a library card (and a list row) shows beyond the picture and the name. */
export interface CardShow {
  tags: boolean
  creator: boolean
  size: boolean
  rating: boolean
  intensity: boolean
  /** Played and finished marks. */
  played: boolean
  /** Moving across a card looks through the video. */
  scrub: boolean
  /** The list's rows as one short line each. */
  compactList: boolean
}

export const CARD_SHOW_DEFAULT: CardShow = { tags: true, creator: true, size: true, rating: true, intensity: true, played: true, scrub: true, compactList: false }

/** The switches of the "What a card shows" menu, in its order. */
export const CARD_SHOW_ROWS: { key: keyof CardShow, label: string }[] = [
  { key: 'tags', label: 'Tags' },
  { key: 'creator', label: 'Creator' },
  { key: 'size', label: 'File size' },
  { key: 'rating', label: 'Rating' },
  { key: 'intensity', label: 'Intensity' },
  { key: 'played', label: 'Played and finished marks' },
  { key: 'scrub', label: 'Look through on hover' },
]

export function useCardShow() {
  return useLocalStorage<CardShow>(KEYS.libraryCardShow.key, { ...CARD_SHOW_DEFAULT }, { mergeDefaults: true })
}

/**
 * A card narrower than this (a phone's two a row, the smallest desktop size)
 * gives its tags a line of their own, under the size and creator, instead of
 * squeezing all three into one.
 */
export const NARROW_CARD = 200

/**
 * The height of a card's text block under its picture. The grid is windowed
 * and places its rows by this number, so it has to be what the card really
 * draws: the name (8 px above, 18 px line, 2 px under), the line of details
 * if any of them is on (18), and a narrow card's own line of tags (20).
 */
export function cardInfoHeight(cardW: number, show: CardShow): number {
  return 28 + (cardHasDetails(cardW, show) ? 18 : 0) + (cardW < NARROW_CARD && show.tags ? 20 : 0)
}

/** Whether a card has its line of details: size, creator, rating, intensity, and on a wide card its tags. */
export function cardHasDetails(cardW: number, show: CardShow): boolean {
  return show.size || show.creator || show.rating || show.intensity || (show.tags && cardW >= NARROW_CARD)
}

/** A list row: two lines, or one when compact. */
export const listRowHeight = (show: CardShow) => show.compactList ? 36 : 48
