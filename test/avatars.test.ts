import { describe, expect, it } from 'vitest'
import { avatarInitial, avatarUrl, MAX_AVATARS, parseAvatars, withAvatars } from '~/lib/avatars'
import { KEYS } from '~/lib/persist'

const tpl = (n: string) => `/user_avatar/forum.example/${n}/{size}/1_2.png`

describe('avatars', () => {
  it('fills the size into a forum path and puts the forum in front of it', () => {
    expect(avatarUrl(tpl('a'), 48)).toBe('https://discuss.eroscripts.com/user_avatar/forum.example/a/48/1_2.png')
  })

  it('keeps an https address as it is', () => {
    expect(avatarUrl('https://cdn.example/a/{size}.png', 24)).toBe('https://cdn.example/a/24.png')
  })

  it('shows no picture for anything that is not a path or an https address with a size', () => {
    for (const bad of [null, 42, '', '/no/size.png', 'javascript:alert({size})', 'data:image/png;{size}', '//evil.example/{size}.png', 'http://x.example/{size}.png'])
      expect(avatarUrl(bad, 48)).toBeNull()
  })

  it('reads a stored map without the entries that are not usable', () => {
    expect(parseAvatars({ 'a': tpl('a'), 'b': 5, 'c': '/x.png', '': tpl('z') })).toEqual({ a: tpl('a') })
    expect(parseAvatars([tpl('a')])).toEqual({})
    expect(parseAvatars('x')).toEqual({})
  })

  it('takes the users of a list answer in by lowercase username', () => {
    const next = withAvatars({}, [{ username: 'Aurora_X', avatar_template: tpl('aurora_x') }, { username: 'nobody' }, null])
    expect(next).toEqual({ aurora_x: tpl('aurora_x') })
  })

  it('returns the same object when nothing changed', () => {
    const map = { a: tpl('a') }
    expect(withAvatars(map, [{ username: 'a', avatar_template: tpl('a') }])).toBe(map)
    expect(withAvatars(map, undefined)).toBe(map)
  })

  it('replaces a changed picture and does not touch the map it was given', () => {
    const map = { a: tpl('a') }
    const next = withAvatars(map, [{ username: 'a', avatar_template: '/new/{size}.png' }])
    expect(next.a).toBe('/new/{size}.png')
    expect(map.a).toBe(tpl('a'))
  })

  it('keeps at most MAX_AVATARS names and drops the ones seen longest ago', () => {
    const many = Array.from({ length: MAX_AVATARS }, (_, i) => [`u${i}`, tpl(`u${i}`)])
    const full = Object.fromEntries(many)
    const next = withAvatars(full, [{ username: 'fresh', avatar_template: tpl('fresh') }])
    expect(Object.keys(next)).toHaveLength(MAX_AVATARS)
    expect(next.fresh).toBeDefined()
    expect(next.u0).toBeUndefined()
    expect(next.u1).toBeDefined()
  })

  it('picks the first letter or digit of a name for the stand-in', () => {
    expect(avatarInitial('_blue_fox')).toBe('B')
    expect(avatarInitial('9lives')).toBe('9')
    expect(avatarInitial('__')).toBe('?')
  })

  it('is listed as a storage key', () => {
    expect(KEYS.esAvatars.key).toBe('ph:eroscripts.avatars')
  })
})
