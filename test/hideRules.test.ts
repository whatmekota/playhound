import { describe, expect, it } from 'vitest'
import { addRule, describeReason, hideReason, matchingRule, NO_RULES, parseRules, removeRule, showAnyway } from '~/lib/hideRules'

const topic = { id: 1, title: 'Slow POV Tease', tags: ['solo', { name: 'VR' }], category_id: 10, creator: 'Ann' }

describe('hide rules', () => {
  it('hides every topic from a hidden creator, whatever the case', () => {
    const h = addRule(NO_RULES, 'creator', 'ann')
    expect(matchingRule(topic, h)).toMatchObject({ kind: 'creator' })
    expect(matchingRule({ ...topic, id: 2, creator: 'ANN' }, h)).not.toBeNull()
    expect(matchingRule({ ...topic, creator: 'bob' }, h)).toBeNull()
    expect(matchingRule({ ...topic, creator: null }, h)).toBeNull()
  })

  it('a title word matches case-insensitively and only as a whole word', () => {
    const h = addRule(NO_RULES, 'word', 'pov')
    expect(matchingRule(topic, h)).not.toBeNull()
    expect(matchingRule({ ...topic, title: 'Povaly tease' }, h)).toBeNull()
    expect(matchingRule({ ...topic, title: 'x (POV) y' }, h)).not.toBeNull()
  })

  it('a title word with regex characters is taken literally', () => {
    const h = addRule(NO_RULES, 'word', 'c++')
    expect(matchingRule({ ...topic, title: 'c++ and more' }, h)).not.toBeNull()
    expect(matchingRule({ ...topic, title: 'cc and more' }, h)).toBeNull()
  })

  it('matches a tag given as text or as an object, and a category by id', () => {
    expect(matchingRule(topic, addRule(NO_RULES, 'tag', 'solo'))).not.toBeNull()
    expect(matchingRule(topic, addRule(NO_RULES, 'tag', 'vr'))).not.toBeNull()
    expect(matchingRule(topic, addRule(NO_RULES, 'tag', 'pov'))).toBeNull()
    expect(matchingRule(topic, addRule(NO_RULES, 'category', '10'))).not.toBeNull()
    expect(matchingRule(topic, addRule(NO_RULES, 'category', '11'))).toBeNull()
  })

  it('ignores a blank value, a category that is not a number and a rule it already has', () => {
    expect(addRule(NO_RULES, 'tag', '  ')).toBe(NO_RULES)
    expect(addRule(NO_RULES, 'category', 'scripts')).toBe(NO_RULES)
    const h = addRule(NO_RULES, 'tag', 'VR')
    expect(addRule(h, 'tag', 'vr').rules).toHaveLength(1)
  })

  it('removing a rule brings its topics back', () => {
    const h = addRule(NO_RULES, 'creator', 'Ann')
    expect(hideReason(topic, removeRule(h, { kind: 'creator', value: 'ann' }), false)).toBeNull()
  })

  it('show anyway beats a rule, and hiding by hand beats show anyway', () => {
    const h = showAnyway(addRule(NO_RULES, 'creator', 'Ann'), 1)
    expect(hideReason(topic, h, false)).toBeNull()
    expect(hideReason(topic, h, true)).toEqual({ by: 'hand' })
    expect(showAnyway(h, 1)).toBe(h)
  })

  it('says which rule hid a topic', () => {
    const reason = hideReason(topic, addRule(NO_RULES, 'tag', 'solo'), false)!
    expect(reason).toMatchObject({ by: 'rule', rule: { kind: 'tag', value: 'solo' } })
    expect(describeReason(reason)).toBe('rule: tag solo')
    expect(describeReason({ by: 'hand' })).toBe('hidden by you')
  })

  it('a category rule typed with leading zeros still matches that category', () => {
    const h = addRule(NO_RULES, 'category', '007')
    expect(h.rules[0].value).toBe('7')
    expect(matchingRule({ ...topic, category_id: 7 }, h)).not.toBeNull()
    expect(addRule(h, 'category', '7')).toBe(h)
    expect(parseRules({ rules: [{ kind: 'category', value: '010', at: 1 }] }).rules[0].value).toBe('10')
  })

  it('refuses a value longer than a title word could be', () => {
    expect(addRule(NO_RULES, 'word', 'x'.repeat(101))).toBe(NO_RULES)
    expect(addRule(NO_RULES, 'word', 'x'.repeat(100)).rules).toHaveLength(1)
    expect(parseRules({ rules: [{ kind: 'word', value: 'x'.repeat(101), at: 1 }] }).rules).toEqual([])
  })

  it('reads stored rules that are empty, old or damaged without throwing', () => {
    expect(parseRules(undefined)).toEqual(NO_RULES)
    expect(parseRules('nonsense')).toEqual(NO_RULES)
    expect(parseRules({ rules: [{ kind: 'tag', value: 'vr', at: 5 }, { kind: 'bogus', value: 'x' }, null], except: [3, 'x'] }))
      .toEqual({ rules: [{ kind: 'tag', value: 'vr', at: 5 }], except: [3] })
  })
})
