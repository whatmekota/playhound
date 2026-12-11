import { afterEach, describe, expect, it } from 'vitest'
import { LAYOUT_LINES, layoutLine, layoutLog, noteLayout, resetLayoutLog } from '~/lib/android/layoutLog'

afterEach(() => {
  resetLayoutLog()
  document.body.innerHTML = ''
})

describe('android layout log', () => {
  it('says where the shell sits, and logs only changes', () => {
    document.body.innerHTML = '<div id="app"><div class="ph-shell"></div></div>'
    const shell = document.querySelector('.ph-shell')!
    let top = 0
    shell.getBoundingClientRect = () => ({ top, height: 800, left: 0, right: 400, bottom: top + 800, width: 400, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    expect(layoutLine()).toContain('shell top 0 height 800')

    const at = new Date(2026, 11, 11, 20, 0, 0)
    noteLayout('start', window, at)
    noteLayout('touch', window, at)
    top = 38.4
    noteLayout('window resized', window, at)
    const log = layoutLog().split('\n')
    expect(log).toHaveLength(2)
    expect(log[1]).toMatch(/^20:00:00\.\d{3} window resized: .*shell top 38\.4/)
  })

  it('keeps the last lines', () => {
    for (let i = 0; i < LAYOUT_LINES + 10; i++) {
      document.body.innerHTML = `<div class="ph-shell" style="height:${i}px"></div>`
      const shell = document.querySelector('.ph-shell')!
      shell.getBoundingClientRect = () => ({ top: i, height: 1, left: 0, right: 0, bottom: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      noteLayout(`n${i}`)
    }
    const log = layoutLog().split('\n')
    expect(log).toHaveLength(LAYOUT_LINES)
    expect(log.at(-1)).toContain(`n${LAYOUT_LINES + 9}:`)
  })
})
