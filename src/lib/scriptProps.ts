import type { Field, Rule } from '~/lib/scriptPropsRules'
import { DEFAULT_RULES } from '~/lib/scriptPropsRules'

/**
 * Script properties from a topic's text: axes (single/multi), format (vr/2d) and duration.
 * Pure heuristics: rules are data in scriptPropsRules.ts, and a
 * property is only answered when the evidence agrees. Anything else is 'unknown'.
 */

export interface Scored<T> {
  value: T | 'unknown'
  confidence: number
}

export interface ScriptProps {
  axes: Scored<string>
  format: Scored<string>
  /** Seconds. */
  duration: Scored<number>
}

export interface TitleInput {
  title: string
  tags: readonly string[]
  category: string
}

type Fields = Partial<Record<Field, readonly string[]>>
type Mode = 'title' | 'post'

const unknown = <T>(): Scored<T> => ({ value: 'unknown', confidence: 0 })

const withGlobal = (re: RegExp) => (re.flags.includes('g') ? re : new RegExp(re.source, `${re.flags}g`))

/** Seconds if exactly one distinct duration appears in `text`, otherwise unknown (none, or ambiguous). */
function durationOf(text: string, rules: readonly Rule[], mode: Mode): Scored<number> {
  let clean = text
  for (const r of rules) {
    if (r.kind === 'ignore')
      clean = clean.replace(withGlobal(r.pattern), ' ')
  }
  const found = new Map<number, number>()
  for (const r of rules) {
    if (r.kind !== 'duration')
      continue
    for (const m of clean.matchAll(withGlobal(r.pattern))) {
      if (mode === 'post' && r.postCue) {
        const at = m.index ?? 0
        const before = r.postCue.test(clean.slice(Math.max(0, at - 30), at))
        const after = r.postTrail?.test(clean.slice(at + m[0].length, at + m[0].length + 30)) ?? false
        if (!before && !after)
          continue
      }
      const s = r.toSeconds(m)
      if (s !== null)
        found.set(s, Math.max(found.get(s) ?? 0, r.confidence))
    }
  }
  const [only] = found.size === 1 ? [...found] : []
  return only ? { value: only[0], confidence: only[1] } : unknown()
}

/** Agreeing votes give that value (confidence of the strongest); no votes or disagreement give unknown. */
function decide(fields: Fields, rules: readonly Rule[], property: 'axes' | 'format'): Scored<string> {
  const votes: { value: string, confidence: number }[] = []
  for (const r of rules) {
    if ((r.kind !== 'match' && r.kind !== 'count') || r.property !== property)
      continue
    const haystack = r.fields.flatMap(f => fields[f] ?? [])
    const hit = r.kind === 'match'
      ? haystack.some(s => r.pattern.test(s))
      : new Set(haystack.flatMap(s => [...s.matchAll(withGlobal(r.pattern))].map(m => m[0].toLowerCase()))).size >= r.min
    if (hit)
      votes.push({ value: r.value, confidence: r.confidence })
  }
  const values = new Set(votes.map(v => v.value))
  return votes.length && values.size === 1
    ? { value: votes[0].value, confidence: Math.max(...votes.map(v => v.confidence)) }
    : unknown()
}

function classify(fields: Fields, durationText: string, rules: readonly Rule[], mode: Mode): ScriptProps {
  return {
    axes: decide(fields, rules, 'axes'),
    format: decide(fields, rules, 'format'),
    duration: durationOf(durationText, rules, mode),
  }
}

export function classifyTitle(input: TitleInput, rules: readonly Rule[] = DEFAULT_RULES): ScriptProps {
  return classify({ title: [input.title], tags: input.tags, category: [input.category] }, input.title, rules, 'title')
}

/** Longest post text looked at; what a post says about itself comes early, and this bounds the work on a very long one. */
const MAX_POST_CHARS = 20_000

/** First-post text. Stricter than titles: a bare m:ss needs a cue such as "Length:". */
export function classifyPost(text: string, rules: readonly Rule[] = DEFAULT_RULES): ScriptProps {
  const head = text.slice(0, MAX_POST_CHARS)
  return classify({ text: [head] }, head, rules, 'post')
}
