import type { ScaleAction } from '../src/lib/scriptScale'
import type { ScriptTweaks } from '../src/lib/scriptTweaks'
import { describe, expect, it } from 'vitest'
import { applyTweaks, DEFAULT_TWEAKS, normaliseTweaks } from '../src/lib/scriptTweaks'

/**
 * Filler and Rebound are off unless someone switches them on, and with both
 * off a script must play exactly as it did before they existed. The numbers
 * below were recorded from the code as it was in 2.4.9, before either was
 * written: every fixture through every older tweak, hashed. A change here
 * means a device is told something different with the new modifiers off.
 */

/** FNV-1a over the exact output, positions at full precision. */
function hash(actions: readonly ScaleAction[]): string {
  const s = JSON.stringify(actions.map(a => [a.at, a.pos]))
  let h = 0x811C9DC5
  for (let i = 0; i < s.length; i++)
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return `${actions.length}:${(h >>> 0).toString(16)}`
}

const strokes = (n: number, ms: number): ScaleAction[] => Array.from({ length: n }, (_, i) => ({ at: i * ms, pos: i % 2 ? 1 : 0 }))

const FIXTURES: Record<string, ScaleAction[]> = {
  strokes: strokes(40, 400),
  fast: strokes(20, 100),
  two: [{ at: 0, pos: 0.1 }, { at: 500, pos: 0.9 }, { at: 1000, pos: 0.2 }, { at: 1500, pos: 0.8 }, { at: 2000, pos: 0.1 }],
  held: [{ at: 0, pos: 0 }, { at: 500, pos: 1 }, { at: 1500, pos: 1 }, { at: 2000, pos: 0 }, { at: 9000, pos: 0 }, { at: 9400, pos: 1 }, { at: 9800, pos: 0 }],
  early: [...strokes(9, 500), { at: 6000, pos: 1 }],
  jitter: [
    { at: 0, pos: 0 },
    { at: 1000, pos: 1 },
    { at: 2000, pos: 0.5 },
    ...Array.from({ length: 30 }, (_, i) => ({ at: 2033 + i * 33, pos: 0.5 + (i % 2 ? 0.05 : -0.05) })),
    { at: 4000, pos: 0.5 },
    { at: 5000, pos: 0 },
  ],
  tight: [{ at: 0, pos: 0 }, { at: 20, pos: 1 }, { at: 40, pos: 1 }, { at: 60, pos: 0 }, { at: 400, pos: 1 }, { at: 405, pos: 0 }, { at: 800, pos: 1 }],
  ramp: [{ at: 0, pos: 0 }, { at: 100, pos: 0.25 }, { at: 200, pos: 0.5 }, { at: 400, pos: 1 }, { at: 800, pos: 0 }, { at: 1200, pos: 1 }],
  // Long downstrokes with pauses under them: what the new modifiers would act on.
  pauses: [{ at: 0, pos: 1 }, { at: 300, pos: 0.1 }, { at: 4300, pos: 0.1 }, { at: 4600, pos: 0.9 }, { at: 5000, pos: 0 }, { at: 6000, pos: 1 }, { at: 6400, pos: 0.2 }, { at: 12000, pos: 0.25 }, { at: 12400, pos: 1 }],
  one: [{ at: 0, pos: 0.4 }],
  none: [],
}

/** The tweaks there were before, one at a time and together. */
const OLDER: Record<string, Partial<ScriptTweaks>> = {
  nothing: {},
  offset: { offsetMs: 120 },
  range: { min: 20, max: 80 },
  invert: { invert: true },
  cap: { speedCap: 300 },
  light: { smooth: 'light' },
  mediumAbove: { smooth: 'medium', smoothAbove: 200 },
  double: { strokes: 'double' },
  half: { strokes: 'half' },
  humanise: { humanise: 'medium' },
  repeat: { repeatFromMs: 1000, repeatToMs: 2000 },
  all: { min: 10, max: 90, invert: true, speedCap: 400, smooth: 'light', strokes: 'double', humanise: 'light', repeatFromMs: 500, repeatToMs: 1500, offsetMs: -40 },
}

const CTX = { videoMs: 15000, seed: 'clip.mp4\u0000L0' }

function table(make: (p: Partial<ScriptTweaks>) => ScriptTweaks, ctx: Parameters<typeof applyTweaks>[2]) {
  const out: Record<string, string> = {}
  for (const [f, actions] of Object.entries(FIXTURES)) {
    for (const [name, p] of Object.entries(OLDER))
      out[`${f} / ${name}`] = hash(applyTweaks(actions, make(p), ctx))
  }
  return out
}

