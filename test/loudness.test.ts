import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BOOST_MAX, boostLabel, clampBoost, LEVELLER, levelStart, levelStep, LIMITER_MAKEUP_DB, rmsDb, soundCopyable } from '~/lib/loudness'
import { KEYS } from '~/lib/persist'

/** `sec` seconds of steady sound at `db`, in 100 ms steps. */
function play(db: number, sec: number, from = levelStart()) {
  let s = from
  for (let t = 0; t < sec; t += 0.1)
    s = levelStep(s, db, 0.1)
  return s
}

describe('boost', () => {
  it('stays between 100% and 300% in steps of 10%', () => {
    expect(clampBoost(1.54)).toBe(1.5)
    expect(clampBoost(0.5)).toBe(1)
    expect(clampBoost(9)).toBe(BOOST_MAX)
    expect(clampBoost('2')).toBe(1)
    expect(clampBoost(Number.NaN)).toBe(1)
    expect(boostLabel(1.5)).toBe('150%')
  })
})

describe('the leveller', () => {
  it('brings a quiet video and a loud one close together', () => {
    const quiet = play(-34, 20)
    const loud = play(-9, 20)
    // 25 dB apart before, within a few dB after.
    expect(Math.abs((-34 + quiet.gainDb) - (-9 + loud.gainDb))).toBeLessThan(4)
    expect(quiet.gainDb).toBeCloseTo(LEVELLER.maxUpDb, 1)
    expect(loud.gainDb).toBeCloseTo(LEVELLER.targetDb + 9, 1)
  })

  it('leaves a video already at the target alone', () => {
    expect(play(LEVELLER.targetDb, 10).gainDb).toBeCloseTo(0, 5)
  })

  it('never turns up or down further than its limits', () => {
    expect(play(-70 + 25, 30).gainDb).toBe(LEVELLER.maxUpDb)
    expect(play(0, 30).gainDb).toBe(-LEVELLER.maxDownDb)
  })

  it('holds its gain through a pause instead of turning the silence up', () => {
    const s = play(-26, 10)
    const after = play(-90, 10, s)
    expect(after).toEqual(s)
    expect(levelStep(s, -Infinity, 0.1)).toBe(s)
  })

  it('settles fast at the start, then moves slowly, and catches a loud part sooner than a quiet one', () => {
    // Settling: most of the way within the first two seconds.
    expect(play(-32, 2).gainDb).toBeGreaterThan(8)
    const settled = play(-20, 10)
    // Settled at 0 dB, one second of something much quieter: at most 3 dB up.
    expect(play(-40, 1, settled).gainDb).toBeLessThanOrEqual(LEVELLER.upDbPerSec + 1e-9)
    // One second of something much louder: down faster than that.
    expect(play(0, 1, settled).gainDb).toBeLessThan(-LEVELLER.upDbPerSec)
  })

  it('shrugs off a long stall without jumping', () => {
    const s = play(-20, 10)
    const next = levelStep(s, -40, 30)
    expect(next.gainDb - s.gainDb).toBeLessThanOrEqual(LEVELLER.upDbPerSec + 1e-9)
  })
})

describe('levels and the limiter', () => {
  it('measures RMS in dBFS', () => {
    const sine = Array.from({ length: 4800 }, (_, i) => Math.sin(2 * Math.PI * 441 * i / 48000))
    expect(rmsDb(sine)).toBeCloseTo(-3.01, 1)
    expect(rmsDb(new Float32Array(64))).toBe(-Infinity)
  })

  it('takes back the compressor\'s own makeup gain (measured in Chromium: 1.71 dB at -3 dB, 20:1)', () => {
    expect(LIMITER_MAKEUP_DB).toBeCloseTo(1.71, 2)
  })
})

describe('whose sound can be copied', () => {
  const here = 'http://localhost:6969'
  it('takes local files, HLS, this page\'s own files and streams that answer CORS', () => {
    expect(soundCopyable('blob:http://localhost:6969/abc', 'file', here, false)).toBe(true)
    expect(soundCopyable('https://cdn.example/x.m3u8', 'hls', here, false)).toBe(true)
    expect(soundCopyable('/media/clip.mp4', 'file', here, false)).toBe(true)
    expect(soundCopyable('http://127.0.0.1:7071/media/abc', 'file', here, true)).toBe(true)
  })

  it('leaves alone other sites, another app\'s video and nothing at all', () => {
    expect(soundCopyable('https://cdn.example/x.mp4', 'file', here, false)).toBe(false)
    expect(soundCopyable('blob:x', 'external', here, true)).toBe(false)
    expect(soundCopyable(null, 'file', here, false)).toBe(false)
  })
})

describe('the boost is remembered per video', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
    setActivePinia(createPinia())
  })

  it('keeps each video\'s boost by name, forgets one set back to 100%, and follows a rename', async () => {
    localStorage.setItem(KEYS.boostByVideo.key, JSON.stringify([['old.mp4', 2], ['bad', 'x'], ['flat.mp4', 1]]))
    const { renameBoost, useVideoSound } = await import('~/composables/useVideoSound')
    const { usePlayerStore } = await import('~/stores/playerStore')
    const player = usePlayerStore()
    const sound = useVideoSound()

    player.setVideo('old.mp4', 'blob:a')
    expect(sound.boost.value).toBe(2)
    expect(sound.boosted.value).toBe(true)

    player.setVideo('quiet.mp4', 'blob:b')
    expect(sound.boost.value).toBe(1)
    sound.setBoost(1.5)
    expect(JSON.parse(localStorage.getItem(KEYS.boostByVideo.key)!)).toEqual([['old.mp4', 2], ['quiet.mp4', 1.5]])
    sound.setBoost(1)
    expect(JSON.parse(localStorage.getItem(KEYS.boostByVideo.key)!)).toEqual([['old.mp4', 2]])

    renameBoost('old.mp4', 'new.mp4')
    player.setVideo('new.mp4', 'blob:c')
    expect(sound.boost.value).toBe(2)
  })

  it('says why nothing changes where the sound can\'t be copied', async () => {
    const { useVideoSound } = await import('~/composables/useVideoSound')
    const sound = useVideoSound()
    // jsdom has no Web Audio: like a browser without captureStream.
    expect(sound.blocked.value).toBe('browser')
    expect(sound.live.value).toBe(false)
  })
})
