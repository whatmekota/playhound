import type { ClipRunState } from '~/lib/clips'
import { describe, expect, it } from 'vitest'
import { cleanClipData, clipCue, clipMatches, defaultClipLabel, newRun, runClipId, settleRun, stepRun, withShuffle } from '~/lib/clips'

/** A repeatable "random": the same sequence every run. */
function seeded(seed = 7) {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31
    return s / 2 ** 31
  }
}

const IDS = ['a', 'b', 'c', 'd']
const all = () => true
/** Walk a run forward until it ends (or `max` steps), collecting the clips it plays. */
function walk(s: ClipRunState | null, playable: (id: string) => boolean = all, max = 20, dir: 1 | -1 = 1) {
  const out: string[] = []
  while (s && out.length < max) {
    out.push(runClipId(s)!)
    s = stepRun(s, dir, playable, seeded())
  }
  return out
}

describe('a run of clips', () => {
  it('plays the list in order and ends after the last', () => {
    expect(walk(newRun(IDS))).toEqual(['a', 'b', 'c', 'd'])
  })

  it('starts from the clip asked for', () => {
    expect(walk(newRun(IDS, { first: 'c' }))).toEqual(['c', 'd'])
  })

  it('goes back, and stops at the first without repeat', () => {
    const s = newRun(IDS, { first: 'c' })
    expect(walk(s, all, 20, -1)).toEqual(['c', 'b', 'a'])
  })

  it('skips clips whose video is missing, both ways', () => {
    const missing = new Set(['b', 'c'])
    const ok = (id: string) => !missing.has(id)
    expect(walk(newRun(IDS), ok)).toEqual(['a', 'd'])
    expect(walk(newRun(IDS, { first: 'd' }), ok, 20, -1)).toEqual(['d', 'a'])
    // Starting on a missing one moves on to the next that can play.
    expect(runClipId(settleRun(newRun(IDS, { first: 'b' }), ok)!)).toBe('d')
  })

  it('has nothing to play when no video is there', () => {
    expect(settleRun(newRun(IDS), () => false)).toBeNull()
    expect(stepRun(newRun(IDS, { repeat: true }), 1, () => false)).toBeNull()
  })

  it('starts over after the last with repeat on, and wraps back from the first', () => {
    expect(walk(newRun(IDS, { repeat: true }), all, 9)).toEqual(['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd', 'a'])
    expect(walk(newRun(IDS, { repeat: true }), all, 3, -1)).toEqual(['a', 'd', 'c'])
    // A single clip on repeat plays again and again.
    expect(walk(newRun(['a'], { repeat: true }), all, 3)).toEqual(['a', 'a', 'a'])
  })

  it('shuffled, plays every clip once, the first asked for first', () => {
    const s = newRun(IDS, { shuffle: true, first: 'c' }, seeded(3))
    const played = walk(s)
    expect(played[0]).toBe('c')
    expect(played.slice().sort()).toEqual(IDS)
  })

  it('shuffled on repeat, deals a new order each time round, never the same clip twice in a row', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const played = walk(newRun(ids, { shuffle: true, repeat: true }, seeded(11)), all, 18)
    for (let round = 0; round < 3; round++)
      expect(played.slice(round * 6, round * 6 + 6).sort()).toEqual(ids)
    for (let i = 1; i < played.length; i++)
      expect(played[i]).not.toBe(played[i - 1])
  })

  it('switching shuffle mid-run keeps what has played and carries on from the clip playing', () => {
    let s: ClipRunState = newRun(['a', 'b', 'c', 'd', 'e'])
    s = stepRun(s, 1, all)! // on b
    const on = withShuffle(s, true, seeded(5))
    expect(on.order.slice(0, 2)).toEqual(['a', 'b'])
    expect(runClipId(on)).toBe('b')
    expect(on.order.slice(2).sort()).toEqual(['c', 'd', 'e'])
    const off = withShuffle({ ...on, index: 3 }, false)
    expect(runClipId(off)).toBe(on.order[3])
    expect(off.order).toEqual(['a', 'b', 'c', 'd', 'e'])
  })
})

describe('following a clip as it plays', () => {
  const clip = { start: 10, end: 20 }

  it('waits for the switch, then plays to the end and cuts', () => {
    expect(clipCue(clip, 55, 0, true)).toBe('switching')
    expect(clipCue(clip, 0, 10.02, true)).toBe('playing')
    expect(clipCue(clip, 15, 15.25, false)).toBe('playing')
    expect(clipCue(clip, 19.8, 19.97, false)).toBe('end')
    // A late time update past the end still cuts.
    expect(clipCue(clip, 19.8, 20.2, false)).toBe('end')
  })

  it('steps aside when the user seeks well outside the clip, not for a seek inside it', () => {
    expect(clipCue(clip, 15, 42, false)).toBe('away')
    expect(clipCue(clip, 15, 2, false)).toBe('away')
    expect(clipCue(clip, 18, 11, false)).toBe('playing')
    // The A–B loop jumping back to the clip's start is not leaving it.
    expect(clipCue(clip, 19.9, 10, false)).toBe('playing')
  })
})

describe('clip names and storage', () => {
  it('is named for the chapter at A, or its range', () => {
    expect(defaultClipLabel(83, 105, 'Chorus')).toBe('Chorus')
    expect(defaultClipLabel(83, 105)).toBe('1:23–1:45')
    expect(defaultClipLabel(83, 105, '  ')).toBe('1:23–1:45')
    // A second clip in the same chapter says where it starts.
    expect(defaultClipLabel(83, 105, 'Chorus', ['Chorus'])).toBe('Chorus · 1:23')
  })

  it('finds clips by their name or their video', () => {
    const c = { id: '1', videoName: 'Heart Pie Dancehall.mp4', start: 10, end: 20, label: 'Chorus', createdAt: 0 }
    expect(clipMatches(c, 'chorus')).toBe(true)
    expect(clipMatches(c, 'heart pie')).toBe(true)
    expect(clipMatches(c, 'chorus dance')).toBe(true)
    expect(clipMatches(c, 'verse')).toBe(false)
    expect(clipMatches(c, '')).toBe(true)
  })

  it('drops broken clips and list entries that point at nothing', () => {
    const data = cleanClipData({
      clips: [
        { id: 'ok', videoName: 'v.mp4', start: 1, end: 5, label: 'x', createdAt: 1 },
        { id: 'flat', videoName: 'v.mp4', start: 5, end: 5 },
        { id: 'nan', videoName: 'v.mp4', start: 'a', end: 5 },
        { id: 'ok', videoName: 'dupe.mp4', start: 1, end: 5 },
        null,
      ],
      lists: [{ id: 'l', name: 'L', clipIds: ['ok', 'gone', 'ok'] }, { id: 'l', name: 'dupe', clipIds: [] }],
    })
    expect(data.clips.map(c => c.id)).toEqual(['ok'])
    expect(data.lists).toEqual([{ id: 'l', name: 'L', clipIds: ['ok'], createdAt: 0 }])
    expect(cleanClipData('nonsense')).toEqual({ clips: [], lists: [] })
  })
})
