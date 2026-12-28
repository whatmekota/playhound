/**
 * The programs playhound keeps beside itself, and their updates: sing-box and
 * Xray-core (proxy profiles), Intiface Engine (toys) and yt-dlp (videos from
 * sites playhound has no reader for). For the update icon beside Settings
 * and Settings → Updates.
 *
 * Each one's newest version on GitHub is asked for when the page asks (Check
 * now), and by itself a minute after the proxy starts and then every six
 * hours, for those that are there. An update is only made on the user's
 * say-so: the program's own install, which checks what it downloads, puts it
 * in place of the old one, and starts it again where it was running.
 */

const CHECK_FIRST_MS = 60_000
const CHECK_EVERY_MS = 6 * 60 * 60_000

/**
 * Whether version `b` is newer than `a`, by their numbers in turn
 * ("1.12.3" < "1.13.0", "2026.12.20" < "2026.12.20.1"). Unknown: false.
 */
export function newerVersion(a, b) {
  const pa = String(a ?? '').match(/\d+/g)?.map(Number) ?? []
  const pb = String(b ?? '').match(/\d+/g)?.map(Number) ?? []
  if (!pa.length || !pb.length)
    return false
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y)
      return y > x
  }
  return false
}

/**
 * The programs: each one's module (status, latest, install) and how to
 * install it here (es-proxy passes routes.mjs's own for sing-box and Xray,
 * which start their profiles again after).
 */
export const TOOLS = [
  { id: 'singbox', label: 'sing-box', what: 'Runs proxy profiles: VLESS, VMess, Trojan, Shadowsocks…', load: () => import('./singbox.mjs') },
  { id: 'xray', label: 'Xray-core', what: 'Runs the proxy profiles only it can (XHTTP)', load: () => import('./xray.mjs') },
  { id: 'intiface', label: 'Intiface Engine', what: 'Connects your toys (Device → Built in)', load: () => import('./intiface.mjs') },
  { id: 'ytdlp', label: 'yt-dlp', what: 'Finds the videos on sites playhound has no reader of its own for', load: () => import('./ytdlp.mjs') },
]

export const internals = {
  tools: TOOLS,
  /** By id: install that one here, instead of its module's own install(). */
  installers: {},
  now: () => Date.now(),
}

/** @type {Map<string, { latest: string | null, url: string | null, checkedAt: number, error: string | null }>} */
const checks = new Map()
/** @type {Map<string, Promise<void>>} */
const installing = new Map()
/** @type {Map<string, string>} The last update that failed, by id. */
const errors = new Map()
let checking = null
let lastCheck = 0
let timer = null

/** How to install each program here (es-proxy). */
export function setToolInstallers(map) {
  internals.installers = { ...map }
}

async function moduleOf(t) {
  try {
    return await t.load()
  }
  catch {
    return null
  }
}

async function statusOf(mod) {
  try {
    return mod ? await mod.status() : null
  }
  catch (err) {
    return { installed: false, error: err?.message ?? String(err) }
  }
}

/**
 * Each program: whether it can run here, whether it is there and which
 * version, the newest on GitHub as last asked, whether that is an update,
 * and whether one is being installed (how far) or failed.
 */
export async function toolsState() {
  const tools = await Promise.all(internals.tools.map(async (t) => {
    const mod = await moduleOf(t)
    const st = await statusOf(mod)
    const c = checks.get(t.id)
    const version = st?.version ?? null
    return {
      id: t.id,
      label: t.label,
      what: t.what,
      supported: !!mod && st?.supported !== false,
      installed: !!st?.installed,
      /** False: one found on PATH is used, not playhound's own (an update installs playhound's own, which goes first). */
      own: st?.installed ? st.own !== false : null,
      version,
      latest: c?.latest ?? null,
      url: c?.url ?? null,
      checkedAt: c?.checkedAt ?? null,
      update: !!(st?.installed && version && c?.latest && newerVersion(version, c.latest)),
      installing: installing.has(t.id) || !!st?.installing,
      progress: st?.progress ?? null,
      error: errors.get(t.id) ?? c?.error ?? null,
    }
  }))
  return { tools, checking: !!checking, checkedAt: lastCheck || null }
}

/**
 * Ask GitHub for each program's newest version (`installedOnly`: only for
 * those that are there, as the checks in the background do). A check under
 * way is joined.
 */
export function checkTools({ installedOnly = false } = {}) {
  checking ??= (async () => {
    await Promise.all(internals.tools.map(async (t) => {
      const mod = await moduleOf(t)
      if (!mod?.latest)
        return
      if (installedOnly && !(await statusOf(mod))?.installed)
        return
      try {
        const l = await mod.latest()
        checks.set(t.id, { latest: l?.version || null, url: l?.url ?? null, checkedAt: internals.now(), error: null })
      }
      catch (err) {
        const was = checks.get(t.id)
        checks.set(t.id, { latest: was?.latest ?? null, url: was?.url ?? null, checkedAt: internals.now(), error: `Could not ask GitHub: ${err?.message ?? err}` })
      }
    }))
    lastCheck = internals.now()
  })().finally(() => {
    checking = null
  })
  return checking
}

/** Install a program's newest version (get it, or update it). One at a time for each; a second ask joins the first. */
export function updateTool(id) {
  const t = internals.tools.find(x => x.id === id)
  if (!t)
    return Promise.reject(Object.assign(new Error(`There is no program called "${id}"`), { code: 'no-tool' }))
  if (!installing.has(id)) {
    errors.delete(id)
    const job = (async () => {
      const install = internals.installers[id] ?? (await moduleOf(t))?.install
      if (!install)
        throw new Error(`${t.label} cannot be installed from this build`)
      await install()
      // What was installed is the newest there is, as of now.
      const st = await statusOf(await moduleOf(t))
      const c = checks.get(id)
      if (st?.version && (!c?.latest || newerVersion(c.latest, st.version)))
        checks.set(id, { latest: st.version, url: c?.url ?? null, checkedAt: internals.now(), error: null })
    })()
    installing.set(id, job)
    job.catch((err) => {
      errors.set(id, err?.message ?? String(err))
    }).finally(() => {
      installing.delete(id)
    })
  }
  return installing.get(id)
}

/** The checks in the background: a minute after the proxy starts, then every six hours, for the programs that are there. */
export function startToolChecks() {
  if (timer)
    return
  const run = () => void checkTools({ installedOnly: true }).catch(() => {})
  timer = setTimeout(function again() {
    run()
    timer = setTimeout(again, CHECK_EVERY_MS)
    timer.unref?.()
  }, CHECK_FIRST_MS)
  timer.unref?.()
}

/** The proxy is closing. */
export function stopToolChecks() {
  clearTimeout(timer)
  timer = null
}

/** For tests: nothing asked, nothing installing. */
export function resetTools() {
  stopToolChecks()
  checks.clear()
  errors.clear()
  installing.clear()
  checking = null
  lastCheck = 0
  internals.tools = TOOLS
  internals.installers = {}
}
