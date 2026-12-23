import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import { keepRowId, rowId } from '../src/components/inspectors/rowIds'
import { normaliseRulesConfig } from '../src/lib/rules'

describe('keys for a rule\'s conditions and actions', () => {
  it('a rule saved with no ids on its rows loads, and gets steady keys without gaining a field', () => {
    const saved = {
      enabled: true,
      maxPerMinute: 6,
      rules: [{
        id: 'r1',
        name: 'Old',
        enabled: true,
        trigger: { kind: 'edge' },
        conditions: [{ kind: 'phase', phase: 'build' }, { kind: 'phase', phase: 'peak' }],
        actions: [{ kind: 'toast', text: 'Edge' }],
        cooldownSec: 60,
      }],
    }
    const config = reactive(normaliseRulesConfig(JSON.parse(JSON.stringify(saved))))
    const rule = config.rules[0]
    expect(rule.conditions).toHaveLength(2)
    const [a, b] = rule.conditions.map(rowId)
    expect(a).not.toBe(b)
    // The same row asked again, through the proxy or not, has the same key.
    expect(rule.conditions.map(rowId)).toEqual([a, b])
    // Removing the first leaves the second with its key.
    rule.conditions.splice(0, 1)
    expect(rowId(rule.conditions[0])).toBe(b)
    // Nothing was written into what is saved.
    expect(JSON.parse(JSON.stringify(config)).rules[0].conditions).toEqual([{ kind: 'phase', phase: 'peak' }])
  })

  it('a row whose kind changed keeps its key', () => {
    const rows = reactive<object[]>([{ kind: 'toast', text: '' }])
    const id = rowId(rows[0])
    rows[0] = keepRowId(rows[0], { kind: 'edge' })
    expect(rowId(rows[0])).toBe(id)
  })
})
