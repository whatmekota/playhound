import type { Rule } from '~/lib/scriptPropsRules'
// Script properties: pure rules, no network. Fixtures are invented.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { classifyPost, classifyTitle } from '~/lib/scriptProps'
import { DEFAULT_RULES } from '~/lib/scriptPropsRules'

const title = (t: string, tags: string[] = [], category = '') => classifyTitle({ title: t, tags, category })
const post = (text: string) => classifyPost(text)

describe('format and axes from titles and tags', () => {
  it.each(['[VR] Sample Scene', 'Sample scene vr', 'Scene 180° fisheye', 'Scene SBS 3D', 'Scene 180 VR'])(
    '%s is VR',
    t => expect(title(t).format.value).toBe('vr'),
  )
  it.each(['[2D] Sample Scene', 'Scene flat video', 'Scene 2d'])('%s is 2D', t =>
    expect(title(t).format.value).toBe('2d'))
  it('tag vr makes format VR', () => expect(title('Plain', ['vr']).format.value).toBe('vr'))
  it.each(['multi-axis', 'multiaxis', 'SR6', 'OSR2', 'roll', 'pitch', 'twist', 'surge', 'sway'])(
    'tag %s means multi-axis',
    tag => expect(title('Plain', [tag]).axes.value).toBe('multi'),
  )
  it('axis keywords in a title do not count (plot twist, rock and roll)', () => {
    expect(title('Plot twist in the story').axes.value).toBe('unknown')
    expect(title('Rock and roll night').axes.value).toBe('unknown')
  })
  it('look-alikes are not VR', () => {
    expect(title('Valkyrie special').format.value).toBe('unknown')
    expect(title('Flat chested heroine').format.value).toBe('unknown')
  })
  it('conflicting evidence gives unknown', () => {
    expect(title('[VR] and [2D] pack').format.value).toBe('unknown')
  })
  it('nothing known gives unknown with confidence 0', () => {
    expect(title('Hello world').format).toEqual({ value: 'unknown', confidence: 0 })
  })
})

describe('duration in seconds', () => {
  it.each([
    ['Scene 12:30', 750],
    ['Scene 1:02:03', 3723],
    ['Scene 45 min', 2700],
    ['Scene (12m30s)', 750],
    ['Scene 1h20m', 4800],
    ['Scene 30 minutes long', 1800],
  ])('%s -> %i s', (t, s) => {
    expect(title(t).duration.value).toBe(s)
  })
  it.each([
    'Scene 2024 remaster',
    'Scene 1080p',
    'Scene 2160 4K',
    'Scene 1920x1080',
    'Scene v2',
    'Scene v1.2.3',
    'Scene 1.2',
    'Scene 16:9 ratio',
    'Scene 720',
  ])('%s has no duration', (t) => {
    expect(title(t).duration).toEqual({ value: 'unknown', confidence: 0 })
  })
  it('two different durations in one text are ambiguous', () => {
    expect(post('Length 10:00, part two (20:00)').duration.value).toBe('unknown')
  })
  it('a year next to a duration is ignored', () => {
    expect(title('Scene 2023 12:30 1080p v2').duration.value).toBe(750)
  })
})

describe('post text', () => {
  it('strong multi-axis markers in the post', () => {
    expect(post('Made for the SR6 and OSR2 with roll and pitch.').axes.value).toBe('multi')
  })
  it('a single movement word in a post is not enough', () => {
    expect(post('There is a plot twist at the end.').axes.value).toBe('unknown')
  })
  it('single axis', () => {
    expect(post('Single axis script, stroker only.').axes.value).toBe('single')
  })
})

describe('clock times, URLs and uncued post times are not durations', () => {
  it.each([
    'Ep 3 at 7:30',
    'Meet @ 10:15 sharp',
    'Released 2021-05-04 at 10:15',
    'See https://example.invalid/v?t=12:30 now',
  ])('%s has no duration', (t) => {
    expect(title(t).duration.value).toBe('unknown')
    expect(post(t).duration.value).toBe('unknown')
  })
  it('a bare m:ss in a post needs a cue', () => {
    expect(post('The twist is at 7:30 here').duration.value).toBe('unknown')
    expect(post('Length: 7:30').duration.value).toBe(450)
    expect(post('Runtime 7:30').duration.value).toBe(450)
    expect(post('clip (7:30)').duration.value).toBe(450)
    expect(post('Total 1:02:03').duration.value).toBe(3723)
  })
  it('very long dotted text is read in bounded time and gives no duration', () => {
    expect(post('a.a.a.'.repeat(6000)).duration.value).toBe('unknown')
    expect(post('a.'.repeat(30_000)).format.value).toBe('unknown')
  })
  it('only the first 20,000 characters of a post are read', () => {
    const filler = 'x '.repeat(9_000)
    expect(post(`${filler}Length: 7:30`).duration.value).toBe(450)
    expect(post(`${filler}${filler}Length: 7:30`).duration.value).toBe('unknown')
  })
  it('a bare m:ss in a title still counts', () => expect(title('Scene 7:30').duration.value).toBe(450))
})

