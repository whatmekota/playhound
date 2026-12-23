<script setup lang="ts">
import type { SessionLog } from '~/lib/sessionLog'
import type { DayMark, DaySummary, LabelTime, MonthCell, SessionTrace } from '~/lib/sessionTrace'
import { useIntervalFn } from '@vueuse/core'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { liveTrace } from '~/composables/useSessionHistory'
import { toast } from '~/composables/useToast'
import { traceDb } from '~/lib/idb'
import { NOTE_MAX, sessionLength, toFirstFinish } from '~/lib/sessionLog'
import {
  compareSession,
  dayMarks,
  daySummaries,
  monthWeeks,
  normaliseTrace,
  shadeLevel,
  shadeScale,
  toysDuring,
  toyTime,
  traceFigures,
  traceUsage,
} from '~/lib/sessionTrace'
import { dayKey, formatDuration } from '~/lib/time'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { useStatsStore } from '~/stores/statsStore'
import SessionGraph from './SessionGraph.vue'

/**
 * Stats → History: a calendar of the days with sessions (darker for more
 * time, marks for the special ones), then a day's sessions, each as a graph
 * (SessionGraph) with its figures, what was on, how it stood against the
 * rest, and a note of the user's own. A finish that happened away from the
 * app can be added by hand, so the calendar keeps track of it too.
 */
defineOptions({ name: 'StatsHistory' })

const stats = useStatsStore()
/** On a phone the cards come nearly to the screen's edges, and the graph to the card's. */
const compact = useCompactLayout()
const library = useLibraryStore()
const playback = usePlaybackStore()

const now = ref(Date.now())
// Often while a session runs (its length and "running" follow), now and then otherwise (the day turning over).
useIntervalFn(() => (now.value = Date.now()), () => (stats.live ? 15_000 : 5 * 60_000))

const sessions = computed(() => stats.history.sessions)
const links = computed(() => stats.history.links ?? [])
const summaries = computed(() => daySummaries(stats.history))
const scale = computed(() => shadeScale(summaries.value.values()))

// ─── The month shown ─────────────────────────────────────────────────────────

/** Monday, unless the language says weeks start on Sunday. */
const weekStart = ((): 0 | 1 => {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }, weekInfo?: { firstDay: number } }
    const first = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay
    return first === 7 ? 0 : 1
  }
  catch {
    return 1
  }
})()
const weekdays = computed(() => {
  // 2024-01-07 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 7 + weekStart + i).toLocaleDateString(undefined, { weekday: 'short' }))
})

const lastSession = computed(() => sessions.value.at(-1) ?? null)
const startMonth = new Date(lastSession.value?.start ?? Date.now())
const shown = ref({ y: startMonth.getFullYear(), m: startMonth.getMonth() })
const firstMonth = computed(() => {
  const d = new Date(sessions.value[0]?.start ?? Date.now())
  return d.getFullYear() * 12 + d.getMonth()
})
const thisMonth = computed(() => {
  const d = new Date(now.value)
  return d.getFullYear() * 12 + d.getMonth()
})
const shownIndex = computed(() => shown.value.y * 12 + shown.value.m)
function moveMonth(by: number) {
  const i = Math.min(thisMonth.value, Math.max(Math.min(firstMonth.value, thisMonth.value), shownIndex.value + by))
  shown.value = { y: Math.floor(i / 12), m: i % 12 }
}
const monthTitle = computed(() => new Date(shown.value.y, shown.value.m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))
/** Always six rows, the last ones empty in a short month, so the card keeps its height from month to month. */
const weeks = computed(() => {
  const w = monthWeeks(shown.value.y, shown.value.m, weekStart)
  while (w.length < 6)
    w.push(Array.from({ length: 7 }, () => null))
  return w
})

const monthSums = computed(() => weeks.value.flat().filter((c): c is MonthCell => !!c).map(c => summaries.value.get(c.key)).filter(d => !!d))
const monthLongest = computed(() => Math.max(0, ...monthSums.value.map(d => d.longest)))
const monthTotals = computed(() => monthSums.value.reduce((a, d) => ({
  sessions: a.sessions + d.sessions,
  ms: a.ms + d.ms,
  finishes: a.finishes + d.finishes,
  edges: a.edges + d.edges,
  days: a.days + 1,
}), { sessions: 0, ms: 0, finishes: 0, edges: 0, days: 0 }))
const longestDay = computed(() => monthSums.value.find(d => d.longest === monthLongest.value && d.longest > 0) ?? null)

