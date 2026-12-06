import { describe, expect, it } from 'vitest'
import { topicOfUrl } from '~/lib/eroscripts'

describe('eroScripts post links', () => {
  it('reads the post from the forum\'s link forms', () => {
    expect(topicOfUrl('https://discuss.eroscripts.com/t/aidenhet-black-swan/123456')).toEqual({ id: 123456, slug: 'aidenhet-black-swan' })
    expect(topicOfUrl('https://discuss.eroscripts.com/t/some-post/77/12')).toEqual({ id: 77, slug: 'some-post' })
    expect(topicOfUrl('https://discuss.eroscripts.com/t/77')).toEqual({ id: 77, slug: '' })
    expect(topicOfUrl('  https://discuss.eroscripts.com/t/x/9/?u=me  ')).toEqual({ id: 9, slug: 'x' })
  })
  it('turns down anything else', () => {
    for (const url of ['', 'not a url', 'https://example.com/t/x/1', 'https://discuss.eroscripts.com/u/someone', 'https://discuss.eroscripts.com/c/scripts/14', 'https://discuss.eroscripts.com.evil.example/t/x/1'])
      expect(topicOfUrl(url), url).toBeNull()
  })
})
