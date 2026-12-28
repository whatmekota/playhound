import { describe, expect, it } from 'vitest'
import { failureText, linkFailure } from '../src/lib/linkFailure'

describe('why a link would not resolve', () => {
  it('tells a network or DNS problem from a dead link', () => {
    for (const m of [
      'getaddrinfo ENOTFOUND g.api.mega.co.nz',
      'fetch failed',
      'connect ECONNREFUSED 127.0.0.1:9',
      'read ECONNRESET',
      'socket hang up',
      'The video host did not answer within 90 seconds: it may be slow, or blocked on this network.',
      'Proxy refused g.api.mega.co.nz:443: HTTP 403',
      'unable to verify the first certificate',
      'The proxy answered 502',
    ])
      expect(linkFailure(m), m).toBe('unreachable')
  })

  it('keeps MEGA\'s own answers about the file as gone', () => {
    for (const m of [
      'This file is gone from MEGA: it was deleted, or the link is incomplete. Look for a newer link in the replies.',
      'This MEGA link has expired. Look for a newer link in the replies.',
      'MEGA took this file down.',
      'MEGA does not allow access to this file.',
      'The link\'s key does not open this file: the part after # is wrong or cut off.',
      'This MEGA link has no key (the part after #). Look for it in the post.',
      'Gofile: deleted or expired',
      'Pixeldrain: file not found',
      'Rule34Video: video removed',
    ])
      expect(linkFailure(m), m).toBe('gone')
  })

  it('counts a busy host or a used-up quota as for now, not gone', () => {
    expect(linkFailure('MEGA is busy right now. Try again in a minute.')).toBe('limited')
    expect(linkFailure('MEGA\'s free transfer limit for your connection is used up. Try again in a few hours, or use another link.')).toBe('limited')
    expect(linkFailure('Gofile is limiting visitors right now. Try again in a few minutes.')).toBe('limited')
  })

  it('leaves anything else as a plain failure', () => {
    expect(linkFailure('MEGA refused the link (error -1).')).toBe('error')
    expect(linkFailure('')).toBe('error')
    expect(linkFailure(undefined)).toBe('error')
  })

  it('says that an unreachable host is not a dead file', () => {
    expect(failureText('unreachable', 'MEGA', 'fetch failed')).toBe('MEGA could not be reached from here, so this says nothing about the file itself (fetch failed). Retry, or set up another route in Settings → Network.')
    expect(failureText('gone', 'MEGA', 'MEGA took this file down.')).toBe('MEGA took this file down.')
    expect(failureText('limited', 'Gofile', 'Gofile is limiting visitors right now')).toBe('Gofile is limiting visitors right now. The link itself looks fine.')
  })
})