const MARKS: Record<DayMark, { icon: string, label: string, cls: string }> = {
  double: { icon: 'i-carbon-star-filled', label: 'Two finishes or more in one session', cls: 'text-warn' },
  toys: { icon: 'i-carbon-plug-filled', label: 'Several toys connected', cls: 'text-info' },
  edges: { icon: 'i-carbon-flash-filled', label: 'Five edges or more in one session', cls: 'text-warn' },
  best: { icon: 'i-carbon-trophy-filled', label: 'The month\'s longest session', cls: 'text-ok' },
}
const SHADE = [0, 0.24, 0.45, 0.68, 0.95]

/** A day in words: its sessions and time, its finishes (and how many were added by hand), a note. */
function dayText(d: DaySummary): string {
  const parts: string[] = []
  if (d.sessions)
    parts.push(`${d.sessions} ${d.sessions === 1 ? 'session' : 'sessions'}, ${formatDuration(d.ms)}`)
  if (d.finishes)
    parts.push(`${d.finishes} ${d.finishes === 1 ? 'finish' : 'finishes'}${d.manual ? ` (${d.manual === d.finishes ? 'added by hand' : `${d.manual} added by hand`})` : ''}`)
  if (d.notes)
    parts.push(d.notes === 1 ? 'a note' : `${d.notes} notes`)
  return parts.join(', ')
}

interface Cell { cell: MonthCell, level: number, marks: DayMark[], label: string, future: boolean, note: boolean }
const cells = computed(() => weeks.value.map(w => w.map((c): Cell | null => {
  if (!c)
    return null
  const d = summaries.value.get(c.key)
  const marks = d ? dayMarks(d, monthLongest.value) : []
  const date = new Date(c.ts).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  const label = d ? `${date}: ${dayText(d)}${marks.length ? `. ${marks.map(m => MARKS[m].label).join('. ')}` : ''}` : `${date}: nothing`
  // A day with a session is never blank, even one with only edges in it.
  return { cell: c, level: d ? Math.max(1, shadeLevel(d.ms, scale.value)) : 0, marks, label, future: c.ts > now.value, note: !!d?.notes }
})))

// ─── The day picked ──────────────────────────────────────────────────────────

const selectedDay = ref<string | null>(lastSession.value ? dayKey(lastSession.value.start) : null)
const selectedStart = ref<number | null>(null)
const todayKey = computed(() => dayKey(now.value))

/** A day the user picked themselves, rather than the latest one shown to start with: a finish added by hand goes on it. */
const dayPicked = ref(false)
function pickDay(c: Cell) {
  if (!summaries.value.has(c.cell.key))
    return
  selectedDay.value = c.cell.key
  selectedStart.value = null
  dayPicked.value = true
}

const daySessions = computed(() => (selectedDay.value ? sessions.value.filter(s => dayKey(s.start) === selectedDay.value) : []))
const session = computed<SessionLog | null>(() =>
  daySessions.value.find(s => s.start === selectedStart.value) ?? daySessions.value.at(-1) ?? null)
const dayTitle = computed(() => selectedDay.value
  ? new Date(daySessions.value[0]?.start ?? now.value).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  : '')
const daySum = computed(() => (selectedDay.value ? summaries.value.get(selectedDay.value) ?? null : null))
const dayToys = computed(() => {
  if (!selectedDay.value || !daySessions.value.length)
    return null
  const d = new Date(daySessions.value[0].start)
  const from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return toyTime(links.value, from, from + 86_400_000)
})

// ─── The session picked ──────────────────────────────────────────────────────

const trace = shallowRef<SessionTrace | null>(null)
/** Where the trace stands, so the graph can tell "being read" and "couldn't be read" from "never recorded". */
const traceState = ref<'loading' | 'ready' | 'none' | 'error'>('none')
let loadSeq = 0
watch([() => session.value?.start, liveTrace], async ([start]) => {
  const seq = ++loadSeq
  if (start === undefined) {
    trace.value = null
    traceState.value = 'none'
    return
  }
  const live = liveTrace.value
  if (live && live.start === start) {
    // A new object each sample, so the graph follows: the columns themselves are shared.
    trace.value = { ...live }
    traceState.value = 'ready'
    return
  }
  if (trace.value?.start === start)
    return
  trace.value = null
  traceState.value = 'loading'
  let failed = false
  const raw = await traceDb.get(start).catch(() => {
    failed = true
    return null
  })
  if (seq !== loadSeq)
    return
  const got = normaliseTrace(raw)
  trace.value = got
  traceState.value = got ? 'ready' : failed ? 'error' : 'none'
}, { immediate: true })

