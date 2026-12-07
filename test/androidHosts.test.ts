import { describe, expect, it, vi } from 'vitest'
import { resolveHere } from '~/lib/android/hosts'

// The host answers from here; nothing goes on the network.
const asked = vi.hoisted(() => [] as string[])
vi.mock('~/lib/android/net', () => ({
  cookiesOf: () => '',
  registerMega: () => 'mega-id',
  registerStream: () => 'https://stream.invalid/1',
  nativeFetch: async (url: string) => {
    asked.push(url)
    return new Response(JSON.stringify({ name: 'clip.mp4', size: 9 }), { headers: { 'content-type': 'application/json' } })
  },
}))

describe('pixeldrain on Android', () => {
  it('an API file link is the same file as its page', async () => {
    const r = await resolveHere('https://pixeldrain.com/api/file/abc')
    expect(r.items[0].title).toBe('clip.mp4')
    expect(asked).toEqual(['https://pixeldrain.com/api/file/abc/info'])
  })
})
