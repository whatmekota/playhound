import type { ParsedAxis } from '../src/lib/funscriptParser'
import type { ScriptFile } from '../src/stores/scriptStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isEstimChannel } from '../src/lib/axisMap'
import { parseFunscriptContent } from '../src/lib/funscriptParser'
import { matchScripts, scriptMapOf } from '../src/lib/mediaFiles'
import { channelOfName, scriptTakes, takeKeyOf } from '../src/lib/scriptTakes'

vi.mock('~/lib/idb', () => ({ videoMetaDb: { get: async () => undefined, set: async () => {} } }))
const { useScriptStore } = await import('../src/stores/scriptStore')

const files = (names: string[]) => names.map(n => new File(['{}'], n))
function takesOf(video: string, names: string[]) {
  return scriptTakes(video, matchScripts(video, scriptMapOf(files(names)))).map(t => [t.main ? 'main' : t.name, t.files.map(f => f.name).sort()])
}

const SET = [
  'Clip.funscript',
  'Clip.roll.funscript',
  'Clip (alt 2).funscript',
  'Clip (alt 2).roll.funscript',
  'Clip (alt 2).pitch.funscript',
  'Clip (alt 10).funscript',
  'Clip (bounce).funscript',
  'Clip.recorded.twist.funscript',
]

describe('restim\'s scripts', () => {
  it('are axes of the take they belong to, not takes of their own', () => {
    expect(takesOf('Track.mp4', ['Track.funscript', 'Track.alpha.funscript', 'Track.beta.funscript', 'Track.volume.funscript', 'Track.pulse_frequency.funscript'])).toEqual([
      ['main', ['Track.alpha.funscript', 'Track.beta.funscript', 'Track.funscript', 'Track.pulse_frequency.funscript', 'Track.volume.funscript']],
    ])
    expect(channelOfName('Track.volume.funscript')).toBe('EV')
    expect(channelOfName('Track.alpha.funscript')).toBe('EA')
  })

  it('make a track with no plain script one main take', () => {
    const m = matchScripts('Track.mp4', scriptMapOf(files(['Track.alpha.funscript', 'Track.volume.funscript'])))
    expect(m.every(x => !x.isAlt)).toBe(true)
  })

  it('count only in the dotted form: "Clip (beta)" stays a take named beta', () => {
    expect(takesOf('Clip.mp4', ['Clip.funscript', 'Clip (beta).funscript'])).toEqual([
      ['main', ['Clip.funscript']],
      ['beta', ['Clip (beta).funscript']],
    ])
  })

  it('parse onto their e-stim channel, never a device axis', () => {
    expect(parseFunscriptContent('{"actions":[{"at":0,"pos":0}]}', 'Track.volume.funscript', 'Track.mp4').axes[0].channel).toBe('EV')
    expect(parseFunscriptContent('{"actions":[{"at":0,"pos":0}]}', 'Track.frequency.funscript', 'Track.mp4').axes[0].channel).toBe('EF')
    expect(channelOfName('Track.constructor.funscript')).toBe('L0')
    expect(isEstimChannel('EV')).toBe(true)
    expect(isEstimChannel('L0')).toBe(false)
  })
})

describe('vibe scripts for a toy with two motors', () => {
  const PAIR = ['Clip.funscript', 'Clip.vibe1.funscript', 'Clip.vibe2.funscript']

  it('are the main take\'s axes, the first on V0 and the second on V1', () => {
    expect(matchScripts('Clip.mp4', scriptMapOf(files(PAIR))).every(m => !m.isAlt)).toBe(true)
    expect(takesOf('Clip.mp4', PAIR)).toEqual([['main', PAIR]])
    expect(channelOfName('Clip.vibe1.funscript')).toBe('V0')
    expect(channelOfName('Clip.vibe2.funscript')).toBe('V1')
    expect(channelOfName('Clip.vib2.funscript')).toBe('V1')
  })

  it('parse onto their channels, the short names and the TCode ones too', () => {
    const channel = (name: string) => parseFunscriptContent('{"actions":[{"at":0,"pos":0}]}', name, 'Clip.mp4').axes[0].channel
    expect(['Clip.vib.funscript', 'Clip.vibe.funscript', 'Clip.vib1.funscript', 'Clip.vibe1.funscript', 'Clip.V0.funscript'].map(channel)).toEqual(['V0', 'V0', 'V0', 'V0', 'V0'])
    expect(['Clip.vib2.funscript', 'Clip.vibe2.funscript', 'Clip.V1.funscript'].map(channel)).toEqual(['V1', 'V1', 'V1'])
    expect(parseFunscriptContent('{"actions":[{"at":0,"pos":0}]}', 'Clip.vibe2.funscript', 'Clip.mp4').axes[0].label).toBe('Vibrate 2')
  })
})

