<script setup lang="ts">
import type { SessionLog } from '~/lib/sessionLog'
import type { DayMark, MonthCell, SessionTrace } from '~/lib/sessionTrace'
import { useIntervalFn } from '@vueuse/core'
import { computed, ref, shallowRef, watch } from 'vue'
import { liveTrace } from '~/composables/useSessionHistory'
import { traceDb } from '~/lib/idb'
import { sessionLength, toFirstFinish } from '~/lib/sessionLog'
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
} from '~/lib/sessionTrace'
import { dayKey, formatDuration } from '~/lib/time'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { useStatsStore } from '~/stores/statsStore'
import SessionGraph from './SessionGraph.vue'

/**
 * Stats → History: a calendar of the days with sessions (darker for more
 * time, marks for the special ones), then a day's sessions, each as a graph
 * (SessionGraph) with its figures and how it stood against the rest.
 */
defineOptions({ name: 'StatsHistory' })

const stats = useStatsStore()
const library = useLibraryStore()
const playback = usePlaybackStore()

const now = ref(Date.now())
useIntervalFn(() => (now.value = Date.now()), 15_000)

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
const weeks = computed(() => monthWeeks(shown.value.y, shown.value.m, weekStart))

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

interface Cell { cell: MonthCell, level: number, marks: DayMark[], label: string, future: boolean }
const cells = computed(() => weeks.value.map(w => w.map((c): Cell | null => {
  if (!c)
    return null
  const d = summaries.value.get(c.key)
  const marks = d ? dayMarks(d, monthLongest.value) : []
  const date = new Date(c.ts).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  const label = d
    ? `${date}: ${d.sessions} ${d.sessions === 1 ? 'session' : 'sessions'}, ${formatDuration(d.ms)}${d.finishes ? `, ${d.finishes} ${d.finishes === 1 ? 'finish' : 'finishes'}` : ''}${marks.length ? `. ${marks.map(m => MARKS[m].label).join('. ')}` : ''}`
    : `${date}: nothing`
  // A day with a session is never blank, even one with only edges in it.
  return { cell: c, level: d ? Math.max(1, shadeLevel(d.ms, scale.value)) : 0, marks, label, future: c.ts > now.value }
})))

// ─── The day picked ──────────────────────────────────────────────────────────

const selectedDay = ref<string | null>(lastSession.value ? dayKey(lastSession.value.start) : null)
const selectedStart = ref<number | null>(null)
const todayKey = computed(() => dayKey(now.value))

function pickDay(c: Cell) {
  if (!summaries.value.has(c.cell.key))
    return
  selectedDay.value = c.cell.key
  selectedStart.value = null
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
let loadSeq = 0
watch([() => session.value?.start, liveTrace], async ([start]) => {
  const seq = ++loadSeq
  if (start === undefined) {
    trace.value = null
    return
  }
  const live = liveTrace.value
  if (live && live.start === start) {
    // A new object each sample, so the graph follows: the columns themselves are shared.
    trace.value = { ...live }
    return
  }
  if (trace.value?.start === start)
    return
  trace.value = null
  const got = normaliseTrace(await traceDb.get(start).catch(() => null))
  if (seq === loadSeq)
    trace.value = got
}, { immediate: true })

const running = computed(() => !!session.value && stats.sessionStartedAt(now.value) === session.value.start)
const figures = computed(() => traceFigures(trace.value))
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
  if (sessionToys.value.length)
    out.push({ label: sessionToys.value.length === 1 ? 'Toy' : 'Toys', value: String(sessionToys.value.length), hint: sessionToys.value.join(', ') })
  return out
})