describe('with Filler and Rebound off, a script plays exactly as before', () => {
  const recorded = table(p => ({ ...DEFAULT_TWEAKS, ...p }), CTX)

  it('every fixture through every older tweak', () => {
    expect(recorded).toMatchInlineSnapshot(`
      {
        "early / all": "61:a1b20fec",
        "early / cap": "10:da24a2dc",
        "early / double": "19:fb36a51f",
        "early / half": "6:a02b99d2",
        "early / humanise": "10:3cd22ad6",
        "early / invert": "10:a01ecfcc",
        "early / light": "10:667b0ac2",
        "early / mediumAbove": "10:da24a2dc",
        "early / nothing": "10:da24a2dc",
        "early / offset": "10:da24a2dc",
        "early / range": "10:bbebec99",
        "early / repeat": "31:9847caab",
        "fast / all": "301:4b9791c2",
        "fast / cap": "20:a5baf1a0",
        "fast / double": "39:87d931ad",
        "fast / half": "12:625eb4da",
        "fast / humanise": "20:4c72c5ce",
        "fast / invert": "20:a30c002d",
        "fast / light": "20:c4a0c6fd",
        "fast / mediumAbove": "20:20837296",
        "fast / nothing": "20:4d8f643",
        "fast / offset": "20:4d8f643",
        "fast / range": "20:d9ba8983",
        "fast / repeat": "151:cbfa2247",
        "held / all": "61:7d4e8a5",
        "held / cap": "7:e4551528",
        "held / double": "11:8b167905",
        "held / half": "5:48f3b8a2",
        "held / humanise": "7:e55d4453",
        "held / invert": "7:1e2835e7",
        "held / light": "7:ccc41a95",
        "held / mediumAbove": "7:6f35b6cc",
        "held / nothing": "7:e4551528",
        "held / offset": "7:e4551528",
        "held / range": "7:dcf7cd0d",
        "held / repeat": "30:e9c313b8",
        "jitter / all": "59:6079b866",
        "jitter / cap": "35:314c5a86",
        "jitter / double": "65:1cd91fe7",
        "jitter / half": "17:4db284a3",
        "jitter / humanise": "35:788d4c75",
        "jitter / invert": "35:38063de8",
        "jitter / light": "35:7ef8193f",
        "jitter / mediumAbove": "35:87694f23",
        "jitter / nothing": "35:5e82214",
        "jitter / offset": "35:5e82214",
        "jitter / range": "35:55716cec",
        "jitter / repeat": "42:be284f96",
        "none / all": "0:741638a5",
        "none / cap": "0:741638a5",
        "none / double": "0:741638a5",
        "none / half": "0:741638a5",
        "none / humanise": "0:741638a5",
        "none / invert": "0:741638a5",
        "none / light": "0:741638a5",
        "none / mediumAbove": "0:741638a5",
        "none / nothing": "0:741638a5",
        "none / offset": "0:741638a5",
        "none / range": "0:741638a5",
        "none / repeat": "0:741638a5",
        "one / all": "1:c966bac2",
        "one / cap": "1:a3430079",
        "one / double": "1:a3430079",
        "one / half": "1:a3430079",
        "one / humanise": "1:a3430079",
        "one / invert": "1:7a2583a7",
        "one / light": "1:a3430079",
        "one / mediumAbove": "1:a3430079",
        "one / nothing": "1:a3430079",
        "one / offset": "1:a3430079",
        "one / range": "1:c7d35763",
        "one / repeat": "1:a3430079",
        "pauses / all": "14:448ae140",
        "pauses / cap": "9:dccd4875",
        "pauses / double": "14:fca71053",
        "pauses / half": "6:7bcc4b1c",
        "pauses / humanise": "9:3d0923fb",
        "pauses / invert": "9:870a02c0",
        "pauses / light": "9:948d7165",
        "pauses / mediumAbove": "9:5da8a319",
        "pauses / nothing": "9:6888e035",
        "pauses / offset": "9:6888e035",
        "pauses / range": "9:6a934714",
        "pauses / repeat": "9:6888e035",
        "ramp / all": "63:4a915bff",
        "ramp / cap": "6:1a0f8fef",
        "ramp / double": "7:971d0bc6",
        "ramp / half": "4:586da03a",
        "ramp / humanise": "6:a4b396e7",
        "ramp / invert": "6:2317f548",
        "ramp / light": "6:20261af",
        "ramp / mediumAbove": "6:997e6c30",
        "ramp / nothing": "6:1a0f8fef",
        "ramp / offset": "6:1a0f8fef",
        "ramp / range": "6:bd26f8a",
        "ramp / repeat": "33:9c2d300e",
        "strokes / all": "63:4a915bff",
        "strokes / cap": "40:47a8a5e8",
        "strokes / double": "79:752dd420",
        "strokes / half": "22:ced7272",
        "strokes / humanise": "40:64d2e741",
        "strokes / invert": "40:1df73a2a",
        "strokes / light": "40:67f9a06c",
        "strokes / mediumAbove": "40:8b0bab27",
        "strokes / nothing": "40:47a8a5e8",
        "strokes / offset": "40:47a8a5e8",
        "strokes / range": "40:830d9bf2",
        "strokes / repeat": "45:545ea665",
        "tight / all": "70:8459c9e7",
        "tight / cap": "7:4ff218f5",
        "tight / double": "12:8287c1a6",
        "tight / half": "5:639e0231",
        "tight / humanise": "7:bbf6f0c8",
        "tight / invert": "7:f43f7ce3",
        "tight / light": "7:450a25ac",
        "tight / mediumAbove": "7:3e273406",
        "tight / nothing": "7:7f092448",
        "tight / offset": "7:7f092448",
        "tight / range": "7:a6de5476",
        "tight / repeat": "7:7f092448",
        "two / all": "61:e1efc172",
        "two / cap": "5:f6576b22",
        "two / double": "9:296fd025",
        "two / half": "3:972487b5",
        "two / humanise": "5:1e097687",
        "two / invert": "5:1ef76b0a",
        "two / light": "5:34fe4223",
        "two / mediumAbove": "5:611c2cda",
        "two / nothing": "5:611c2cda",
        "two / offset": "5:611c2cda",
        "two / range": "5:94e0e790",
        "two / repeat": "31:4f8f03a0",
      }
    `)
  })

  it('the same for a record as it is stored and read back, and whatever the speed ceiling', () => {
    expect(table(p => normaliseTweaks(p), CTX)).toEqual(recorded)
    expect(table(p => normaliseTweaks(p), { ...CTX, maxSpm: 20 } as typeof CTX)).toEqual(recorded)
  })
})