describe('minutes and seconds are never truncated', () => {
  it.each([
    ['7 min 15 s', 435],
    ['7 minutes 15 seconds', 435],
    ['7m 15s', 435],
    ['17 min 20 sec', 1040],
    ['33 min 40 s', 2020],
    ['19 min 5 s', 1145],
    ['7 min, 15 s', 435],
    ['7 min and 15 sec', 435],
  ])('"%s" -> %i s in titles and posts', (t, s) => {
    expect(title(`Scene ${t}`).duration.value).toBe(s)
    expect(post(`Video is about ${t} long.`).duration.value).toBe(s)
  })
  it('an unparseable seconds part gives unknown, not a truncated value', () => {
    expect(title('Scene 7 min 75 s').duration.value).toBe('unknown')
    expect(post('Runs 12 minutes 90 seconds').duration.value).toBe('unknown')
  })
  it('hours with minutes and seconds keep the seconds', () => {
    expect(title('Scene 1h 20m 30s').duration.value).toBe(4830)
    expect(title('Scene 1 h 20 min 30 s').duration.value).toBe(4830)
  })
  it('plain minutes still work', () => {
    expect(title('Scene 45 min').duration.value).toBe(2700)
    expect(title('Scene 45 min 1080p').duration.value).toBe(2700)
  })
})

describe('trailing cue after m:ss and dash after a cue word', () => {
  it.each([
    ['The clip is 7:45 total', 465],
    ['Video is 8:20 long', 500],
    ['About 8:20 runtime', 500],
    ['It is 8:20 min', 500],
    ['It is 8:20 minutes in length', 500],
    ['Duration - 14:22', 862],
    ['Length – 14:22', 862],
    ['Runtime: 14:22', 862],
    ['Total - 1:02', 62],
  ])('"%s" -> %i s', (text, s) => {
    expect(post(text).duration.value).toBe(s)
  })
  it.each([
    'The twist is at 7:45 here',
    'Look at 7:45 long before the end',
    'Meet at 7:45 total chaos',
    'Chapter 7:45 of the story',
    '7:45 long wait before it starts',
    '8:20 min read, nice article',
    'Version 2:30 total rewrite of the script',
    'Time 12:30 long ago I made this',
    'Dash - 14:22 without a cue',
    'Duration of the twist - see 14:22 below it',
  ])('"%s" has no duration', (text) => {
    expect(post(text).duration.value).toBe('unknown')
  })
})

interface Case {
  id: string
  kind: 'title' | 'post'
  title?: string
  tags?: string[]
  category?: string
  text?: string
  expected: { axes: string, format: string, duration: string | number }
}

const DIR = join(process.cwd(), 'test', 'fixtures', 'classification')
const cases: Case[] = readdirSync(DIR)
  .filter(f => f.endsWith('.json'))
  .flatMap(f => JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Case[])

describe('precision on the labelled set', () => {
  it('the set has at least 60 cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(60)
    expect(new Set(cases.map(c => c.id)).size).toBe(cases.length)
  })

  it('precision per property on non-unknown answers is at least 90 %', () => {
    for (const p of ['axes', 'format', 'duration'] as const) {
      let answered = 0
      let correct = 0
      for (const c of cases) {
        const r = c.kind === 'title'
          ? classifyTitle({ title: c.title ?? '', tags: c.tags ?? [], category: c.category ?? '' })
          : classifyPost(c.text ?? '')
        if (r[p].value === 'unknown')
          continue
        answered++
        if (r[p].value === c.expected[p])
          correct++
      }
      const precision = answered === 0 ? 0 : correct / answered
      expect(answered, `${p} answered`).toBeGreaterThanOrEqual(5)
      expect(precision, `${p}: ${correct}/${answered} correct`).toBeGreaterThanOrEqual(0.9)
    }
  })
})

describe('rules are data', () => {
  it('adding a pattern to the table changes results without touching the pipeline', () => {
    expect(title('Scene for the Handy').axes.value).toBe('unknown')
    const extra: Rule = {
      kind: 'match',
      property: 'axes',
      fields: ['title'],
      pattern: /\bfor the Handy\b/i,
      value: 'single',
      confidence: 0.85,
    }
    const r = classifyTitle({ title: 'Scene for the Handy', tags: [], category: '' }, [...DEFAULT_RULES, extra])
    expect(r.axes).toEqual({ value: 'single', confidence: 0.85 })
  })
  it('removing the rules yields only unknown', () => {
    const r = classifyTitle({ title: '[VR] 12:30', tags: ['sr6'], category: '' }, [])
    expect([r.axes.value, r.format.value, r.duration.value]).toEqual(['unknown', 'unknown', 'unknown'])
  })
})
