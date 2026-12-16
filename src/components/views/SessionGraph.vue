<script setup lang="ts">
import type { SessionEdge, SessionFinish, SessionLog } from '~/lib/sessionLog'
import type { SessionTrace, Span } from '~/lib/sessionTrace'
import { useElementSize } from '@vueuse/core'
import { computed, nextTick, ref, watch } from 'vue'
import { playSpans, sessionSpan, TRACE_STEP_MS, traceSpans } from '~/lib/sessionTrace'
import { heatColor } from '~/lib/shareCard'
import { formatTime } from '~/lib/time'

/**
 * One session as a graph (Stats → History): heart rate and intensity over
 * the session, its edges and finishes on the heart line, then what played
 * (with pictures) and how fast the stroke went, as one strip each under it.
 * Hover for what was going on at a moment; click to keep it and play the
 * video from there. Zoom widens it, and it scrolls sideways inside its card.
 */
const props = defineProps<{
  session: SessionLog
  trace: SessionTrace | null
  /** A video's picture, when it is in the library. */
  thumb: (name: string) => string | null
  /** Whether a video can be played (it is in the library). */
  canPlay: (name: string) => boolean
}>()
const emit = defineEmits<{ play: [video: string, at: number] }>()

/** The scales either side, outside the part that scrolls when zoomed. */
const PAD_L = 40
const PAD_R = 44
/** Room at the plot's ends for a mark on the first or last moment. */
const INSET = 6
const PLOT_H = 200
const AXIS_H = 22
const STRIP_H = 34
const HEAT_H = 12
const GAP = 6
const HEIGHT = PLOT_H + AXIS_H + STRIP_H + GAP + HEAT_H

const box = ref<HTMLElement | null>(null)
const { width: boxW } = useElementSize(box)
const ZOOMS = [1, 2, 4, 8, 16]
const zoom = ref(1)
/** The plot as wide as it shows, and as wide as it is drawn (zoomed). */
const view = computed(() => Math.max(240, boxW.value - PAD_L - PAD_R))
const width = computed(() => Math.floor(view.value * zoom.value))
const plotW = computed(() => Math.max(1, width.value - 2 * INSET))

const span = computed(() => sessionSpan(props.session, props.trace))
const x = (t: number) => INSET + (Math.min(span.value, Math.max(0, t)) / span.value) * plotW.value
const step = TRACE_STEP_MS / 1000

// ─── Scales ──────────────────────────────────────────────────────────────────

const tr = computed(() => (props.trace?.t.length ? props.trace : null))
const hasHeart = computed(() => !!tr.value?.bpm.some(v => v !== null))
/** The intensity sent: the knob, less what an edge held back. */
const effective = computed(() => tr.value ? tr.value.knob.map((k, i) => Math.round(k * (1 - tr.value!.hold[i] / 100))) : [])

const bpmScale = computed(() => {
  const vals = [
    ...(tr.value?.bpm.filter((v): v is number => v !== null) ?? []),
    ...props.session.edges.map(e => e.bpm).filter((v): v is number => typeof v === 'number'),
    ...props.session.finishes.map(f => f.bpm).filter((v): v is number => typeof v === 'number'),
  ]
  if (!vals.length)
    return { lo: 60, hi: 140 }
  const lo = Math.floor((Math.min(...vals) - 5) / 10) * 10
  const hi = Math.ceil((Math.max(...vals) + 5) / 10) * 10
  return { lo, hi: Math.max(hi, lo + 20) }
})
const pctTop = computed(() => Math.max(100, Math.ceil(Math.max(0, ...(tr.value?.knob ?? [100])) / 50) * 50))
const yBpm = (v: number) => PLOT_H - 8 - ((v - bpmScale.value.lo) / (bpmScale.value.hi - bpmScale.value.lo)) * (PLOT_H - 16)
const yPct = (v: number) => PLOT_H - 8 - (v / pctTop.value) * (PLOT_H - 16)

