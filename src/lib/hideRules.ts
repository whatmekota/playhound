/**
 * "Always hide" rules for EroScripts topics: a creator, a tag, a category or a
 * word in the title. Pure: the matcher and the edits; storage and the Hidden
 * view are elsewhere. Hiding never deletes anything and asks the forum for nothing.
 */
export type RuleKind = 'creator' | 'tag' | 'category' | 'word'

export interface HideRule {
  kind: RuleKind
  /** A category is its id as text. */
  value: string
  /** When it was made (ms). */
  at: number
}

export interface HideRules {
  rules: HideRule[]
  /** Topics shown although a rule matches ("show this topic anyway"). */
  except: number[]
}

export const NO_RULES: HideRules = { rules: [], except: [] }

/** The parts of a topic a rule looks at, in the forum's field names. */
export interface Hideable {
  id: number
  title: string
  tags?: readonly (string | { name: string })[]
  category_id?: number
  creator?: string | null
}

const KINDS: readonly RuleKind[] = ['creator', 'tag', 'category', 'word']
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Longest value a rule takes: no title word is longer, and it bounds the pattern built from it. */
const MAX_VALUE_LENGTH = 100

const wordPatterns = new Map<string, RegExp>()
// Whole words, so hiding "pov" leaves "Povaly" alone. Letters and digits are the edges, not \b, which knows no accents.
function wordPattern(word: string): RegExp {
  let re = wordPatterns.get(word)
  if (!re) {
    re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'iu')
    wordPatterns.set(word, re)
  }
  return re
}

function ruleMatches(r: HideRule, t: Hideable): boolean {
  switch (r.kind) {
    case 'creator': return !!t.creator && same(t.creator, r.value)
    case 'tag': return (t.tags ?? []).some(x => same(typeof x === 'string' ? x : x.name, r.value))
    case 'category': return String(t.category_id) === r.value
    case 'word': return wordPattern(r.value).test(t.title)
  }
}

/** The first rule that hides the topic, unless it was shown anyway. */
export function matchingRule(t: Hideable, h: HideRules): HideRule | null {
  if (h.except.includes(t.id))
    return null
  return h.rules.find(r => ruleMatches(r, t)) ?? null
}

/** Why a topic is hidden: by hand, or by a rule. */
export type HideReason = { by: 'hand' } | { by: 'rule', rule: HideRule }

/** Why a topic is hidden; null when it is not. Hiding by hand comes first. */
export function hideReason(t: Hideable, h: HideRules, byHand: boolean): HideReason | null {
  if (byHand)
    return { by: 'hand' }
  const rule = matchingRule(t, h)
  return rule ? { by: 'rule', rule } : null
}

/** A reason in words, for the Hidden view. */
export function describeReason(r: HideReason): string {
  return r.by === 'hand' ? 'hidden by you' : `rule: ${r.rule.kind} ${r.rule.value}`
}

/** Add a rule; a blank or overlong value, a category that is no number, or one already there changes nothing. A category is stored as its number's own text ("007" is "7"). */
export function addRule(h: HideRules, kind: RuleKind, value: string, at = Date.now()): HideRules {
  const isNumber = /^\d+$/.test(value.trim())
  const v = kind === 'category' && isNumber ? String(Number(value.trim())) : value.trim()
  if (!v || v.length > MAX_VALUE_LENGTH || !KINDS.includes(kind) || (kind === 'category' && !isNumber) || h.rules.some(r => r.kind === kind && same(r.value, v)))
    return h
  return { ...h, rules: [...h.rules, { kind, value: v, at }] }
}

export function removeRule(h: HideRules, rule: Pick<HideRule, 'kind' | 'value'>): HideRules {
  return { ...h, rules: h.rules.filter(r => !(r.kind === rule.kind && same(r.value, rule.value))) }
}

/** "Show this topic anyway": it stays visible whatever the rules say. */
export function showAnyway(h: HideRules, id: number): HideRules {
  return h.except.includes(id) ? h : { ...h, except: [...h.except, id] }
}

/** What storage held (maybe nothing, maybe from a backup of another version) as rules; bad parts are dropped. */
export function parseRules(raw: unknown): HideRules {
  const o = (raw ?? {}) as Partial<HideRules>
  const rules = (Array.isArray(o.rules) ? o.rules : [])
    .filter((r): r is HideRule => !!r && KINDS.includes(r.kind) && typeof r.value === 'string' && r.value !== '' && r.value.length <= MAX_VALUE_LENGTH)
    .map(r => ({ kind: r.kind, value: r.kind === 'category' && /^\d+$/.test(r.value) ? String(Number(r.value)) : r.value, at: Number(r.at) || 0 }))
  const except = (Array.isArray(o.except) ? o.except : []).filter((x): x is number => typeof x === 'number')
  return { rules, except }
}