const entryFor = (name: string) => library.videos.find(v => v.name === name) ?? null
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
    class="mt-12"
  />
  <div v-else class="flex flex-col gap-4">
    <!-- The month -->
    <section class="p-4 card flex flex-col gap-5 md:flex-row" aria-labelledby="hist-month">
      <div class="flex flex-col gap-3 w-full md:max-w-[360px]">
        <div class="flex gap-2 items-center">
          <UiIconButton icon="i-carbon-chevron-left" label="Month before" size="sm" :disabled="shownIndex <= Math.min(firstMonth, thisMonth)" @click="moveMonth(-1)" />
          <h2 id="hist-month" class="text-[15px] text-fg font-semibold text-center flex-1 capitalize">
            {{ monthTitle }}
          </h2>
          <UiIconButton icon="i-carbon-chevron-right" label="Month after" size="sm" :disabled="shownIndex >= thisMonth" @click="moveMonth(1)" />
        </div>
        <div class="gap-1.5 grid grid-cols-7" :aria-label="monthTitle">
          <span v-for="w in weekdays" :key="w" class="text-[10.5px] text-fg-faint text-center" aria-hidden="true">{{ w }}</span>
          <template v-for="(week, wi) in cells" :key="wi">
            <template v-for="(c, di) in week" :key="`${wi}-${di}`">
              <span v-if="!c" aria-hidden="true" />
              <button
                v-else
                v-tip="c.label"
                type="button"
                class="day-cell border rounded-[var(--radius-sm)] aspect-square transition-transform duration-150 relative overflow-hidden"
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
                  :class="[c.level >= 3 ? 'text-white' : c.cell.key === todayKey ? 'text-accent font-bold' : 'text-fg-muted', c.cell.key === todayKey ? 'underline underline-offset-2' : '']"
                >{{ c.cell.day }}</span>
                <span v-if="c.marks.length" class="flex gap-px bottom-0.5 right-0.5 absolute">
                  <span v-for="m in c.marks" :key="m" class="text-[10px] drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]" :class="[MARKS[m].icon, c.level >= 3 ? 'text-white' : MARKS[m].cls]" />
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
          <button type="button" class="text-accent hover:underline" @click="selectedDay = longestDay.key; selectedStart = null">
            {{ new Date(`${longestDay.key}T12:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) }}
          </button>.
        </p>
        <ul class="text-[12px] text-fg-muted gap-x-4 gap-y-1.5 grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))]">
          <li v-for="(m, k) in MARKS" :key="k" class="flex gap-2 items-center">
            <span class="text-[13px] shrink-0" :class="[m.icon, m.cls]" />{{ m.label }}
          </li>
        </ul>
        <p class="hint mt-auto">
          A day is darker the more time it had against your other days. Pick one to see its sessions.
        </p>
      </div>
    </section>

    <!-- The day -->
    <section v-if="session" class="p-4 card flex flex-col gap-4" aria-labelledby="hist-day">
      <header class="flex flex-wrap gap-x-4 gap-y-2 items-start">
        <div class="flex-1 min-w-0">
          <h2 id="hist-day" class="text-[15px] text-fg font-semibold">
            {{ dayTitle }}
          </h2>
          <p v-if="daySum" class="hint">
            {{ daySum.sessions }} {{ daySum.sessions === 1 ? 'session' : 'sessions' }} · {{ formatDuration(daySum.ms) }}
            <template v-if="dayToys">
              · a toy connected for {{ formatDuration(dayToys.ms) }} ({{ clock(dayToys.first) }} – {{ clock(dayToys.last) }})
            </template>
          </p>
        </div>
        <div v-if="daySessions.length > 1" class="flex flex-wrap gap-1.5" role="tablist" aria-label="Sessions that day">
          <button
            v-for="(s, i) in daySessions"
            :key="s.start"
            type="button"
            role="tab"
            :aria-selected="session.start === s.start"
            class="text-[12px] px-2.5 py-1 border rounded-full transition-colors"
            :class="session.start === s.start ? 'border-accent bg-accent-soft text-fg' : 'border-edge text-fg-muted hover:text-fg'"
            @click="selectedStart = s.start"
          >
            Session {{ i + 1 }} <span class="text-fg-faint num">· {{ clock(s.start) }} · {{ formatDuration(sessionLength(s)) }}</span>
          </button>
        </div>
        <UiBadge v-if="running" tone="ok" dot pulse>
          Still going
        </UiBadge>
      </header>

      <SessionGraph :session="session" :trace="trace" :thumb="thumb" :can-play="canPlay" @play="play" />

      <div class="gap-2.5 grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))]">
        <div v-for="t in tiles" :key="t.label" class="px-3 py-2.5 well flex flex-col gap-0.5 min-w-0">
          <span class="text-[18px] tracking-[-0.02em] font-semibold num truncate" :class="TONE[t.tone ?? 'fg']">{{ t.value }}</span>
          <span class="eyebrow truncate">{{ t.label }}</span>
          <span v-if="t.hint" v-tip="t.hint.length > 24 ? t.hint : undefined" class="text-[11px] text-fg-faint truncate">{{ t.hint }}</span>
        </div>
      </div>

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
              class="opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
              @click="play(v.name)"
            />
          </li>
        </ul>
      </div>

      <div class="pt-3 border-t border-edge flex flex-wrap gap-3 items-center justify-between">
        <p class="hint">
          Logged by mistake? Take it out of the history. Watch time and each video's own stats stay.
        </p>
        <UiButton variant="ghost" size="sm" icon="i-carbon-trash-can" :disabled="running" @click="confirmDelete = true">
          Delete this session
        </UiButton>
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