const running = computed(() => !!session.value && stats.sessionStartedAt(now.value) === session.value.start)
const figures = computed(() => traceFigures(trace.value))
const usage = computed(() => traceUsage(trace.value))
const compare = computed(() => (session.value ? compareSession(session.value, sessions.value) : []))
const sessionToys = computed(() => (session.value ? toysDuring(links.value, session.value.start, session.value.end) : []))

const clock = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

interface PlayedVideo { name: string, ms: number }
const videos = computed<PlayedVideo[]>(() => {
  const s = session.value
  if (!s)
    return []
  const by = new Map<string, number>()
  for (const p of s.plays)
    by.set(p.video, (by.get(p.video) ?? 0) + p.ms)
  return [...by].map(([name, ms]) => ({ name, ms })).sort((a, b) => b.ms - a.ms)
})

interface Figure { label: string, value: string, hint?: string, tone?: 'fg' | 'accent' | 'danger' | 'info' | 'warn' }
const TONE = { fg: 'text-fg', accent: 'text-accent-300', danger: 'text-danger', info: 'text-info', warn: 'text-warn' } as const
const tiles = computed<Figure[]>(() => {
  const s = session.value
  if (!s)
    return []
  const out: Figure[] = [
    { label: 'Length', value: formatDuration(sessionLength(s)), hint: `${clock(s.start)} – ${running.value ? 'now' : clock(s.end)}`, tone: 'accent' },
    { label: 'Edges', value: String(s.edges.length), tone: s.edges.length ? 'warn' : undefined },
    { label: 'Finishes', value: String(s.finishes.length), tone: s.finishes.length ? 'danger' : undefined },
  ]
  const first = toFirstFinish(s)
  if (first !== null)
    out.push({ label: 'First finish', value: formatDuration(first), hint: 'into the session' })
  const f = figures.value
  const hMin = f.minBpm ?? s.heart?.min
  const hMean = f.meanBpm ?? s.heart?.mean
  const hMax = f.maxBpm ?? s.heart?.max
  if (hMax)
    out.push({ label: 'Heart rate', value: `${Math.round(hMean ?? hMax)} bpm`, hint: `${hMin}–${hMax}, average ${Math.round(hMean ?? hMax)}`, tone: 'danger' })
  if (f.meanSpm !== null)
    out.push({ label: 'Pace', value: `${f.meanSpm}/min`, hint: `strokes a minute, up to ${f.peakSpm}` })
  if (f.meanKnob !== null)
    out.push({ label: 'Intensity', value: `${f.meanKnob}%`, hint: `average, highest ${f.maxKnob}%`, tone: 'info' })
  const u = usage.value
  if (u.vibeMean !== null)
    out.push({ label: 'Vibration', value: `${u.vibeMean}%`, hint: `average, highest ${u.vibePeak}%`, tone: 'accent' })
  if (sessionToys.value.length)
    out.push({ label: sessionToys.value.length === 1 ? 'Toy' : 'Toys', value: String(sessionToys.value.length), hint: sessionToys.value.join(', ') })
  return out
})

// ─── What was on ─────────────────────────────────────────────────────────────

interface UsageRow { label: string, items: { text: string, sub?: string }[] }
/** Each label with how long it was on. */
const timed = (list: LabelTime[]) => list.map(x => ({ text: x.label, sub: formatDuration(x.sec * 1000) }))
const usageRows = computed<UsageRow[]>(() => {
  const u = usage.value
  const rows: UsageRow[] = []
  if (u.act.length)
    rows.push({ label: 'Driven by', items: timed(u.act) })
  if (u.fx.length)
    rows.push({ label: 'Effects', items: timed(u.fx) })
  if (u.mod.length)
    rows.push({ label: 'Modifiers', items: timed(u.mod) })
  if (u.steer.length)
    rows.push({ label: 'Heart rate', items: timed(u.steer) })
  if (u.vmode.length)
    rows.push({ label: 'Vibration', items: timed(u.vmode) })
  if (u.rules.length)
    rows.push({ label: 'Rules fired', items: u.rules.map(r => ({ text: r.name, sub: r.count > 1 ? `×${r.count}` : undefined })) })
  return rows
})