describe('script takes', () => {
  it('puts each take together with its own axes, and nothing of another take', () => {
    expect(takesOf('Clip.mp4', SET)).toEqual([
      ['main', ['Clip.funscript', 'Clip.roll.funscript']],
      ['alt 2', ['Clip (alt 2).funscript', 'Clip (alt 2).pitch.funscript', 'Clip (alt 2).roll.funscript']],
      ['alt 10', ['Clip (alt 10).funscript']],
      ['bounce', ['Clip (bounce).funscript']],
      ['recorded', ['Clip.recorded.twist.funscript']],
    ])
    // A video named like an axis keeps that part of its name.
    expect(takeKeyOf('Clip.roll.funscript', 'clip.roll')).toBe('clip.roll')
    expect(takeKeyOf('Clip.roll.twist.funscript', 'clip.roll')).toBe('clip.roll')
  })

  it('names an alternate\'s axis after its take', () => {
    const m = matchScripts('Clip.mp4', scriptMapOf(files(SET)))
    expect(m.find(x => x.file.name === 'Clip (alt 2).roll.funscript')?.altName).toBe('alt 2')
  })

  it('lets the next take stand in with its axes once the main one is gone, but not over a main axis left', () => {
    const left = SET.filter(n => n !== 'Clip.funscript' && n !== 'Clip.roll.funscript')
    const m = matchScripts('Clip.mp4', scriptMapOf(files(left)))
    expect(m.filter(x => !x.isAlt).map(x => x.file.name).sort()).toEqual(['Clip (alt 2).funscript', 'Clip (alt 2).pitch.funscript', 'Clip (alt 2).roll.funscript'])
    // The main roll stays the roll; alt 2's roll stays an alternate.
    const keptRoll = matchScripts('Clip.mp4', scriptMapOf(files([...left, 'Clip.roll.funscript'])))
    expect(keptRoll.find(x => x.file.name === 'Clip (alt 2).roll.funscript')?.isAlt).toBe(true)
    expect(keptRoll.find(x => x.file.name === 'Clip (alt 2).pitch.funscript')?.isAlt).toBe(false)
  })
})

describe('dropping deleted scripts', () => {
  beforeEach(() => setActivePinia(createPinia()))

  function loaded(name: string, channel: string, opts: Partial<ScriptFile> = {}): ScriptFile {
    const parsed: ParsedAxis = {
      channel,
      axisKey: channel,
      label: channel,
      axisDef: { channel, label: channel, defaultPos: 0.5, isLinear: true },
      actions: [{ at: 0, pos: 0 }, { at: 500, pos: 1 }],
      filePath: name,
      duration: 500,
    }
    return { path: name, filename: name, channel, axisKey: channel, label: channel, enabled: false, isAlt: false, altName: '', offsetMs: 0, parsed, file: new File(['{}'], name), ...opts }
  }

  it('plays the main take of an axis that lost the one playing', () => {
    const store = useScriptStore()
    const main = loaded('Clip.funscript', 'L0')
    const alt = loaded('Clip (alt 2).funscript', 'L0', { enabled: true, isAlt: true, altName: 'alt 2' })
    const roll = loaded('Clip.roll.funscript', 'R1', { enabled: true })
    store.setScripts([main, alt, roll])
    store.dropFiles(new Set([alt.file!]), [{ file: main.file!, isAlt: false, altName: '' }, { file: roll.file!, isAlt: false, altName: '' }])
    expect(store.scripts.map(s => [s.filename, s.enabled])).toEqual([['Clip.funscript', true], ['Clip.roll.funscript', true]])
  })

  it('takes the main take\'s place for a take that now stands in for it', () => {
    const store = useScriptStore()
    const main = loaded('Clip.funscript', 'L0', { enabled: true })
    const alt = loaded('Clip (alt 2).funscript', 'L0', { isAlt: true, altName: 'alt 2' })
    const alt3 = loaded('Clip (alt 3).funscript', 'L0', { isAlt: true, altName: 'alt 3' })
    store.setScripts([main, alt3, alt])
    store.dropFiles(new Set([main.file!]), [{ file: alt.file!, isAlt: false, altName: '' }, { file: alt3.file!, isAlt: true, altName: 'alt 3' }])
    const now = store.scripts.find(s => s.filename === 'Clip (alt 2).funscript')!
    expect([now.enabled, now.isAlt]).toEqual([true, false])
    expect(store.scripts.find(s => s.filename === 'Clip (alt 3).funscript')?.enabled).toBe(false)
  })
})
