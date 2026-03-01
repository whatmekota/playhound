import { expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive } from 'vue'
import { startOfsServer } from '~/composables/useOfsServer'

const { send, seek, onCommand } = vi.hoisted(() => ({ send: vi.fn(), seek: vi.fn(), onCommand: vi.fn() }))
const player = reactive({ videoPath: 'Pulse.wav', videoKind: 'external', videoDuration: 32, playbackSpeed: 0.75, currentTime: 0, isPlaying: false })
const playback = reactive({ external: { owner: 'gallery' }, externalRate: 1, seek })
vi.mock('~/lib/browserApi', () => ({
  desktop: { ofs: {
    send,
    onState: vi.fn(),
    onCommand,
    start: async () => ({ on: true, extended: true, players: [], endpoint: 'fixture', error: '' }),
  } },
}))
vi.mock('~/composables/useTCode', () => ({ addAxisListener: vi.fn() }))
vi.mock('~/stores/playerStore', () => ({ usePlayerStore: () => player }))
vi.mock('~/stores/motionStore', () => ({ useMotionStore: () => ({ source: 'music' }) }))
vi.mock('~/stores/playbackStore', () => ({ usePlaybackStore: () => playback }))
vi.mock('~/stores/scriptStore', () => ({ useScriptStore: () => ({
  activeScripts: [{ channel: 'L0', parsed: { actions: [{ at: 0, pos: 0.12 }, { at: 420, pos: 0.91 }] } }],
}) }))

it('serves complete external scripts and their clock while Music is selected', async () => {
  const scope = effectScope()
  vi.useFakeTimers()
  try {
    scope.run(startOfsServer)
    await Promise.resolve()
    await nextTick()
    expect(send).toHaveBeenCalledWith({ op: 'script', name: 'Pulse.funscript', actions: [{ at: 0, pos: 12 }, { at: 420, pos: 91 }] })
    expect(send).toHaveBeenCalledWith({ op: 'duration', value: 32 })
    player.currentTime = 14
    player.isPlaying = true
    playback.externalRate = 1.5
    await nextTick()
    expect(send).toHaveBeenCalledWith({ op: 'time', value: 14 })
    expect(send).toHaveBeenCalledWith({ op: 'playing', value: true })
    expect(send).toHaveBeenCalledWith({ op: 'speed', value: 1.5 })
    onCommand.mock.calls[0][0]({ name: 'change_time', data: { time: 23 } })
    expect(seek).toHaveBeenCalledWith(23)
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'live' }))
  }
  finally {
    scope.stop()
    vi.useRealTimers()
  }
})
