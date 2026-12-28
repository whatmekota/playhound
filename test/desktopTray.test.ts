import { describe, expect, it } from 'vitest'
import { trayStatus } from '~/composables/useDesktopTray'

const none = { running: 0, queued: 0, paused: 0, failed: 0, done: 0, progress: null, speed: 0, downloaded: 0 }

describe('the tray icon\'s download status', () => {
  it('says how running downloads go, what waits and what failed', () => {
    expect(trayStatus({ ...none, running: 2, progress: 0.456, speed: 8.4 * 1024 * 1024, queued: 1 })).toBe('2 downloading · 45% · 8.4 MB/s · 1 waiting')
    expect(trayStatus({ ...none, failed: 1 })).toBe('1 failed')
  })

  it('says nothing when nothing runs, waits or failed', () => {
    expect(trayStatus({ ...none, done: 3, paused: 1 })).toBe('')
  })
})