const libraryByName = computed(() => new Map(library.videos.map(v => [v.name, v])))
const entryFor = (name: string) => libraryByName.value.get(name) ?? null
const thumb = (name: string) => entryFor(name)?.thumbnailUrl ?? null
const canPlay = (name: string) => !!entryFor(name)
function play(name: string, at = 0) {
  const e = entryFor(name)
  if (!e)
    return
  if (at > 1)
    void playback.playAt(e, at)
  else
    void playback.play(e)
}
const stripExt = (n: string) => n.replace(/\.[^.]+$/, '')

// ─── A note ──────────────────────────────────────────────────────────────────

const noteDraft = ref('')
let noteFor: number | null = null
let noteTimer: ReturnType<typeof setTimeout> | undefined
/** Written a moment after typing stops, on leaving the field, and before another session shows. */
function saveNote() {
  clearTimeout(noteTimer)
  noteTimer = undefined
  if (noteFor === null)
    return
  const s = sessions.value.find(x => x.start === noteFor)
  if (s && (s.note ?? '') !== noteDraft.value)
    stats.setNote(noteFor, noteDraft.value)
}
function noteTyped() {
  clearTimeout(noteTimer)
  noteTimer = setTimeout(saveNote, 600)
}
watch(() => session.value?.start, (start) => {
  saveNote()
  noteFor = start ?? null
  noteDraft.value = session.value?.note ?? ''
}, { immediate: true })
onBeforeUnmount(saveNote)
const hasNote = (s: SessionLog) => !!s.note?.trim()

// ─── Finishes added by hand ──────────────────────────────────────────────────

const manualFinishes = computed(() => session.value?.finishes.filter(f => f.manual) ?? [])
const addOpen = ref(false)
const addDate = ref('')
const addTime = ref('')
const pad2 = (n: number) => String(n).padStart(2, '0')
/**
 * Now, or this time of day on the day shown (when that is not today) if the
 * user picked it or asked from its card, to start from.
 */
function openAdd(onDayShown = false) {
  const d = new Date(now.value)
  addDate.value = (dayPicked.value || onDayShown) && selectedDay.value && selectedDay.value < todayKey.value ? selectedDay.value : dayKey(d.getTime())
  addTime.value = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  addOpen.value = true
}
const addTs = computed(() => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(addDate.value)
  const t = /^(\d{1,2}):(\d{2})/.exec(addTime.value)
  if (!m || !t)
    return null
  const ts = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(t[1]), Number(t[2])).getTime()
  return Number.isFinite(ts) ? ts : null
})
const addProblem = computed(() => {
  if (addTs.value === null)
    return 'Pick a day and a time.'
  if (addTs.value > Date.now() + 60_000)
    return 'That hasn\'t happened yet.'
  return null
})
function addFinish() {
  const ts = addTs.value
  if (ts === null || addProblem.value)
    return
  const s = stats.addManualFinish(ts)
  addOpen.value = false
  selectedDay.value = dayKey(s.start)
  selectedStart.value = s.start
  const d = new Date(s.start)
  shown.value = { y: d.getFullYear(), m: d.getMonth() }
  toast('Finish added', {
    detail: new Date(ts).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    icon: 'i-carbon-rain-drop',
    key: 'finish-added',
  })
}
function removeManual(ts: number) {
  const s = session.value
  stats.removeManualFinish(ts)
  // Its session went with it: show the day's last one, or the last day.
  if (s && !sessions.value.includes(s)) {
    selectedStart.value = null
    if (!daySessions.value.length) {
      const last = sessions.value.at(-1)
      selectedDay.value = last ? dayKey(last.start) : null
    }
  }
}

// ─── Deleting one ────────────────────────────────────────────────────────────

const confirmDelete = ref(false)
function deleteSession() {
  const s = session.value
  confirmDelete.value = false
  if (!s || !stats.deleteSession(s.start))
    return
  selectedStart.value = null
  if (!daySessions.value.length) {
    const last = sessions.value.at(-1)
    selectedDay.value = last ? dayKey(last.start) : null
  }
}
</script>

