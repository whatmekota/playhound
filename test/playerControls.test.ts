import { describe, expect, it } from 'vitest'
import { DEFAULT_PREFS, DOCK_ITEMS, dockItems, dockRoomFreed, fitBar, nextSpeed, nextTempo, normalizePrefs, phoneItem, phoneSet, stripColumns, toggleDockItem, togglePhoneItem, togglePluginItem } from '~/lib/playerControls'

describe('player controls', () => {
  it('starts as before: the whole dock, Edge on the phone bar, nothing over the video', () => {
    const p = normalizePrefs(null)
    expect(dockItems(p)).toEqual(DOCK_ITEMS)
    expect(phoneSet(p)).toEqual({ bar: ['edge'], strip: [] })
    expect(p).toEqual(DEFAULT_PREFS)
  })

  it('turns a preset into your own when one control changes', () => {
    const p = toggleDockItem({ ...DEFAULT_PREFS, dock: { preset: 'simple', custom: [] } }, 'star')
    expect(p.dock.preset).toBe('custom')
    expect(p.dock.custom).not.toContain('star')
    expect(p.dock.custom).toContain('volume')
    expect(toggleDockItem(p, 'star').dock.custom[0]).toBe('star')
  })

  it('keeps the phone bar to two buttons, a pair taking both', () => {
    expect(fitBar(['edge', 'came', 'peak'])).toEqual(['edge', 'came'])
    expect(fitBar(['edge', 'seek'])).toEqual(['edge'])
    let p = togglePhoneItem(DEFAULT_PREFS, 'bar', 'came')
    expect(phoneSet(p).bar).toEqual(['edge', 'came'])
    p = togglePhoneItem(p, 'bar', 'seek')
    expect(phoneSet(p).bar).toEqual(['seek'])
    // The slider only goes on the strip.
    expect(togglePhoneItem(p, 'bar', 'intensitySlider')).toBe(p)
  })

  it('reads what is left of an old or hand-edited copy', () => {
    const p = normalizePrefs({ dock: { preset: 'gone', custom: ['star', 'nope'] }, phone: { preset: 'custom', custom: { bar: ['seek', 'came'], strip: ['loop', 'came', 'x'] }, side: 'up' }, plugins: { dock: ['phfx/toggle', 'phfx/toggle', 'no-slash', 7], strip: 'x' } })
    expect(p.dock).toEqual({ preset: 'everything', custom: ['star'] })
    expect(p.phone.custom).toEqual({ bar: ['seek'], strip: ['came', 'loop'] })
    expect(p.phone.side).toBe('right')
    expect(p.plugins).toEqual({ dock: ['phfx/toggle'], strip: [] })
  })

  it('keeps plugins\' buttons through a change of preset', () => {
    let p = togglePluginItem(DEFAULT_PREFS, 'strip', 'phboard/roll')
    p = toggleDockItem({ ...p, dock: { preset: 'simple', custom: [] } }, 'star')
    expect(p.plugins.strip).toEqual(['phboard/roll'])
    expect(togglePluginItem(p, 'strip', 'phboard/roll').plugins.strip).toEqual([])
  })

  it('stacks the strip in columns that fit the picture', () => {
    expect(stripColumns(['peak', 'finish', 'came'], 200)).toEqual([['peak', 'finish', 'came']])
    expect(stripColumns(['peak', 'finish', 'came'], 100)).toEqual([['peak', 'finish'], ['came']])
    // Too tall for any column: a column of its own, not an empty one.
    expect(stripColumns(['intensitySlider', 'peak'], 120)).toEqual([['intensitySlider'], ['peak']])
    // A plugin's command is one button.
    expect(stripColumns(['peak', 'phboard/roll'], 100)).toEqual([['peak', 'phboard/roll']])
  })

  it('steps the speed through 1×, 1.5×, 2×, ½×, ¾× and gives hidden controls\' room to the rest', () => {
    expect([1, 1.5, 2, 0.5, 0.75, 1.1].map(nextSpeed)).toEqual([1.5, 2, 0.5, 0.75, 1, 1])
    expect([nextTempo('as-is'), nextTempo('double'), nextTempo('half')]).toEqual(['double', 'half', 'as-is'])
    expect(dockRoomFreed(new Set(DOCK_ITEMS))).toBe(0)
    expect(dockRoomFreed(new Set(DOCK_ITEMS.filter(i => !['speed', 'tempo', 'loop', 'offset', 'vr'].includes(i))))).toBe(48 + 40 + 64 + 56 + 40 + 13)
  })
  it('has "Never use this clip" as one button: kept in a custom set, on the bar, and in the reel preset', () => {
    expect(phoneItem('reelBan')).toMatchObject({ slots: 1, height: 44 })
    const kept = normalizePrefs({ phone: { preset: 'custom', custom: { bar: ['reelBan', 'edge'], strip: ['reelBan', 'reel', 'nope'] } } })
    expect(kept.phone.custom.bar).toEqual(['reelBan', 'edge'])
    // The strip is in the catalogue's order: after the reel's pair.
    expect(kept.phone.custom.strip).toEqual(['reel', 'reelBan'])
    expect(fitBar(['reel', 'reelBan'])).toEqual(['reel'])
    const strip = (id: string) => phoneSet({ ...DEFAULT_PREFS, phone: { ...DEFAULT_PREFS.phone, preset: id } }).strip
    expect(strip('reel')).toEqual(['intensity', 'tempo', 'reel', 'reelBan'])
    expect(strip('everything')).toContain('reelBan')
    expect(strip('session')).not.toContain('reelBan')
  })
})
