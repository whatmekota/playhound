import type { RouteOutcome, RoutePlanner } from './segmentedDownload'
import { defaultRoute } from './segmentedDownload'

/**
 * Which way a download's connections go (Downloads → Route): the routes the
 * local proxy offers (`GET /routes`: Direct and each proxy profile from
 * Settings → Network), picked per request with `?via=` on the video's address.
 *
 * - auto: one route for all the connections, kept for the whole download.
 *   The backend (server/downloads.mjs) races the routes for it when the
 *   download starts; the page, which downloads only where there is no
 *   backend, starts on Direct. It moves only when the route fails twice in a
 *   row, never on a speed reading.
 * - via:<id>: that route only.
 * - all: the connections spread over every route, so a download adds their
 *   speeds up; one that fails twice in a row is left out.
 *
 * Vue-free so it is unit tested directly.
 */

export type RouteMode = 'auto' | 'all' | `via:${string}`

export interface RouteInfo {
  id: string
  label: string
  /** Whether it worked when the proxy last tried it; null when it hasn't. Not used to choose. */
  ok?: boolean | null
}

/** Failures in a row that move the connections off a route. */
const MAX_FAILS = 2

const ROUTE_PICK = /^via:[\w-]{1,40}$/

/** A saved or sent route choice made sound: the old "default" and "fastest", and anything unknown, are auto. */
export function cleanRouteMode(v: unknown): RouteMode {
  return v === 'all' || (typeof v === 'string' && ROUTE_PICK.test(v)) ? v as RouteMode : 'auto'
}

/** The route a `via:<id>` choice names, or null for auto and all. */
export const pickedRoute = (mode: RouteMode | null | undefined): string | null => (mode?.startsWith('via:') ? mode.slice(4) : null)

/** One route for all, kept until it fails twice in a row; then the next, in order (Direct first). */
export function autoRoutes(routes: readonly RouteInfo[]): RoutePlanner {
  const list = routes.map((r, i) => ({ id: r.id, label: r.label, i, fails: 0, out: false }))
  list.sort((a, b) => Number(b.id === 'direct') - Number(a.id === 'direct') || a.i - b.i)
  let best = list[0]
  let left: string | null = null
  return {
    pick: () => best?.id ?? null,
    report(route, outcome: RouteOutcome) {
      if (!best || route !== best.id)
        return
      if (outcome.ok) {
        best.fails = 0
        return
      }
      if (++best.fails < MAX_FAILS || list.length < 2)
        return
      const old = best
      old.out = true
      const next = list.find(r => !r.out)
      if (next) {
        best = next
      }
      else {
        for (const r of list) {
          r.out = false
          r.fails = 0
        }
        best = list[(list.indexOf(old) + 1) % list.length]
      }
      best.fails = 0
      left = old.label
    },
    describe: () => (best ? (left ? `${best.label} (${left} stopped working)` : best.label) : null),
  }
}

/** That route for every connection, whatever happens. */
export function pinnedRoute(route: RouteInfo): RoutePlanner {
  return {
    pick: () => route.id,
    report: () => {},
    describe: () => `${route.label}, as chosen`,
  }
}

/** Every route at once, one connection each in turn. */
export function allRoutes(routes: readonly RouteInfo[]): RoutePlanner {
  const list = routes.map(r => ({ id: r.id, label: r.label, fails: 0, out: false }))
  const live = () => list.filter(r => !r.out)
  return {
    pick(thread) {
      const on = live()
      return (on.length ? on[thread % on.length] : list[0])?.id ?? null
    },
    report(route, outcome) {
      const s = list.find(r => r.id === route)
      if (!s)
        return
      if (outcome.ok) {
        s.fails = 0
        return
      }
      // Never every route out: the last one standing keeps being tried.
      if (++s.fails >= MAX_FAILS && list.some(r => r !== s && !r.out))
        s.out = true
    },
    describe() {
      const on = live()
      return on.length > 1 ? `Spread over ${on.map(r => r.label).join(', ')}` : on[0] ? `Only ${on[0].label} works` : null
    },
  }
}

/** The planner for a choice, over the routes the proxy offers; with fewer than two, the proxy's own choice. */
export function plannerFor(mode: RouteMode, routes: readonly RouteInfo[] | null): RoutePlanner {
  if (!routes || routes.length < 2)
    return defaultRoute
  if (mode === 'all')
    return allRoutes(routes)
  const id = pickedRoute(mode)
  const chosen = id ? routes.find(r => r.id === id) : null
  return chosen ? pinnedRoute(chosen) : autoRoutes(routes)
}

/** The choices for a route picker: automatic, each route offered (and a chosen one no longer offered), every route at once. */
export function routeChoices(routes: readonly RouteInfo[], current: RouteMode | null = null): { value: RouteMode, label: string }[] {
  const picked = pickedRoute(current)
  const gone = picked && !routes.some(r => r.id === picked) ? [{ value: current as RouteMode, label: `${picked} (not on now)` }] : []
  return [
    { value: 'auto', label: 'Automatic: the fastest when it starts' },
    ...routes.map(r => ({ value: `via:${r.id}` as RouteMode, label: `Only ${r.label}` })),
    ...gone,
    ...(routes.length > 1 ? [{ value: 'all' as RouteMode, label: 'Every route at once' }] : []),
  ]
}
