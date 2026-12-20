import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { builtInIcon } from '~/plugins/builtInIcons'
import { addNewDefaults, COMMUNITY_SOURCES, DEFAULT_SOURCES, OFFICIAL_OWNER, originOf, readCommunityIndex, readStoreIndex, setCommunitySources, setTrustedOwners, trustOf } from '~/plugins/sources'
import { buildEntries } from '~/plugins/storeEntry'

describe('built-in icons for the official plugins', () => {
  const OFFICIAL = ['playmate', 'ph2gether', 'phbrowser', 'phthreads', 'phbeatbar', 'phvr', 'phstash']
  it('has one for each official plugin', () => {
    const icons = OFFICIAL.map(id => builtInIcon(id, true))
    for (const icon of icons)
      expect(icon).toMatch(/svg/)
    expect(new Set(icons).size).toBe(OFFICIAL.length)
  })
  it('gives none to a plugin that isn\'t official, even with an official id', () => {
    expect(builtInIcon('playmate', false)).toBeNull()
    expect(builtInIcon('something-else', true)).toBeNull()
    expect(builtInIcon('constructor', true)).toBeNull()
  })
  it('goes by the repository, not the id', () => {
    const entries = buildEntries(['whatmekota/playmate', 'someone/playmate'], {}, [])
    expect(entries.map(e => builtInIcon(e.id, e.trust === 'official'))).toEqual([builtInIcon('playmate', true), null])
  })
})

describe('plugin source trust', () => {
  it('marks the official owner\'s repositories, whatever the case', () => {
    expect(trustOf(`${OFFICIAL_OWNER}/playmate`)).toBe('official')
    expect(trustOf('WhatMeKota/ph2gether')).toBe('official')
  })
  it('leaves everyone else unmarked unless they are on the trusted list', () => {
    expect(trustOf('someone/plugin')).toBeNull()
    expect(trustOf('whatmekota-fan/plugin')).toBeNull()
  })
})

describe('official plugins joining the store list', () => {
  it('adds new ones to a list from before they were tracked, keeping playmate removed if it was', () => {
    const r = addNewDefaults([], null)
    expect(r.list).toEqual(DEFAULT_SOURCES.filter(s => s !== 'whatmekota/playmate'))
    expect(r.seen.sort()).toEqual([...DEFAULT_SOURCES].sort())
  })
  it('keeps what the user added, and never adds a default twice', () => {
    const r = addNewDefaults(['whatmekota/playmate', 'someone/thing', 'WhatMeKota/ph2gether'], null)
    expect(r.list).toEqual(['whatmekota/playmate', 'someone/thing', 'WhatMeKota/ph2gether', 'whatmekota/phbrowser', 'whatmekota/phthreads', 'whatmekota/phbeatbar', 'whatmekota/phstash', 'whatmekota/phvr', 'whatmekota/phpmv', 'whatmekota/phgacha', 'whatmekota/phsounds', 'whatmekota/phboard', 'whatmekota/phbridge', 'whatmekota/phtease'])
  })
  it('doesn\'t bring back one the user removed after it was offered', () => {
    const r = addNewDefaults(['whatmekota/playmate'], [...DEFAULT_SOURCES])
    expect(r.list).toEqual(['whatmekota/playmate'])
  })
})

describe('community plugins', () => {
  it('marks a listed community repository, whatever the case, and nothing else', () => {
    expect(trustOf(COMMUNITY_SOURCES[0])).toBe('community')
    expect(trustOf(COMMUNITY_SOURCES[0].toUpperCase())).toBe('community')
    expect(trustOf('someone/plugin')).toBeNull()
  })
  it('follows the list as last read, keeping the built-in ones', () => {
    setCommunitySources(['someone/plugin'])
    expect(trustOf('someone/plugin')).toBe('community')
    expect(trustOf(COMMUNITY_SOURCES[0])).toBe('community')
    setCommunitySources([])
    expect(trustOf('someone/plugin')).toBeNull()
  })
  it('reads the index, ignoring junk, duplicates and official repositories', () => {
    expect(readCommunityIndex({ plugins: [{ repo: 'a/b' }, { repo: 'https://github.com/c/d' }, { repo: 'A/B' }, { repo: 'nope' }, { repo: 'whatmekota/playmate' }, null, 7] })).toEqual(['a/b', 'c/d'])
    expect(readCommunityIndex(null)).toEqual([])
    expect(readCommunityIndex({ plugins: 'x' })).toEqual([])
  })
  it('reads official plugins and trusted authors from the index, and only whatmekota\'s repositories as official', () => {
    const index = readStoreIndex({
      plugins: [{ repo: 'a/b' }],
      official: [{ repo: 'whatmekota/phnew' }, { repo: 'someone/fake-official' }, { repo: 'WhatMeKota/phnew' }, 'whatmekota/x'],
      trusted: [{ owner: 'stnfnk' }, 'Alice-1', 'alice-1', 'whatmekota', 'bad name', { owner: '-x' }, 3],
    })
    expect(index).toEqual({ community: ['a/b'], official: ['whatmekota/phnew'], trusted: ['stnfnk', 'Alice-1'] })
    expect(readStoreIndex(null)).toEqual({ community: [], official: [], trusted: [] })
  })
  it('marks a trusted author\'s repositories once the index names them, and drops the mark when it no longer does', () => {
    expect(trustOf('stnfnk/neurojack-playhound')).toBe('community')
    setTrustedOwners(['STNFNK'])
    expect(trustOf('stnfnk/neurojack-playhound')).toBe('trusted')
    expect(trustOf('stnfnk/anything')).toBe('trusted')
    expect(trustOf('whatmekota/playmate')).toBe('official')
    setTrustedOwners([])
    expect(trustOf('stnfnk/anything')).toBeNull()
  })
  it('the repository\'s own list reads back', () => {
    const json = JSON.parse(readFileSync('store/community.json', 'utf8'))
    expect(readCommunityIndex(json)).toEqual(expect.arrayContaining(COMMUNITY_SOURCES))
  })
  it('joins the store list once, after the official ones, and stays removed', () => {
    const listed = [...DEFAULT_SOURCES, ...COMMUNITY_SOURCES]
    const first = addNewDefaults([...DEFAULT_SOURCES], [...DEFAULT_SOURCES], listed)
    expect(first.list).toEqual(listed)
    const removed = addNewDefaults([...DEFAULT_SOURCES], first.seen, listed)
    expect(removed.list).toEqual([...DEFAULT_SOURCES])
  })
  it('sorts entries into official, community and added by you', () => {
    const entries = buildEntries(['whatmekota/playmate', COMMUNITY_SOURCES[0], 'someone/thing'], {}, [])
    expect(entries.map(e => originOf(e.trust))).toEqual(['official', 'community', 'yours'])
  })
})
