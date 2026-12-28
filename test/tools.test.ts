// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { checkTools, internals, newerVersion, resetTools, toolsState, updateTool } from '../server/tools.mjs'

afterEach(() => resetTools())

/** A program as tools.mjs sees one: its status, the newest on GitHub, and its install. */
function fake(version: string | null, latest: string, o: { fail?: string, failLatest?: string } = {}) {
  const st = { version, installs: 0 }
  return {
    st,
    mod: {
      status: async () => ({ supported: true, installed: !!st.version, version: st.version, own: true }),
      latest: async () => {
        if (o.failLatest)
          throw new Error(o.failLatest)
        return { version: latest, url: `https://github.com/x/releases/${latest}` }
      },
      install: async () => {
        st.installs++
        if (o.fail)
          throw new Error(o.fail)
        st.version = latest
      },
    },
  }
}

describe('updates of the programs playhound keeps', () => {
  it('compares versions by their numbers in turn', () => {
    expect(newerVersion('1.12.3', '1.13.0')).toBe(true)
    expect(newerVersion('1.13.0', '1.12.9')).toBe(false)
    expect(newerVersion('25.10.15', '25.10.15')).toBe(false)
    expect(newerVersion('2026.12.20', '2026.12.20.1')).toBe(true)
    expect(newerVersion('5.0.4', 'v5.0.10')).toBe(true)
    expect(newerVersion(null, '1.0.0')).toBe(false)
  })

  it('says which have an update after a check, updates one on request, and leaves those not there alone in the background', async () => {
    const sb = fake('1.12.3', '1.13.0')
    const xr = fake('25.10.15', '25.10.15')
    const ie = fake(null, '5.0.4')
    internals.tools = [
      { id: 'singbox', label: 'sing-box', what: '', load: async () => sb.mod },
      { id: 'xray', label: 'Xray-core', what: '', load: async () => xr.mod },
      { id: 'intiface', label: 'Intiface Engine', what: '', load: async () => ie.mod },
    ]
    let s = await toolsState()
    expect(s.tools.map((t: any) => t.update)).toEqual([false, false, false])

    // In the background: only what is there is asked about.
    await checkTools({ installedOnly: true })
    s = await toolsState()
    expect(s.tools.map((t: any) => [t.id, t.latest, t.update])).toEqual([['singbox', '1.13.0', true], ['xray', '25.10.15', false], ['intiface', null, false]])
    expect(s.checkedAt).toBeTypeOf('number')

    await updateTool('singbox')
    s = await toolsState()
    expect(sb.st.installs).toBe(1)
    expect(s.tools[0]).toMatchObject({ version: '1.13.0', latest: '1.13.0', update: false, installing: false, error: null })

    // Check now: every one, the one not installed too (so it can be got).
    await checkTools()
    expect((await toolsState()).tools[2]).toMatchObject({ installed: false, latest: '5.0.4', update: false })
  })

  it('keeps what failed to say, and uses the installer given for a program', async () => {
    const sb = fake('1.12.3', '1.13.0', { fail: 'The sing-box download came out the wrong size; try again' })
    const yt = fake('2026.1.1', '2026.2.1', { failLatest: 'GitHub answered 403' })
    let given = 0
    internals.tools = [
      { id: 'singbox', label: 'sing-box', what: '', load: async () => sb.mod },
      { id: 'ytdlp', label: 'yt-dlp', what: '', load: async () => yt.mod },
    ]
    internals.installers = { ytdlp: async () => { given++ } }
    await checkTools()
    expect((await toolsState()).tools[1].error).toBe('Could not ask GitHub: GitHub answered 403')
    await expect(updateTool('singbox')).rejects.toThrow(/wrong size/)
    expect((await toolsState()).tools[0].error).toMatch(/wrong size/)
    // An update that worked: what is there now counts as the newest, and the check's error goes.
    await updateTool('ytdlp')
    expect((await toolsState()).tools[1]).toMatchObject({ error: null, latest: '2026.1.1', update: false })
    expect(given).toBe(1)
    expect(yt.st.installs).toBe(0)
    await expect(updateTool('nope')).rejects.toThrow(/no program/)
  })
})
