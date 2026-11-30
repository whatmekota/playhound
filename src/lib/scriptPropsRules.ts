// Data-driven rule table for script properties.
// New patterns go into DEFAULT_RULES (or a custom table); scriptProps.ts does not change.

export type Property = 'axes' | 'format'
export type Field = 'title' | 'tags' | 'category' | 'text'

/** A pattern that votes for a fixed value. Several rules for one property must agree, otherwise the result is unknown. */
export interface MatchRule {
  kind: 'match'
  property: Property
  fields: readonly Field[]
  pattern: RegExp
  value: string
  confidence: number
}

/** Votes once at least `min` distinct keywords (matches of `pattern`) appear in the field. */
export interface CountRule {
  kind: 'count'
  property: Property
  fields: readonly Field[]
  pattern: RegExp
  min: number
  value: string
  confidence: number
}

/** Duration extractor: toSeconds maps a match to seconds, or null when the match is not a duration. */
export interface DurationRule {
  kind: 'duration'
  pattern: RegExp
  toSeconds: (m: RegExpMatchArray) => number | null
  confidence: number
  /** In posts the 30 characters before the match must satisfy this cue (e.g. "Length:", "("); titles are exempt. */
  postCue?: RegExp
  /** Alternative to postCue: a cue right after the match ("8:20 long", "7:45 total"). Either one is enough. */
  postTrail?: RegExp
}

/** Text that looks like a duration but is not (years, resolutions, versions, aspect ratios). Blanked before extraction. */
export interface IgnoreRule {
  kind: 'ignore'
  pattern: RegExp
}

export type Rule = MatchRule | CountRule | DurationRule | IgnoreRule

const ALL_TEXT: readonly Field[] = ['title', 'tags', 'category', 'text']

// Unit fragments for "1 h 20 min 30 s" style durations. Every quantifier is bounded, so matching stays linear.
// (?![a-z]) instead of \b so that "12m30s" works (no boundary between "m" and "3").
const HOUR = String.raw`\s?h(?:ours?|rs?)?(?![a-z])`
const MIN = String.raw`\s?m(?:ins?|inutes?)?(?![a-z])`
const SEC = String.raw`\s?s(?:ecs?|econds?)?(?![a-z])`
// Minutes that directly follow an hours unit belong to the hours rules ("1 h 20 min"), not to a separate duration.
const AFTER_HOUR = String.raw`\d\s?h(?:ours?|rs?)?,?\s?(?:and\s)?`
const SEP_UNIT = String.raw`(?:\s?,)?(?:\s?and)?\s?`

const MIN_SECONDS = 10
const MAX_SECONDS = 12 * 3600
const inRange = (s: number): number | null => (s >= MIN_SECONDS && s <= MAX_SECONDS ? s : null)

// Only trusted in tags; in prose they are too ambiguous ("plot twist", "rock and roll"), so prose needs several.
const AXIS_KEYWORDS = /\b(?:roll|pitch|twist|surge|sway)\b/gi