/** A line through the samples, broken where they stop (a long pause). */
function line(values: (number | null)[], y: (v: number) => number): string {
  const t = tr.value?.t ?? []
  let d = ''
  let prev: number | null = null
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (v === null) {
      prev = null
      continue
    }
    const gap = prev !== null && t[i] - t[prev] > step * 2.5
    d += `${d && !gap && prev !== null ? 'L' : 'M'}${x(t[i]).toFixed(1)},${y(v).toFixed(1)}`
    prev = i
  }
  return d
}
const heartPath = computed(() => (hasHeart.value ? line(tr.value!.bpm, yBpm) : ''))
/** The knob, as it was set. */
const pctPath = computed(() => (tr.value ? line(tr.value.knob, yPct) : ''))
/**
 * Where an edge held things back: a bite out from under the knob's line, down
 * to what was sent, rather than the line itself diving (spiky at full width).
 */
const holdPath = computed(() => {
  const r = tr.value
  if (!r)
    return ''
  let d = ''
  let i = 0
  while (i < r.t.length) {
    if (r.hold[i] <= 2) {
      i++
      continue
    }
    const a = Math.max(0, i - 1)
    while (i < r.t.length && r.hold[i] > 2)
      i++
    const b = Math.min(r.t.length - 1, i)
    let seg = ''
    for (let k = a; k <= b; k++)
      seg += `${seg ? 'L' : 'M'}${x(r.t[k]).toFixed(1)},${yPct(r.knob[k]).toFixed(1)}`
    for (let k = b; k >= a; k--)
      seg += `L${x(r.t[k]).toFixed(1)},${yPct(effective.value[k]).toFixed(1)}`
    d += `${seg}Z`
  }
  return d
})

const edgeLegend = computed(() => `${props.session.edges.length === 1 ? 'Edge' : 'Edges'}${holdPath.value ? ', and how far it held things back' : ''}`)

const bpmTicks = computed(() => {
  const { lo, hi } = bpmScale.value
  const stepB = hi - lo > 60 ? 20 : 10
  const out: number[] = []
  for (let v = Math.ceil(lo / stepB) * stepB; v <= hi; v += stepB)
    out.push(v)
  return out
})
const pctTicks = computed(() => {
  const top = pctTop.value
  return top <= 100 ? [0, 50, 100] : [0, 50, 100, 150, 200].filter(v => v <= top)
})

/** Elapsed-time ticks at least ~90 px apart. */
const timeTicks = computed(() => {
  const per = span.value / Math.max(1, plotW.value / 90)
  const steps = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200]
  const s = steps.find(v => v >= per) ?? 7200
  const out: number[] = []
  for (let t = 0; t <= span.value; t += s)
    out.push(t)
  return out
})

// ─── Edges and finishes, on the heart line (or the intensity line without one) ─

function sampleAt(t: number): number {
  const ts = tr.value?.t ?? []
  if (!ts.length)
    return -1
  let lo = 0
  let hi = ts.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ts[mid] < t)
      lo = mid + 1
    else hi = mid
  }
  return lo > 0 && Math.abs(ts[lo - 1] - t) < Math.abs(ts[lo] - t) ? lo - 1 : lo
}
function markY(t: number, bpm?: number): number {
  if (hasHeart.value) {
    if (typeof bpm === 'number')
      return yBpm(bpm)
    const i = sampleAt(t)
    const v = i >= 0 ? tr.value!.bpm[i] : null
    if (v !== null)
      return yBpm(v)
  }
  if (tr.value) {
    const i = sampleAt(t)
    return yPct(effective.value[i] ?? 100)
  }
  return PLOT_H / 2
}
const edgeMarks = computed(() => props.session.edges.map(e => ({ e, t: (e.ts - props.session.start) / 1000 }))
  .map(m => ({ ...m, cx: x(m.t), cy: markY(m.t, m.e.bpm) })))
const finishMarks = computed(() => props.session.finishes.map(f => ({ f, t: (f.ts - props.session.start) / 1000 }))
  .map(m => ({ ...m, cx: x(m.t), cy: markY(m.t, m.f.bpm) })))

// ─── Strips ──────────────────────────────────────────────────────────────────

