import { describe, expect, it } from 'vitest'
import { arrangeGrid, GAP } from '../src/composables/wallGeometry'

// Wide enough that two 16:9 tiles go side by side, each filling its cell.
const WALL = { w: 1600, h: 564 }

describe('arrangeGrid spacing', () => {
  it('keeps the old look by default: 16 px between tiles and round the edge', () => {
    const rects = arrangeGrid([16 / 9, 16 / 9], WALL)
    expect(GAP.default).toBe(16)
    expect(rects).toEqual(arrangeGrid([16 / 9, 16 / 9], WALL, 16))
    // Side by side, the first 16 px in, the second 16 px after it.
    expect(rects[0].x).toBe(16)
    expect(rects[1].x - (rects[0].x + rects[0].w)).toBe(16)
    expect(rects[1].x + rects[1].w).toBe(WALL.w - 16)
  })

  it('puts tiles edge to edge at 0', () => {
    const [a, b] = arrangeGrid([16 / 9, 16 / 9], WALL, 0)
    expect(a.x).toBe(0)
    expect(b.x).toBe(a.x + a.w)
    expect(b.x + b.w).toBe(WALL.w)
  })

  it('overlaps tiles by the gap below 0, still inside the wall', () => {
    const [a, b] = arrangeGrid([16 / 9, 16 / 9], WALL, -20)
    expect(a.x + a.w - b.x).toBe(20)
    expect(a.x).toBe(0)
    expect(b.x + b.w).toBe(WALL.w)
  })

  it('keeps clear of the toolbar whatever the gap', () => {
    for (const gap of [GAP.min, 0, GAP.default, GAP.max])
      expect(Math.min(...arrangeGrid([1, 1, 1, 1], WALL, gap).map(r => r.y))).toBeGreaterThanOrEqual(64)
  })
})