export const DEFAULT_RULES: readonly Rule[] = [
  // --- format ---
  { kind: 'match', property: 'format', fields: ALL_TEXT, pattern: /(?<![\w-])vr(?![\w-])/i, value: 'vr', confidence: 0.9 },
  { kind: 'match', property: 'format', fields: ALL_TEXT, pattern: /\b(?:180|360)\s*°/, value: 'vr', confidence: 0.9 },
  { kind: 'match', property: 'format', fields: ALL_TEXT, pattern: /\b(?:180|360)\s*vr\b/i, value: 'vr', confidence: 0.95 },
  { kind: 'match', property: 'format', fields: ALL_TEXT, pattern: /\bsbs\b/i, value: 'vr', confidence: 0.8 },
  { kind: 'match', property: 'format', fields: ALL_TEXT, pattern: /(?<![\w-])2d(?![\w-])/i, value: '2d', confidence: 0.9 },
  {
    kind: 'match',
    property: 'format',
    fields: ALL_TEXT,
    pattern: /\bflat(?![\s-]*(?:chest|out|land|mate|screen\s+tv))\b/i,
    value: '2d',
    confidence: 0.8,
  },

  // --- axes ---
  { kind: 'match', property: 'axes', fields: ALL_TEXT, pattern: /\bmulti[\s-]?axis\b/i, value: 'multi', confidence: 0.95 },
  {
    kind: 'match',
    property: 'axes',
    fields: ALL_TEXT,
    pattern: /\b(?:sr[\s-]?6|osr[\s-]?2\+?)(?!\w)/i,
    value: 'multi',
    confidence: 0.9,
  },
  {
    kind: 'match',
    property: 'axes',
    fields: ['tags'],
    pattern: /^\s*(?:roll|pitch|twist|surge|sway)\s*$/i,
    value: 'multi',
    confidence: 0.85,
  },
  { kind: 'count', property: 'axes', fields: ['text'], pattern: AXIS_KEYWORDS, min: 3, value: 'multi', confidence: 0.7 },
  { kind: 'match', property: 'axes', fields: ALL_TEXT, pattern: /\b(?:single|one|1)[\s-]?axis\b/i, value: 'single', confidence: 0.9 },
  { kind: 'match', property: 'axes', fields: ALL_TEXT, pattern: /\bL0\s+only\b/i, value: 'single', confidence: 0.85 },

  // --- things that look like durations but are not ---
  // Host labels are at most 63 characters and a few deep, which keeps this linear on long dotted text.
  { kind: 'ignore', pattern: /(?:https?:\/\/|www\.)\S+|\b[\w-]{1,63}(?:\.[\w-]{1,63}){0,5}\.(?:com|net|org|invalid|io|to)\b\S*/gi },
  { kind: 'ignore', pattern: /(?:\bat|@)\s*\d{1,2}:\d{2}(?::\d{2})?/gi },
  { kind: 'ignore', pattern: /\bv\d+(?:\.\d+)*\b/gi },
  { kind: 'ignore', pattern: /\b\d{3,4}\s*[x×]\s*\d{3,4}\b/gi },
  { kind: 'ignore', pattern: /\b\d{3,4}\s*p\b/gi },
  { kind: 'ignore', pattern: /\b\d{1,2}\s*k\b/gi },
  { kind: 'ignore', pattern: /\b(?:19|20)\d{2}\b/g },
  { kind: 'ignore', pattern: /\b\d+\.\d+(?:\.\d+)*\b/g },
  { kind: 'ignore', pattern: /\b(?:16:9|4:3|21:9|1:1)\b/g },
  { kind: 'ignore', pattern: /\b\d{1,2}:\d{2}\s*(?:am|pm)\b/gi },

  // --- duration ---
  {
    kind: 'duration',
    pattern: /(?<![\d:.])(\d{1,2}):([0-5]\d):([0-5]\d)(?![\d:])/g,
    toSeconds: m => inRange(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])),
    confidence: 0.9,
  },
  {
    kind: 'duration',
    pattern: /(?<![\d:.])(\d{1,3}):([0-5]\d)(?![\d:])/g,
    toSeconds: m => inRange(Number(m[1]) * 60 + Number(m[2])),
    confidence: 0.85,
    postCue: /(?:length|duration|runtime|running time|runs|total|\()\s*(?:[:\-–—]\s*)?$/i,
    // The trailing cue must end the clause ("8:20 long.", "7:45 total,") or be a closed phrase ("in length"),
    // so "7:45 long wait" and "2:30 total rewrite" do not count.
    postTrail:
      /^\s*(?:(?:min(?:ute)?s?\s+)?in\s+(?:length|total)\b|(?:(?:total\s+)?(?:runtime|run time|length|duration)|total|long|min(?:ute)?s?)\s*(?:[.,;:!?)\n]|$))/i,
  },
  {
    kind: 'duration',
    pattern: new RegExp(String.raw`(?<![\d.])(\d{1,2})${HOUR}${SEP_UNIT}(\d{1,2})${MIN}${SEP_UNIT}(\d{1,2})${SEC}`, 'gi'),
    toSeconds: m =>
      Number(m[2]) < 60 && Number(m[3]) < 60 ? inRange(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) : null,
    confidence: 0.85,
  },
  {
    // With a seconds part right behind, this rule must not fire: it would drop the seconds.
    kind: 'duration',
    pattern: new RegExp(String.raw`(?<![\d.])(\d{1,2})${HOUR}${SEP_UNIT}(\d{1,2})${MIN}(?!${SEP_UNIT}\d{1,2}${SEC})`, 'gi'),
    toSeconds: m => inRange(Number(m[1]) * 3600 + Number(m[2]) * 60),
    confidence: 0.85,
  },
  {
    // "7 min 15 s", "7 minutes 15 seconds", "7m 15s": the full value, or nothing when the seconds are not valid.
    kind: 'duration',
    pattern: new RegExp(String.raw`(?<![\d.:])(?<!${AFTER_HOUR})(\d{1,3})${MIN}${SEP_UNIT}(\d{1,2})${SEC}`, 'gi'),
    toSeconds: m => (Number(m[2]) < 60 ? inRange(Number(m[1]) * 60 + Number(m[2])) : null),
    confidence: 0.85,
  },
  {
    // Plain minutes; never when seconds follow (the rule above owns that case, a truncated value would be wrong).
    kind: 'duration',
    pattern: new RegExp(
      String.raw`(?<![\d.:])(?<!${AFTER_HOUR})(\d{1,3})\s?(?:mins?|minutes?)\b(?!${SEP_UNIT}\d{1,2}${SEC})`,
      'gi',
    ),
    toSeconds: m => inRange(Number(m[1]) * 60),
    confidence: 0.8,
  },
]