<template>
  <UiEmpty
    v-if="!sessions.length"
    size="lg"
    icon="i-carbon-calendar"
    title="No sessions yet"
    description="Each session shows up here on its day: heart rate and intensity over time, its edges and finishes, and what played."
    class="mt-[18vh]"
  >
    <UiButton variant="ghost" size="sm" icon="i-carbon-add" @click="openAdd()">
      Add a finish
    </UiButton>
  </UiEmpty>
  <div v-else class="flex flex-col gap-4" :class="compact ? '-mx-4 gap-3' : ''">
    <!-- The month -->
    <section class="card flex flex-col gap-5 md:flex-row" :class="compact ? 'p-3' : 'p-4'" aria-labelledby="hist-month">
      <div class="flex flex-col gap-3 w-full md:max-w-[360px]">
        <div class="flex gap-2 items-center">
          <UiIconButton icon="i-carbon-chevron-left" label="Month before" size="sm" :disabled="shownIndex <= Math.min(firstMonth, thisMonth)" @click="moveMonth(-1)" />
          <h2 id="hist-month" class="text-[14px] text-fg font-semibold text-center flex-1 capitalize">
            {{ monthTitle }}
          </h2>
          <UiIconButton icon="i-carbon-chevron-right" label="Month after" size="sm" :disabled="shownIndex >= thisMonth" @click="moveMonth(1)" />
        </div>
        <!-- A new month fades in where the last one was -->
        <div :key="`${shown.y}-${shown.m}`" class="gap-1.5 grid grid-cols-7 animate-fade-in" :aria-label="monthTitle">
          <span v-for="w in weekdays" :key="w" class="text-[10.5px] text-fg-faint text-center" aria-hidden="true">{{ w }}</span>
          <template v-for="(week, wi) in cells" :key="wi">
            <template v-for="(c, di) in week" :key="`${wi}-${di}`">
              <span v-if="!c" class="aspect-square" aria-hidden="true" />
              <button
                v-else
                v-tip="c.label"
                type="button"
                class="day-cell border rounded-[var(--radius-sm)] aspect-square transition-transform relative overflow-hidden duration-150"
                :class="[
                  c.level ? 'border-transparent cursor-pointer hover:scale-105' : 'border-edge cursor-default',
                  c.future ? 'opacity-35' : '',
                  selectedDay === c.cell.key ? 'ring-2 ring-accent' : '',
                  c.marks.length ? 'day-special' : '',
                ]"
                :style="c.marks.length ? { '--sheen-delay': `${((wi * 7 + di) % 9) * 0.45}s` } : undefined"
                :aria-label="c.label"
                :aria-pressed="selectedDay === c.cell.key"
                :disabled="!c.level"
                @click="pickDay(c)"
              >
                <span v-if="c.level" class="bg-accent inset-0 absolute" :style="{ opacity: SHADE[c.level] }" />
                <span
                  class="text-[10.5px] leading-none num left-1 top-1 absolute"
                  :class="[c.level >= 3 ? 'text-accent-contrast' : c.cell.key === todayKey ? 'text-accent font-bold' : 'text-fg-muted', c.cell.key === todayKey ? 'underline underline-offset-2' : '']"
                >{{ c.cell.day }}</span>
                <span v-if="c.note" class="i-carbon-notebook text-[9px] right-0.5 top-0.5 absolute" :class="c.level >= 3 ? 'text-accent-contrast' : 'text-fg-muted'" />
                <span v-if="c.marks.length" class="flex gap-px bottom-0.5 right-0.5 absolute">
                  <span v-for="m in c.marks" :key="m" class="text-[10px]" :class="[MARKS[m].icon, c.level >= 3 ? 'text-accent-contrast' : `${MARKS[m].cls} drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]`]" />
                </span>
              </button>
            </template>
          </template>
        </div>
        <div class="text-[11px] text-fg-faint flex gap-1.5 items-center justify-end">
          Less
          <span v-for="lv in [0, 1, 2, 3, 4]" :key="lv" class="border border-edge rounded-[3px] h-3 w-3 relative overflow-hidden">
            <span v-if="lv" class="bg-accent inset-0 absolute" :style="{ opacity: SHADE[lv] }" />
          </span>
          More
        </div>
      </div>

      <div class="flex flex-1 flex-col gap-3 min-w-0">
        <div class="gap-3 grid grid-cols-2 lg:grid-cols-4 md:grid-cols-2 sm:grid-cols-4">
          <UiStat label="Sessions" :value="monthTotals.sessions" :hint="`on ${monthTotals.days} ${monthTotals.days === 1 ? 'day' : 'days'}`" />
          <UiStat label="Time" :value="formatDuration(monthTotals.ms)" tone="accent" />
          <UiStat label="Finishes" :value="monthTotals.finishes" />
          <UiStat label="Edges" :value="monthTotals.edges" />
        </div>
        <p v-if="longestDay" class="text-[12.5px] text-fg-muted">
          Longest session this month: <span class="text-fg num">{{ formatDuration(longestDay.longest) }}</span>, on
          <button type="button" class="text-accent hover:underline" @click="selectedDay = longestDay.key; selectedStart = null; dayPicked = true">
            {{ new Date(`${longestDay.key}T12:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) }}
          </button>.
        </p>
        <ul class="text-[12px] text-fg-muted gap-x-4 gap-y-1.5 grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))]">
          <li v-for="(m, k) in MARKS" :key="k" class="flex gap-2 items-center">
            <span class="text-[13px] shrink-0" :class="[m.icon, m.cls]" />{{ m.label }}
          </li>
          <li class="flex gap-2 items-center">
            <span class="i-carbon-notebook text-[13px] text-fg-muted shrink-0" />A note
          </li>
        </ul>
        <div class="mt-auto flex flex-wrap gap-x-3 gap-y-2 items-end justify-between">
          <p class="hint flex-1 min-w-[200px]">
            A day is darker the more time it had against your other days. Pick one to see its sessions.
          </p>
          <UiButton v-tip="'For one away from the app, so the calendar keeps track'" variant="ghost" size="sm" icon="i-carbon-add" @click="openAdd()">
            Add a finish
          </UiButton>
        </div>
      </div>
    </section>

    <!-- The day -->
    <section v-if="session" class="card flex flex-col gap-4" :class="compact ? 'p-3' : 'p-4'" aria-labelledby="hist-day">
      <header class="flex flex-wrap gap-x-4 gap-y-2 items-start">
        <div class="flex-1 min-w-0">
          <h2 id="hist-day" class="text-[14px] text-fg font-semibold">
            {{ dayTitle }}
          </h2>
          <p v-if="daySum" class="hint">
            <template v-if="daySum.sessions">
              {{ daySum.sessions }} {{ daySum.sessions === 1 ? 'session' : 'sessions' }} · {{ formatDuration(daySum.ms) }}
            </template>
            <template v-else>
              {{ daySum.finishes === 1 ? 'A finish' : `${daySum.finishes} finishes` }} added by hand
            </template>
            <template v-if="dayToys">
              · a toy connected for {{ formatDuration(dayToys.ms) }} ({{ clock(dayToys.first) }} – {{ clock(dayToys.last) }})
            </template>
          </p>
        </div>
        <div v-if="daySessions.length > 1" class="flex flex-wrap gap-1.5" role="tablist" aria-label="Sessions that day">
          <button
            v-for="s in daySessions"
            :key="s.start"
            type="button"
            role="tab"
            :aria-selected="session.start === s.start"
            class="text-[12px] px-2.5 py-1 border rounded-full transition-colors"
            :class="session.start === s.start ? 'border-accent bg-accent-soft text-fg' : 'border-edge text-fg-muted hover:text-fg'"
            @click="selectedStart = s.start"
          >
            <template v-if="s.manual">
              By hand <span class="text-fg-faint num">· {{ clock(s.start) }}</span>
            </template>
            <template v-else>
              Session {{ daySessions.filter(x => !x.manual).indexOf(s) + 1 }} <span class="text-fg-faint num">· {{ clock(s.start) }} · {{ formatDuration(sessionLength(s)) }}</span>
            </template>
            <span v-if="hasNote(s)" class="i-carbon-notebook text-[11px] text-fg-muted ml-1 align-[-1px] inline-block" role="img" aria-label="Has a note" />
          </button>
        </div>
        <UiBadge v-if="running" tone="ok" dot pulse>
          Still going
        </UiBadge>
      </header>

      <!-- Only finishes added by hand: nothing ran here to draw -->
      <div v-if="session.manual" class="px-3 py-3 well flex gap-3 items-start">
        <span class="i-carbon-rain-drop text-[18px] text-danger mt-0.5 shrink-0" />
        <p class="text-[13px] text-fg-muted leading-relaxed">
          {{ session.finishes.length === 1 ? 'A finish' : `${session.finishes.length} finishes` }} you added by hand, away from playhound. They count on the calendar and in the day's figures; there is no graph, as nothing played here.
        </p>
      </div>
      <div v-else :class="compact ? '-mx-2' : ''">
        <SessionGraph :session="session" :trace="trace" :state="running && !trace?.t.length ? 'loading' : traceState" :thumb="thumb" :can-play="canPlay" @play="play" />
      </div>

      <div v-if="!session.manual" class="gap-2.5 grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))]">
        <div v-for="t in tiles" :key="t.label" class="px-3 py-2.5 well flex flex-col gap-0.5 min-w-0">
          <span class="text-[18px] tracking-[-0.02em] font-semibold num truncate" :class="TONE[t.tone ?? 'fg']">{{ t.value }}</span>
          <span class="eyebrow truncate">{{ t.label }}</span>
          <span v-if="t.hint" v-tip="t.hint.length > 24 ? t.hint : undefined" class="text-[11px] text-fg-faint truncate">{{ t.hint }}</span>
        </div>
      </div>

      <div v-if="usageRows.length" class="flex flex-col gap-1.5">
        <h3 class="text-[13px] text-fg font-semibold">
          What was on
        </h3>
        <dl class="text-[12.5px] gap-x-3 gap-y-2 grid grid-cols-[auto_minmax(0,1fr)] items-baseline">
          <template v-for="row in usageRows" :key="row.label">
            <dt class="text-fg-muted whitespace-nowrap">
              {{ row.label }}
            </dt>
            <dd class="flex flex-wrap gap-1.5 min-w-0">
              <span v-for="it in row.items" :key="it.text" class="px-2 py-0.5 border border-edge rounded-full bg-fg/3 max-w-full truncate">
                <span class="text-fg">{{ it.text }}</span><span v-if="it.sub" class="text-fg-faint num"> · {{ it.sub }}</span>
              </span>
            </dd>
          </template>
        </dl>
      </div>

      <div v-if="manualFinishes.length" class="flex flex-col gap-1">
        <h3 class="text-[13px] text-fg font-semibold">
          Finishes added by hand
        </h3>
        <ul class="flex flex-col">
          <li v-for="f in manualFinishes" :key="f.ts" class="px-1.5 rounded-[var(--radius-md)] hoverable flex gap-3 h-9 items-center">
            <span class="i-carbon-rain-drop text-[14px] text-danger shrink-0" />
            <span class="text-[12.5px] text-fg num flex-1">{{ clock(f.ts) }}</span>
            <UiIconButton icon="i-carbon-trash-can" :label="`Take back the finish at ${clock(f.ts)}`" size="xs" @click="removeManual(f.ts)" />
          </li>
        </ul>
      </div>

      <label class="flex flex-col gap-1">
        <span class="text-[13px] text-fg font-semibold flex gap-2 items-baseline">
          Notes
          <span v-if="noteDraft.length > NOTE_MAX - 200" class="text-[11px] text-fg-faint font-normal num">{{ noteDraft.length }} / {{ NOTE_MAX }}</span>
        </span>
        <textarea
          v-model="noteDraft"
          rows="2"
          :maxlength="NOTE_MAX"
          class="text-[12.5px] text-fg leading-relaxed px-2.5 py-2 outline-none border border-edge-strong rounded-[var(--radius-sm)] bg-surface-900 min-h-[60px] resize-y transition-[border-color,box-shadow] placeholder:text-fg-faint focus:border-accent/70 focus:ring-3 focus:ring-accent-soft"
          placeholder="How it went, what to try next time… Only you see this."
          @input="noteTyped"
          @blur="saveNote"
        />
      </label>

      <div v-if="compare.length" class="flex flex-col gap-1.5">
        <h3 class="text-[13px] text-fg font-semibold">
          Against your other sessions
        </h3>
        <ul class="text-[13px] text-fg leading-relaxed pl-4 list-disc">
          <li v-for="c in compare" :key="c">
            {{ c }}
          </li>
        </ul>
      </div>

      <div v-if="videos.length" class="flex flex-col gap-1">
        <h3 class="text-[13px] text-fg font-semibold">
          What played
        </h3>
        <ul class="flex flex-col">
          <li v-for="v in videos" :key="v.name" class="group px-1.5 rounded-[var(--radius-md)] hoverable flex gap-3 h-10 items-center">
            <div class="rounded-[var(--radius-sm)] bg-surface-800 shrink-0 h-7 w-12 relative overflow-hidden">
              <img v-if="thumb(v.name)" :src="thumb(v.name)!" alt="" class="h-full w-full object-cover" loading="lazy">
              <span v-else class="i-carbon-video text-[12px] text-fg-faint left-1/2 top-1/2 absolute -translate-x-1/2 -translate-y-1/2" />
            </div>
            <span v-tip="v.name" class="text-[12.5px] text-fg flex-1 truncate">{{ stripExt(v.name) }}</span>
            <span class="text-[12px] text-fg-muted num shrink-0">{{ formatDuration(v.ms) }}</span>
            <UiIconButton
              v-if="canPlay(v.name)"
              icon="i-carbon-play-filled-alt"
              :label="`Play ${stripExt(v.name)}`"
              size="xs"
              class="reveal"
              @click="play(v.name)"
            />
          </li>
        </ul>
      </div>

      <div class="pt-3 border-t border-edge flex flex-wrap gap-3 items-center justify-between">
        <p class="hint">
          Logged by mistake? Take it out of the history. Watch time and each video's own stats stay.
        </p>
        <div class="flex flex-wrap gap-1">
          <UiButton variant="ghost" size="sm" icon="i-carbon-add" @click="openAdd(true)">
            Add a finish this day
          </UiButton>
          <UiButton variant="ghost" size="sm" icon="i-carbon-trash-can" :disabled="running" @click="confirmDelete = true">
            Delete this session
          </UiButton>
        </div>
      </div>
    </section>

    <UiModal v-model:open="confirmDelete" title="Delete this session?" icon="i-carbon-trash-can" width="420px">
      <p class="text-[13px] text-fg-muted leading-relaxed">
        The session from {{ session ? clock(session.start) : '' }} on {{ dayTitle }} goes from the history, with its graph, edges and finishes.
        Watch time and each video's own stats stay as they are. This can't be undone, except from a backup.
      </p>
      <template #footer>
        <UiButton variant="ghost" @click="confirmDelete = false">
          Cancel
        </UiButton>
        <UiButton variant="danger" icon="i-carbon-trash-can" @click="deleteSession">
          Delete session
        </UiButton>
      </template>
    </UiModal>
  </div>

  <UiModal v-model:open="addOpen" title="Add a finish" icon="i-carbon-rain-drop" width="400px">
    <div class="flex flex-col gap-3">
      <p class="text-[13px] text-fg-muted leading-relaxed">
        For one away from playhound, so the calendar keeps track. It joins the session running then, if there was one.
      </p>
      <div class="gap-3 grid grid-cols-2">
        <UiInput v-model="addDate" type="date" label="Day" size="md" />
        <UiInput v-model="addTime" type="time" label="Time" size="md" @enter="addFinish" />
      </div>
      <p v-if="addProblem && addDate && addTime" class="text-[12px] text-warn">
        {{ addProblem }}
      </p>
    </div>
    <template #footer>
      <UiButton variant="ghost" @click="addOpen = false">
        Cancel
      </UiButton>
      <UiButton variant="primary" icon="i-carbon-add" :disabled="!!addProblem" @click="addFinish">
        Add finish
      </UiButton>
    </template>
  </UiModal>
</template>

<style scoped>
/* A sheen across the days with something special in them, now and then. */
.day-special::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(115deg, transparent 35%, rgb(255 255 255 / 0.38) 50%, transparent 65%);
  transform: translateX(-110%);
  animation: day-sheen 5.5s ease-in-out infinite;
  animation-delay: var(--sheen-delay, 0s);
}
@keyframes day-sheen {
  0%,
  72% {
    transform: translateX(-110%);
  }
  100% {
    transform: translateX(110%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .day-special::after {
    animation: none;
    display: none;
  }
}
</style>
