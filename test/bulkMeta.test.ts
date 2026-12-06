import type { VideoMeta } from '../src/lib/idb'
import { describe, expect, it } from 'vitest'
import { applyBulkEdit, bulkDraft, bulkEdit, editedLabels, fieldEdit } from '../src/lib/bulkMeta'

const metas: VideoMeta[] = [
  { artist: 'Night Studio', creator: 'Zed', date: '2024-10-05', rating: 4, notes: 'one', tags: ['pmv'] },
  { artist: 'night  studio ', creator: 'Croove', rating: 4, url: 'https://example.com/2' },
  { artist: 'Night Studio', creator: '', date: '', rating: 0 },
]

describe('bulkDraft', () => {
  it('takes the value the videos share, and marks the fields where they differ as mixed', () => {
    const d = bulkDraft(metas.slice(0, 2))
    // Spacing and case are not differences: these are one name, as the first video spells it.
    expect(d.artist).toEqual({ initial: 'Night Studio', mixed: false, value: 'Night Studio', cleared: false })
    expect(d.creator.mixed).toBe(true)
    expect(d.creator.value).toBeUndefined()
    expect(d.date.mixed).toBe(true)
    expect(d.rating).toMatchObject({ initial: 4, mixed: false })
  })

  it('counts empty text, no rating and a missing field as the same nothing', () => {
    const d = bulkDraft([{ creator: '', date: '  ', rating: 0 }, {}])
    expect(d.creator).toMatchObject({ initial: undefined, mixed: false })
    expect(d.date).toMatchObject({ initial: undefined, mixed: false })
    expect(d.rating).toMatchObject({ initial: undefined, mixed: false })
  })
})

describe('bulkEdit', () => {
  it('writes nothing when nothing was touched', () => {
    expect(bulkEdit(bulkDraft(metas))).toEqual({})
  })

  it('writes only the fields that changed', () => {
    const d = bulkDraft(metas)
    d.creator.value = 'HalfBaked'
    d.rating.value = 5
    expect(bulkEdit(d)).toEqual({ creator: 'HalfBaked', rating: 5 })
  })

  it('leaves a shared value alone when it is typed back the same', () => {
    const d = bulkDraft(metas.slice(0, 2))
    d.artist.value = '  Night  Studio'
    expect(fieldEdit('artist', d.artist)).toBeUndefined()
    // A new spelling is a change, so every video gets it.
    d.artist.value = 'night studio'
    expect(fieldEdit('artist', d.artist)).toBe('night studio')
  })

  it('clears a shared value emptied in the dialog', () => {
    const d = bulkDraft(metas.slice(0, 2))
    d.rating.value = 0
    d.artist.value = ''
    expect(bulkEdit(d)).toEqual({ artist: null, rating: null })
  })

  it('leaves an empty mixed field alone, unless it was cleared on purpose', () => {
    const d = bulkDraft(metas)
    expect(fieldEdit('creator', d.creator)).toBeUndefined()
    d.creator.value = ''
    expect(fieldEdit('creator', d.creator)).toBeUndefined()
    d.creator.cleared = true
    expect(fieldEdit('creator', d.creator)).toBeNull()
    // Typing after clearing sets it after all.
    d.creator.value = 'Zed'
    expect(fieldEdit('creator', d.creator)).toBe('Zed')
  })
})

describe('applyBulkEdit', () => {
  it('sets the changed fields and keeps everything else each video has', () => {
    const out = applyBulkEdit(metas[0], { creator: 'HalfBaked', rating: 5 })
    expect(out).toEqual({ ...metas[0], creator: 'HalfBaked', rating: 5 })
    expect(applyBulkEdit(metas[1], { creator: 'HalfBaked' })?.url).toBe('https://example.com/2')
  })

  it('says when a video already has it all', () => {
    expect(applyBulkEdit(metas[0], { creator: 'Zed', rating: 4 })).toBeNull()
    expect(applyBulkEdit(metas[2], { creator: null, date: null, rating: null })).toBeNull()
  })

  it('empties text to "" so the script\'s own value does not show through, and drops the rating', () => {
    const out = applyBulkEdit({ creator: 'From the script', date: '2024-01-01', rating: 3 }, { creator: null, date: null, rating: null })
    expect(out).toEqual({ creator: '', date: '' })
  })

  it('does not touch the source link, notes or tags', () => {
    const out = applyBulkEdit(metas[0], { artist: 'Someone' })!
    expect(out.notes).toBe('one')
    expect(out.tags).toEqual(['pmv'])
    expect(out).not.toBe(metas[0])
    expect(metas[0].artist).toBe('Night Studio')
  })
})

describe('editedLabels', () => {
  it('names the fields saved', () => {
    expect(editedLabels({ artist: 'x' })).toBe('Video by')
    expect(editedLabels({ artist: 'x', creator: null, rating: 2 })).toBe('Video by, Script by and Rating')
  })
})