const spans = computed<Span[]>(() => (tr.value ? traceSpans(tr.value) : playSpans(props.session)))
const stripY = PLOT_H + AXIS_H
const heatY = stripY + STRIP_H + GAP
const heatCells = computed(() => {
  if (!tr.value)
    return []
  const t = tr.value.t
  return tr.value.speed.map((v, i) => ({ i, x: x(t[i]), w: Math.max(1, x(t[i] + step) - x(t[i]) + 0.5), v }))
    .filter(c => c.v >= 2)
    .map(c => ({ ...c, fill: heatColor(c.v, 'eroscripts') }))
})
const stripName = (n: string) => n.replace(/\.[^.]+$/, '')

// ─── Hover and pin ───────────────────────────────────────────────────────────

const hoverT = ref<number | null>(null)
const pinnedT = ref<number | null>(null)
/** Kept on a click; hover shows a moment only while nothing is kept, so the kept one's button can be reached. */
const shownT = computed(() => pinnedT.value ?? hoverT.value)

function tAt(e: PointerEvent): number | null {
  const r = (e.currentTarget as Element).getBoundingClientRect()
  const px = e.clientX - r.left
  if (px < 0 || px > width.value)
    return null
  return Math.min(span.value, Math.max(0, ((px - INSET) / plotW.value) * span.value))
}
function onMove(e: PointerEvent) {
  if (e.pointerType === 'touch')
    return
  hoverT.value = tAt(e)
}
function onClick(e: PointerEvent) {
  const t = tAt(e)
  pinnedT.value = t === null || (pinnedT.value !== null && Math.abs(x(pinnedT.value) - x(t)) < 4) ? null : t
}
watch(() => props.session.start, () => {
  pinnedT.value = null
  hoverT.value = null
  zoom.value = 1
})

const EDGE_BY: Record<string, string> = {
  key: 'the E key',
  gamepad: 'the gamepad',
  remote: 'the phone',
  headset: 'the headset',
  heart: 'the heart-rate guard',
  programme: 'a programme',
  ui: 'the edge button',
  plugin: 'a plugin',
  rule: 'a rule',
}

interface Moment {
  t: number
  clock: string
  bpm: number | null
  knob: number | null
  held: number | null
  spm: number | null
  video: string | null
  pos: number | null
  edges: SessionEdge[]
  finishes: SessionFinish[]
}

const moment = computed<Moment | null>(() => {
  const t = shownT.value
  if (t === null)
    return null
  const near = Math.max(step * 1.5, (span.value / plotW.value) * 6)
  const i = sampleAt(t)
  const ok = i >= 0 && Math.abs(tr.value!.t[i] - t) <= step * 1.5
  const s = props.session
  let video: string | null = null
  let pos: number | null = null
  if (ok && tr.value!.vid[i] >= 0) {
    video = tr.value!.videos[tr.value!.vid[i]] ?? null
    pos = tr.value!.pos[i]
  }
  else if (!tr.value) {
    const sp = spans.value.find(p => t >= p.from && t <= p.to)
    video = sp?.video ?? null
  }
  const edges = s.edges.filter(e => Math.abs((e.ts - s.start) / 1000 - t) <= near)
  const finishes = s.finishes.filter(f => Math.abs((f.ts - s.start) / 1000 - t) <= near)
  const finishAt = finishes[0]
  if (!video && finishAt) {
    video = finishAt.video
    pos = finishAt.at
  }
  return {
    t,
    clock: new Date(s.start + t * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    bpm: ok ? tr.value!.bpm[i] : null,
    knob: ok ? tr.value!.knob[i] : null,
    held: ok && tr.value!.hold[i] > 2 ? effective.value[i] : null,
    spm: ok && tr.value!.spm[i] > 0 ? tr.value!.spm[i] : null,
    video,
    pos,
    edges,
    finishes,
  }
})
const tipLeft = computed(() => (shownT.value === null ? 0 : Math.min(Math.max(x(shownT.value), 100), width.value - 100)))

// ─── Zoom, keeping the middle where it was ───────────────────────────────────

const scroller = ref<HTMLElement | null>(null)
async function setZoom(z: number) {
  const el = scroller.value
  const mid = el ? (el.scrollLeft + el.clientWidth / 2) / Math.max(1, el.scrollWidth) : 0.5
  zoom.value = z
  await nextTick()
  if (el) {
    // Zoomed in on a pinned moment, keep it in view.
    const focus = pinnedT.value !== null ? x(pinnedT.value) / width.value : mid
    el.scrollLeft = Math.max(0, focus * el.scrollWidth - el.clientWidth / 2)
  }
}
const zoomIn = () => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom.value) + 1)])
const zoomOut = () => setZoom(ZOOMS[Math.max(0, ZOOMS.indexOf(zoom.value) - 1)])

