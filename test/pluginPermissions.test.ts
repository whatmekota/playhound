import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PluginPermissions from '~/components/plugins/PluginPermissions.vue'
import { levelOf, permissionRows, PERMISSIONS, readManifest } from '~/plugins/manifest'

describe('the order permissions are listed in', () => {
  it('puts what reaches the device first, then what reaches out, then the rest', () => {
    const rows = permissionRows(new Set(['stage', 'network', 'player', 'session', 'library-edit', 'device']))
    expect(rows.map(p => p.id)).toEqual(['device', 'session', 'library-edit', 'network', 'player', 'stage'])
  })
  it('treats a permission without a level as the mildest', () => {
    expect(levelOf({ id: 'scripts', label: '', api: '' })).toBe('ui')
    expect(levelOf(PERMISSIONS.find(p => p.id === 'device')!)).toBe('device')
    expect(levelOf(PERMISSIONS.find(p => p.id === 'socket')!)).toBe('data')
  })
})

describe('the list on the install screen', () => {
  const show = (permissions: string[], added?: string[]) => mount(PluginPermissions, {
    props: { manifest: readManifest({ id: 'demo', name: 'Demo', version: '1.0.0', api: 9, permissions }), added: added as never },
    global: { directives: { tip: {} } },
  })

  it('marks each row with its level', () => {
    const w = show(['stage', 'device'])
    expect(w.findAll('li').map(li => li.attributes('data-level'))).toEqual(['device', 'ui'])
    expect(w.text()).toContain('It can:')
  })

  it('lists what an update newly asks for first, by itself', () => {
    const w = show(['device', 'player', 'network'], ['network'])
    const lists = w.findAll('ul')
    expect(lists).toHaveLength(2)
    expect(lists[0].findAll('li')).toHaveLength(1)
    expect(lists[0].text()).toContain('Connect to servers')
    expect(lists[0].text()).toContain('New')
    expect(w.text()).toContain('It already can:')
    expect(lists[1].findAll('li')).toHaveLength(2)
  })
})
