import { describe, expect, it } from 'vitest'
import { ofsScriptName } from '~/composables/useOfsServer'

describe('ofsScriptName', () => {
  it('names scripts the way device players match them to axes', () => {
    expect(ofsScriptName('clip', 'L0')).toBe('clip.funscript')
    expect(ofsScriptName('clip', 'R0')).toBe('clip.twist.funscript')
    expect(ofsScriptName('clip', 'V0')).toBe('clip.vib.funscript')
    expect(ofsScriptName('clip', 'V1')).toBe('clip.vib2.funscript')
    expect(ofsScriptName('clip', 'L3')).toBe('clip.L3.funscript')
  })
})