function fmtElapsed(sec: number) {
  return formatTime(sec)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap gap-x-4 gap-y-1.5 items-center">
      <ul class="text-[11.5px] text-fg-muted flex flex-1 flex-wrap gap-x-3.5 gap-y-1 min-w-0 items-center" aria-label="Legend">
        <li v-if="hasHeart" class="flex gap-1.5 items-center">
          <span class="rounded-full bg-danger h-0.5 w-3.5" />Heart rate
        </li>
        <li v-if="tr" class="flex gap-1.5 items-center">
          <span class="rounded-full bg-info h-0.5 w-3.5" />Intensity
        </li>
        <li v-if="session.edges.length" class="flex gap-1.5 items-center">
          <span class="rounded-full bg-warn h-2 w-2" />{{ edgeLegend }}
        </li>
        <li v-if="session.finishes.length" class="flex gap-1.5 items-center">
          <span class="rounded-full bg-danger h-2.5 w-2.5 ring-2 ring-danger/30" />{{ session.finishes.length === 1 ? 'Finish' : 'Finishes' }}
        </li>
        <li v-if="heatCells.length" class="flex gap-1.5 items-center">
          <span class="rounded-sm h-2 w-6" :style="{ background: `linear-gradient(90deg, ${heatColor(60, 'eroscripts')}, ${heatColor(250, 'eroscripts')}, ${heatColor(450, 'eroscripts')})` }" />Stroke speed
        </li>
      </ul>
      <div class="flex gap-1 items-center">
        <span v-if="zoom > 1" class="text-[11px] text-fg-faint num mr-1">{{ zoom }}×</span>
        <UiIconButton icon="i-carbon-zoom-out" label="Zoom out" size="xs" :disabled="zoom === 1" @click="zoomOut" />
        <UiIconButton icon="i-carbon-zoom-in" label="Zoom in" size="xs" :disabled="zoom === ZOOMS[ZOOMS.length - 1]" @click="zoomIn" />
      </div>
    </div>

    <div ref="box" class="flex w-full">
      <!-- The scales stay put either side; only the plot scrolls when zoomed -->
      <svg :width="PAD_L" :height="PLOT_H + AXIS_H" class="shrink-0 block" aria-hidden="true">
        <template v-if="hasHeart">
          <text v-for="v in bpmTicks" :key="`b${v}`" :x="PAD_L - 6" :y="yBpm(v)" dy="0.32em" text-anchor="end" class="text-[10.5px] num" fill="var(--danger)" opacity="0.85">{{ v }}</text>
          <text :x="PAD_L - 6" :y="PLOT_H + 16" text-anchor="end" class="text-[10px]" fill="var(--text-faint)">bpm</text>
        </template>
      </svg>
      <!-- Sideways scrolling stays inside this box: zoomed in, the graph is wider than the card -->
      <div ref="scroller" class="pb-1 flex-1 min-w-0 overflow-x-auto overflow-y-hidden">
        <div class="relative" :style="{ width: `${width}px`, height: `${HEIGHT}px` }">
          <svg
            :width="width"
            :height="HEIGHT"
            class="block cursor-crosshair select-none"
            role="img"
            :aria-label="`Session graph, ${fmtElapsed(span)} long`"
            @pointermove="onMove"
            @pointerleave="hoverT = null"
            @click="onClick"
          >
            <!-- Grid and axes -->
            <g>
              <template v-if="hasHeart">
                <line v-for="v in bpmTicks" :key="`b${v}`" x1="0" :x2="width" :y1="yBpm(v)" :y2="yBpm(v)" stroke="var(--border)" stroke-dasharray="2 3" />
              </template>
              <template v-else-if="tr">
                <line v-for="v in pctTicks" :key="`p${v}`" x1="0" :x2="width" :y1="yPct(v)" :y2="yPct(v)" stroke="var(--border)" stroke-dasharray="2 3" />
              </template>
              <line x1="0" :x2="width" :y1="PLOT_H" :y2="PLOT_H" stroke="var(--border-strong)" />
              <template v-for="t in timeTicks" :key="`t${t}`">
                <line :x1="x(t)" :x2="x(t)" :y1="PLOT_H" :y2="PLOT_H + 4" stroke="var(--border-strong)" />
                <text :x="x(t)" :y="PLOT_H + 16" :text-anchor="t === 0 ? 'start' : x(t) > width - 24 ? 'end' : 'middle'" class="text-[10.5px] num" fill="var(--text-faint)">{{ fmtElapsed(t) }}</text>
              </template>
            </g>

            <text v-if="!tr" :x="width / 2" :y="PLOT_H / 2 - 18" text-anchor="middle" class="text-[12px]" fill="var(--text-faint)">
              Heart rate and intensity over time are recorded from playhound 2.4.8 on.
            </text>

            <!-- Lines -->
            <path v-if="holdPath" :d="holdPath" fill="var(--warn)" opacity="0.22" />
            <path v-if="pctPath" :d="pctPath" fill="none" stroke="var(--info)" stroke-width="1.75" stroke-linejoin="round" />
            <path v-if="heartPath" :d="heartPath" fill="none" stroke="var(--danger)" stroke-width="1.75" stroke-linejoin="round" />

            <!-- The moment shown, and where the pointer is while one is kept -->
            <line v-if="shownT !== null" :x1="x(shownT)" :x2="x(shownT)" y1="0" :y2="HEIGHT" stroke="var(--text-muted)" stroke-width="1" opacity="0.6" />
            <line v-if="pinnedT !== null && hoverT !== null" :x1="x(hoverT)" :x2="x(hoverT)" y1="0" :y2="HEIGHT" stroke="var(--text-muted)" stroke-width="1" opacity="0.25" />

            <!-- Edges and finishes -->
            <circle v-for="m in edgeMarks" :key="`e${m.e.ts}`" :cx="m.cx" :cy="m.cy" r="4" fill="var(--warn)" stroke="var(--bg-base)" stroke-width="1.5" />
            <g v-for="m in finishMarks" :key="`f${m.f.ts}`">
              <circle :cx="m.cx" :cy="m.cy" r="11" fill="var(--danger)" opacity="0.18" class="motion-safe:animate-pulse" />
              <circle :cx="m.cx" :cy="m.cy" r="7" fill="var(--danger)" stroke="var(--bg-base)" stroke-width="2" />
            </g>

            <!-- Stroke speed, the scripts and generated motion stitched into one strip -->
            <rect v-if="tr" :x="INSET" :y="heatY" :width="plotW" :height="HEAT_H" rx="2" fill="var(--text)" opacity="0.05" />
            <rect v-for="c in heatCells" :key="`h${c.i}`" :x="c.x" :y="heatY" :width="c.w" :height="HEAT_H" :fill="c.fill" />
          </svg>

          <!-- What played: a block per video, with its picture where there is room -->
          <div class="pointer-events-none inset-x-0 absolute" :style="{ top: `${stripY}px`, height: `${STRIP_H}px` }">
            <button
              v-for="(sp, i) in spans"
              :key="`${sp.video}-${i}`"
              v-tip="`${stripName(sp.video)} · ${fmtElapsed(sp.to - sp.from)}`"
              type="button"
              class="group border border-edge rounded-[var(--radius-sm)] bg-surface-800 pointer-events-auto absolute overflow-hidden"
              :class="canPlay(sp.video) ? 'cursor-pointer hover:border-accent' : 'cursor-default'"
              :style="{ left: `${x(sp.from) + 1}px`, width: `${Math.max(3, x(sp.to) - x(sp.from) - 2)}px`, top: 0, bottom: 0 }"
              :aria-label="`${stripName(sp.video)}${canPlay(sp.video) ? ', play from here' : ''}`"
              @click="canPlay(sp.video) && emit('play', sp.video, sp.pos ?? 0)"
            >
              <img v-if="thumb(sp.video) && x(sp.to) - x(sp.from) > 26" :src="thumb(sp.video)!" alt="" class="h-full w-full inset-0 absolute object-cover" loading="lazy">
              <span v-if="x(sp.to) - x(sp.from) > 70" class="text-[10.5px] text-white leading-tight px-1.5 py-0.5 text-left truncate inset-x-0 bottom-0 absolute from-black/75 to-transparent bg-gradient-to-t">{{ stripName(sp.video) }}</span>
            </button>
          </div>

          <!-- What was going on at the moment -->
          <Transition name="t-fade">
            <div
              v-if="moment"
              class="px-3 py-2 pop flex flex-col gap-0.5 min-w-[170px] absolute z-2 -translate-x-1/2"
              :class="pinnedT !== null ? 'pointer-events-auto' : 'pointer-events-none'"
              :style="{ left: `${tipLeft}px`, top: '4px' }"
            >
              <p class="text-[11px] text-fg-muted num">
                {{ moment.clock }} · {{ fmtElapsed(moment.t) }} in
              </p>
              <p v-if="moment.bpm !== null" class="text-[12.5px] text-fg num">
                <span class="text-danger">♥</span> {{ moment.bpm }} bpm
              </p>
              <p v-if="moment.knob !== null" class="text-[12.5px] text-fg num">
                Intensity {{ moment.knob }}%<span v-if="moment.held !== null" class="text-fg-muted">, held to {{ moment.held }}% by an edge</span>
              </p>
              <p v-if="moment.spm !== null" class="text-[12.5px] text-fg num">
                {{ moment.spm }} strokes a minute
              </p>
              <p v-if="moment.video" class="text-[12px] text-fg-muted max-w-[260px] truncate">
                {{ stripName(moment.video) }}<span v-if="moment.pos !== null" class="num"> at {{ formatTime(moment.pos) }}</span>
              </p>
              <p v-for="e in moment.edges" :key="`me${e.ts}`" class="text-[12px] text-warn">
                Edge<span v-if="e.source && EDGE_BY[e.source]">, called by {{ EDGE_BY[e.source] }}</span><span v-if="e.bpm" class="num"> · {{ e.bpm }} bpm</span>
              </p>
              <p v-for="f in moment.finishes" :key="`mf${f.ts}`" class="text-[12px] text-danger font-medium">
                Finish<span v-if="f.spm" class="num"> · {{ f.spm }} strokes a minute</span><span v-if="f.bpm" class="num"> · {{ f.bpm }} bpm</span><span v-if="f.peakBpm && f.peakBpm !== f.bpm" class="num"> (peak {{ f.peakBpm }})</span>
              </p>
              <UiButton
                v-if="pinnedT !== null && moment.video && canPlay(moment.video)"
                size="xs"
                variant="secondary"
                icon="i-carbon-play-filled-alt"
                class="mt-1.5 self-start"
                @click.stop="emit('play', moment.video!, moment.pos ?? 0)"
              >
                Play from {{ formatTime(moment.pos ?? 0) }}
              </UiButton>
            </div>
          </Transition>
        </div>
      </div>
      <svg :width="PAD_R" :height="PLOT_H + AXIS_H" class="shrink-0 block" aria-hidden="true">
        <template v-if="tr">
          <text v-for="v in pctTicks" :key="`p${v}`" x="6" :y="yPct(v)" dy="0.32em" class="text-[10.5px] num" fill="var(--info)" opacity="0.85">{{ v }}%</text>
        </template>
      </svg>
    </div>
    <p class="hint">
      Hover for what was going on at a moment; click to keep it there<span v-if="spans.some(s => canPlay(s.video))"> and play the video from that point</span>.
    </p>
  </div>
</template>
