import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ForumWriteBudget from '../src/components/shell/ForumWriteBudget.vue'
import { FORUM_WRITE_GAP_MS } from '../src/lib/eroscripts'

describe('the forum write budget in Settings', () => {
  it('shows the budget constant and has nothing to edit', () => {
    const w = mount(ForumWriteBudget)
    expect(w.get('[data-testid="forum-write-gap"]').text()).toBe(`${FORUM_WRITE_GAP_MS / 1000} s`)
    expect(w.findAll('input, button, select')).toHaveLength(0)
    expect(w.text()).toContain('429')
  })
})
