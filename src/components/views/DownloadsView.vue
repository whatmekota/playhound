<script setup lang="ts">
import type { DownloadJob, HostQuota } from '~/composables/usePostDownload'
import type { RouteMode } from '~/lib/downloadRoutes'
import type { ThreadInfo, ThreadState } from '~/lib/segmentedDownload'
import { useLocalStorage, useNow } from '@vueuse/core'
import { computed, onMounted, reactive, ref } from 'vue'
import DownloadSettings from '~/components/downloads/DownloadSettings.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiCollapse from '~/components/ui/UiCollapse.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { downloadPrefs } from '~/composables/useDownloadPrefs'
import { copyText } from '~/composables/useNoPicture'
import {
  cancelDownload,
  clearFinishedDownloads,
  dismissDownload,
  downloadAnyway,
  downloadQuotas,
  downloadRoutes,
  downloads,
  exportDownloads,
  importDownloads,
  loadDownloadRoutes,
  moveDownload,
  pauseAllDownloads,
  pauseDownload,
  quotaTip,
  resumeAllDownloads,
  resumeDownload,
  retryAllDownloads,
  retryDownload,
  routeNames,
  setDownloadRoute,
  setDownloadsPaused,
} from '~/composables/usePostDownload'
import { useToast } from '~/composables/useToast'
import { canResume, downloadsSummary, formatEta, formatSpeed, isActive, isRunning, jobEta, jobProgress, keptProgress, listOrder } from '~/lib/downloadJobs'
import { routeChoices } from '~/lib/downloadRoutes'
import { formatSize } from '~/lib/entryInfo'
import { KEYS } from '~/lib/persist'
import { isAndroidApp } from '~/lib/platform'
import { saveFile } from '~/lib/saveFile'

/**
 * The Downloads page: every video saving from a post, and how downloads go.
 *
 * Along the top, the totals: how many are left in the queue, how many are
 * downloading and how fast, how many finished (counted until they are
 * cleared), and how much came. How downloads go is a sidebar on the right
 * (on a phone, a panel the Settings button opens). Then the downloads, as
 * lists that fold: running ones as cards, with their connections (what part
 * of the file each fetches, how fast, through which route) and a map of the
 * file's pieces folded under a line until opened; waiting, paused, failed and
 * finished ones as rows. Opened from the nav (the phone's More), from Ctrl+K,
 * and from a failed download's message.
 */
const compact = useCompactLayout()

const summary = computed(() => downloadsSummary(downloads.values()))
const groups = computed(() => {
  const list = listOrder(downloads.values())
  return [
    { id: 'running', label: 'Downloading', jobs: list.filter(isRunning) },
    { id: 'queued', label: 'Waiting their turn', jobs: list.filter(j => j.phase === 'queued'), held: list.filter(j => j.phase === 'queued' && j.waitUntil).length },
    { id: 'stopped', label: 'Paused and failed', jobs: list.filter(j => j.phase === 'paused' || j.phase === 'error') },
    { id: 'done', label: 'Finished', jobs: list.filter(j => j.phase === 'done') },
  ].filter(g => g.jobs.length)
})

const headline = computed(() => downloads.size
  ? 'Kept when playhound closes, until you clear them.'
  : 'Videos you download from EroScripts posts show here, with each of their connections.')

// ─── The totals ──────────────────────────────────────────────────────────────

const totals = computed(() => {
  const s = summary.value
  const left = s.running + s.queued + s.paused + s.failed
  const rest = [
    s.queued ? `${s.queued} waiting` : '',
    s.paused ? `${s.paused} paused` : '',
  ].filter(Boolean).join(' · ')
  return [
    {
      id: 'queue',
      label: 'In queue',
      value: String(left),
      sub: rest || (s.failed ? '' : left ? 'All downloading' : 'Nothing left to download'),
      failed: s.failed,
      tone: 'text-fg',
    },
    {
      id: 'running',
      label: 'Downloading',
      value: String(s.running),
      sub: s.running
        ? [formatSpeed(s.speed), s.progress !== null ? `${Math.floor(s.progress * 100)}%` : ''].filter(Boolean).join(' · ')
        : `${downloadPrefs.value.maxActive} at a time`,
      tone: s.running ? 'text-accent-300' : 'text-fg',
    },
    {
      id: 'done',
      label: 'Downloaded',
      value: String(s.done),
      sub: s.done ? 'Until you clear them' : 'None finished yet',
      tone: s.done ? 'text-ok' : 'text-fg',
    },
    {
      id: 'size',
      label: 'Received',
      value: s.downloaded > 0 ? formatSize(s.downloaded) : '0 MB',
      sub: 'Finished and partly downloaded',
      tone: 'text-fg',
    },
  ]
})

// ─── The settings, and what is folded ────────────────────────────────────────

/** The sidebar on a computer; kept between visits. */
const sidebar = useLocalStorage(KEYS.downloadsSettings.key, true)
/** The panel on a phone: closed each time. */
const phoneSettings = ref(false)
const settingsShown = computed(() => (compact.value ? phoneSettings.value : sidebar.value))
function toggleSettings() {
  if (compact.value)
    phoneSettings.value = !phoneSettings.value
  else
    sidebar.value = !sidebar.value
}

const folded = useLocalStorage<string[]>(KEYS.downloadsFolded.key, [])
const isFolded = (id: string) => folded.value.includes(id)
function toggleGroup(id: string) {
  folded.value = isFolded(id) ? folded.value.filter(x => x !== id) : [...folded.value, id]
}

/** Downloads whose connections are open; folded by default, so the list stays a list. */
const openDetails = reactive(new Set<string>())
function toggleDetails(key: string) {
  if (openDetails.has(key))
    openDetails.delete(key)
  else
    openDetails.add(key)
}

// ─── A download ──────────────────────────────────────────────────────────────

const size = (b: number) => (b > 0 ? formatSize(b) : '0 MB')

/** "10:22" */
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
/** "2 h 40 min" from now; the page's clock ticks with the list. */
function untilText(at: number): string {
  const m = Math.max(1, Math.round((at - Date.now()) / 60_000))
  return m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`
}

/** A host's quota for a tag's tip (by its label, "MEGA"). */
function quotaTipFor(label?: string): string {
  const qs = downloadQuotas.value.filter(q => q.label === label)
  return qs.length ? quotaTip(qs) : `${label ?? 'The host'}'s free transfer quota is used up on every route`
}

/** One line per host whose quota is used up somewhere: on which routes, until when, and what its downloads do meanwhile. */
const quotaLines = computed(() => {
  const byHost = new Map<string, HostQuota[]>()
  for (const q of downloadQuotas.value)
    byHost.set(q.label, [...(byHost.get(q.label) ?? []), q])
  return [...byHost].map(([label, qs]) => {
    const where = qs.map(q => `${q.wayLabel ? `on ${q.wayLabel}` : 'here'} until ${clock(q.until)} (${untilText(q.until)}${q.checkAt ? `, tried again at ${clock(q.checkAt)}` : ''})`).join(', ')
    const waiting = [...downloads.values()].some(j => j.waitUntil && j.waitFor === label)
    return {
      label,
      text: `${label}'s free transfer quota is used up ${where}. ${waiting ? `Its downloads wait, and go on by themselves on the first route that has quota again: a route is tried again every 20 minutes, as ${label}'s quota comes back bit by bit before the full reset.` : `Its downloads go over the other routes meanwhile.`}`,
    }
  })
})

const FINISH_WORDS: Record<NonNullable<DownloadJob['finishing']>['step'], string> = {
  saving: 'Saving the file… the browser reads it through once more before it\'s complete; on a network drive this can take several minutes',
  pausing: 'Pausing: the browser reads what came through once, so it is kept…',
  reopening: 'Opening the part file again: the browser copies it before going on…',
  copying: 'Copying the file to its name: the folder would not rename it…',
}
function status(j: DownloadJob): string {
  switch (j.phase) {
    case 'queued':
      if (j.waitUntil)
        return `Waiting for ${j.waitFor ?? 'the host'}'s free transfer quota: every route has used it up. Tries again at ${clock(j.waitUntil)} (in ${untilText(j.waitUntil)}), or when a route is added`
      return `Waiting its turn${j.queuePosition ? ` · ${ordinal(j.queuePosition)} in line` : ''} (${downloadPrefs.value.maxActive} at a time)`
    case 'scripts':
      return 'Fetching the scripts…'
    case 'video':
      if (j.finishing)
        return FINISH_WORDS[j.finishing.step]
      if (j.verifying)
        return `Checking the file… ${j.verifyStep ?? ''}`.trim()
      if (j.packaging)
        return `Putting the stream together · ${size(j.received)}`
      return `Saving to ${j.folder}${j.resumedFrom ? ` · went on from ${size(j.resumedFrom)}` : ''}`
    case 'paused':
      return j.written ? `Paused at ${size(j.written)}${j.total ? ` of ${size(j.total)}` : ''}. Resume goes on from there.` : 'Paused before the video started. Resume starts it.'
    case 'error':
      return j.resumable
        ? `${j.error ?? 'The download failed'}. ${size(j.written)} kept: Resume goes on from there.`
        : j.error ?? 'The download failed'
    default: {
      if (j.had) {
        const added = j.had.scripts ? `; ${j.had.scripts} script${j.had.scripts === 1 ? '' : 's'} added beside it` : ''
        return `Already downloaded: ${j.had.where}${j.total ? ` · ${size(j.total)}` : ''} (${j.had.by === 'size' ? 'same name and size' : 'same name; the host gives no size'}). Nothing fetched${added}.`
      }
      const avg = j.activeMs > 1000 && j.total ? ` · ${formatSpeed((j.total / j.activeMs) * 1000)} on average` : ''
      return `Saved to ${j.folder}${j.total ? ` · ${size(j.total)}` : ''}${avg}`
    }
  }
}

function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`
}

/** "312 MB of 1.2 GB · 26% · 8.4 MB/s · 2 min left". */
function progressLine(j: DownloadJob): string {
  const p = jobProgress(j)
  const eta = jobEta(j)
  return [
    `${size(j.received)}${j.total ? ` of ${size(j.total)}` : ''}`,
    p !== null ? `${Math.floor(p * 100)}%` : null,
    j.speed ? formatSpeed(j.speed) : null,
    eta !== null ? `${formatEta(eta)} left` : null,
  ].filter(Boolean).join(' · ')
}

/** How many connections, and why no more when the host allows only one. */
function connectionsLine(j: DownloadJob): string {
  const open = j.threads.filter(t => t.state === 'receiving' || t.state === 'connecting').length
  if (!j.threads.length)
    return 'The file\'s pieces'
  if (!j.ranges)
    return 'One connection: this host sends the file in one piece only'
  // The backend keeps one connection per thread: how many it opened, and the pieces they carried.
  const kept = j.connections ? ` · ${j.connections} connection${j.connections === 1 ? '' : 's'}, ${j.requests ?? 0} piece${j.requests === 1 ? '' : 's'}` : ''
  return `${open} of ${j.threads.length} connections receiving${kept}`
}

/** Connections trying again, said on the folded line so a struggling download shows without opening it. */
const retrying = (j: DownloadJob) => j.threads.filter(t => t.state === 'retrying').length

/** Whether there is anything to open: more than one connection, one trying again, or a map of pieces. */
function hasDetails(j: DownloadJob): boolean {
  return j.phase === 'video' && !j.packaging && (j.threads.length > 1 || retrying(j) > 0 || pieceMap(j).length > 1)
}

const THREAD_WORDS: Record<ThreadState, string> = {
  waiting: 'Waiting for a free connection',
  connecting: 'Connecting',
  receiving: 'Receiving',
  retrying: 'Trying again',
  idle: 'Waiting for the pieces before it to be saved',
  done: 'Done',
}

function threadTone(t: ThreadInfo) {
  return t.state === 'receiving'
    ? 'bg-accent-soft text-accent-300'
    : t.state === 'retrying'
      ? 'bg-warn/14 text-warn'
      : t.state === 'done'
        ? 'bg-ok/12 text-ok'
        : 'bg-fg/7 text-fg-muted'
}

function threadRange(t: ThreadInfo): string {
  if (t.state === 'done' || t.state === 'idle' || (!t.received && t.state === 'waiting'))
    return ''
  return t.end !== null ? `${size(t.start)} – ${size(t.end + 1)}` : `from ${size(t.start)}`
}

function threadShare(t: ThreadInfo): number | undefined {
  if (t.end === null)
    return undefined
  return Math.min(1, t.received / Math.max(1, t.end - t.start + 1))
}

const routeName = (id: string | null) => (id ? routeNames.get(id) ?? id : null)

// The routes Settings → Network has on now, for each running download's own choice.
onMounted(() => {
  void loadDownloadRoutes()
})
/** A running download the backend makes can change its route, when there is more than one. */
const canPickRoute = (j: DownloadJob) => !!j.background && j.phase === 'video' && !j.packaging && !!j.route && downloadRoutes.value.length > 1
function routeOptionsFor(j: DownloadJob): { value: RouteMode | '', label: string }[] {
  // The others' route in a word or two: the whole sentence cut the box off on all but the widest screens.
  const general = downloadPrefs.value.route
  const generalLabel = general === 'auto'
    ? 'Automatic'
    : general === 'all'
      ? 'Every route'
      : downloadRoutes.value.find(r => `via:${r.id}` === general)?.label ?? general.slice(4)
  return [
    { value: '', label: `Same as the others (${generalLabel})` },
    ...routeChoices(downloadRoutes.value, j.routePick ?? null),
  ]
}

/** The file as a bar: what was there before this run, then each piece by how far it is. */
function pieceMap(j: DownloadJob) {
  const total = j.total
  if (!total || !j.pieces.length)
    return []
  const cells: { key: string, width: number, fill: number, tone: string }[] = []
  // The backend's pieces cover the whole file, what came before included.
  if (j.resumedFrom && j.pieces[0].start > 0)
    cells.push({ key: 'before', width: j.resumedFrom / total, fill: 1, tone: 'bg-accent' })
  for (const p of j.pieces) {
    const end = p.end ?? total - 1
    const length = end - p.start + 1
    cells.push({
      key: `${p.start}`,
      width: length / total,
      fill: p.state === 'pending' ? 0 : Math.min(1, p.received / length),
      tone: p.state === 'written' ? 'bg-accent' : p.state === 'done' ? 'bg-accent/70' : 'bg-accent/45',
    })
  }
  return cells
}

function iconTone(j: DownloadJob) {
  return j.phase === 'error'
    ? 'bg-danger/12 text-danger'
    : j.phase === 'done'
      ? 'bg-ok/12 text-ok'
      : j.phase === 'paused' || j.phase === 'queued'
        ? 'bg-fg/7 text-fg-muted'
        : 'bg-accent-soft text-accent-300'
}
function iconName(j: DownloadJob) {
  return j.phase === 'error' ? 'i-carbon-warning-alt' : j.phase === 'paused' ? 'i-carbon-pause' : j.phase === 'queued' ? 'i-carbon-time' : j.had ? 'i-carbon-copy-file' : 'i-carbon-checkmark'
}

const anyActive = computed(() => summary.value.running + summary.value.queued > 0)

// ─── Slow steps with nothing to count ────────────────────────────────────────

const now = useNow({ interval: 1000 })
function finishingLine(j: DownloadJob): string {
  const f = j.finishing
  if (!f)
    return ''
  const secs = Math.max(0, Math.round((now.value.getTime() - f.since) / 1000))
  return `${f.progress !== undefined ? `${Math.floor(f.progress * 100)}% · ` : ''}${formatEta(secs)} so far`
}
/** Saved by the page itself, on a computer: the slow path, said once on its card. */
const slowPath = (j: DownloadJob) => !j.background && !isAndroidApp && j.phase === 'video' && !j.packaging

// ─── The list to another install, and back ──────────────────────────────────

const { toast } = useToast()

// ── The queue's order: Move to top, or drag a waiting one where it should go ──

/** A waiting one the backend makes can be moved in its queue. */
const canMove = (j: DownloadJob) => j.phase === 'queued' && !!j.background
const movable = computed(() => listOrder(downloads.values()).filter(canMove))
const dragging = ref<string | null>(null)
/** Where it would land: before the waiting one at this index of `movable` (its length: last). */
const dropAt = ref<number | null>(null)

async function moveTo(j: DownloadJob, to: number) {
  try {
    await moveDownload(j.key, to)
  }
  catch (e: any) {
    toast.error('Could not move it', { detail: e?.message })
  }
}
function dragStart(j: DownloadJob, e: DragEvent) {
  dragging.value = j.key
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', j.key)
  }
}
function dragOver(j: DownloadJob, e: DragEvent) {
  if (!dragging.value || !canMove(j))
    return
  e.preventDefault()
  const i = movable.value.findIndex(x => x.key === j.key)
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  dropAt.value = e.clientY < r.top + r.height / 2 ? i : i + 1
}
function dragEnd() {
  dragging.value = null
  dropAt.value = null
}
async function drop() {
  const key = dragging.value
  const at = dropAt.value
  dragEnd()
  const from = movable.value.findIndex(j => j.key === key)
  if (from < 0 || at === null)
    return
  // Its place among the others: the queue without it.
  const to = from < at ? at - 1 : at
  if (to !== from)
    await moveTo(movable.value[from], to)
}
/** The line where a dragged one would land, above this row (or below the last). */
function dropLine(j: DownloadJob): 'top' | 'bottom' | null {
  if (!dragging.value || dropAt.value === null || !canMove(j))
    return null
  const i = movable.value.findIndex(x => x.key === j.key)
  if (dropAt.value === i)
    return 'top'
  return dropAt.value === movable.value.length && i === movable.value.length - 1 ? 'bottom' : null
}

/** Every failed one again: what kept what came goes on, the rest start over. */
function retryAll() {
  const n = retryAllDownloads()
  if (!n)
    toast('Nothing could be tried again from here', { detail: 'Download those from their posts', icon: 'i-carbon-warning' })
}

/** A running download's own route, from its card. */
async function pickRoute(j: DownloadJob, v: RouteMode | '') {
  try {
    await setDownloadRoute(j.key, v || null)
  }
  catch (e: any) {
    toast.error('Could not change its route', { detail: e?.message })
  }
}
const importInput = ref<HTMLInputElement | null>(null)
async function exportList() {
  const data = exportDownloads()
  const name = `playhound-downloads-${new Date().toISOString().slice(0, 10)}.json`
  try {
    await saveFile(JSON.stringify(data, null, 2), name, { mime: 'application/json' })
  }
  catch (e: any) {
    toast.error('Could not export the list', { detail: e?.message })
  }
}
async function importList(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file)
    return
  try {
    const r = await importDownloads(JSON.parse(await file.text()))
    toast.success(r.added ? `${r.added} download${r.added === 1 ? '' : 's'} added, paused` : 'Nothing new in that list', {
      detail: r.skipped ? `${r.skipped} left out: listed already, or finished with the file there` : 'Resume them, or Resume all',
      icon: 'i-carbon-download',
    })
  }
  catch (err: any) {
    toast.error('That is not a downloads list', { detail: err?.message })
  }
}
const anyBackground = computed(() => [...downloads.values()].some(j => j.background))
</script>

<template>
  <div class="bg-surface-950 flex flex-col h-full min-h-0" data-testid="downloads-view">
    <header class="border-b border-edge shrink-0">
      <div class="flex items-end" :class="compact ? 'px-4 pt-3 pb-2 flex-wrap gap-2' : 'px-6 pt-5 pb-4 gap-3'">
        <div class="flex-1 min-w-0">
          <h1 class="h-view">
            Downloads
          </h1>
          <p class="text-[12.5px] text-fg-muted mt-0.5" data-testid="downloads-headline">
            {{ headline }}
          </p>
        </div>
        <!-- On a phone: a row of its own under the title -->
        <div :class="compact ? 'flex flex-wrap gap-1 basis-full order-1 -ml-2.5' : 'contents'">
          <UiButton
            v-tip="downloadPrefs.paused ? 'Everything goes on as it was' : 'Hold the whole queue. Not Pause all: each download keeps its own state, and they go on as they were.'"
            :variant="downloadPrefs.paused ? 'primary' : 'ghost'"
            :icon="downloadPrefs.paused ? 'i-carbon-play-filled-alt' : 'i-carbon-pause-filled'"
            :aria-pressed="downloadPrefs.paused"
            data-testid="downloads-hold"
            @click="setDownloadsPaused(!downloadPrefs.paused)"
          >
            {{ downloadPrefs.paused ? 'Go on' : 'Pause downloads' }}
          </UiButton>
          <UiButton v-if="anyActive && !downloadPrefs.paused" variant="ghost" icon="i-carbon-pause" @click="pauseAllDownloads()">
            Pause all
          </UiButton>
          <UiButton v-if="summary.paused" variant="ghost" icon="i-carbon-play" @click="resumeAllDownloads()">
            Resume all
          </UiButton>
          <UiButton v-if="summary.failed" variant="ghost" icon="i-carbon-renew" data-testid="downloads-retry-all" @click="retryAll()">
            Retry all ({{ summary.failed }})
          </UiButton>
        </div>
        <div class="shrink-0" :class="compact ? 'flex gap-1 items-center self-start' : 'contents'">
          <UiIconButton icon="i-carbon-export" label="Export list…" size="sm" :disabled="!downloads.size" data-testid="downloads-export" @click="exportList()" />
          <UiIconButton icon="i-carbon-document-import" label="Import list…" size="sm" data-testid="downloads-import" @click="importInput?.click()" />
          <input ref="importInput" type="file" accept=".json,application/json" class="hidden" @change="importList">
          <UiIconButton v-if="compact" icon="i-carbon-settings-adjust" label="Settings" size="sm" :active="settingsShown" data-testid="downloads-settings-toggle" @click="toggleSettings()" />
          <UiButton
            v-else
            :variant="settingsShown ? 'secondary' : 'ghost'"
            icon="i-carbon-settings-adjust"
            :aria-pressed="settingsShown"
            data-testid="downloads-settings-toggle"
            @click="toggleSettings()"
          >
            Settings
          </UiButton>
        </div>
      </div>
    </header>

    <div class="flex flex-1 min-h-0">
      <div class="scroll-y flex-1 min-w-0 overflow-x-hidden">
        <div class="mx-auto flex flex-col max-w-[1040px] animate-rise min-[1800px]:max-w-[1240px] min-[2300px]:max-w-[1440px]" :class="compact ? 'px-4 pb-8 pt-3 gap-4' : 'px-6 pb-[240px] pt-5 gap-5'">
          <!-- On a phone, how downloads go opens here -->
          <UiCollapse v-if="compact" :open="phoneSettings">
            <div class="p-4 card">
              <DownloadSettings />
            </div>
          </UiCollapse>

          <!-- The totals -->
          <section class="card grid overflow-hidden" :class="compact ? 'grid-cols-2' : 'grid-cols-4'" aria-label="Totals" data-testid="downloads-totals">
            <div
              v-for="(t, i) in totals"
              :key="t.id"
              class="flex flex-col gap-0.5 min-w-0"
              :class="[compact ? 'px-3.5 py-3' : 'px-4 py-3.5', i > 0 && !(compact && i === 2) ? 'border-l border-edge' : '', compact && i >= 2 ? 'border-t border-edge' : '']"
              :data-testid="`downloads-total-${t.id}`"
            >
              <span class="eyebrow truncate">{{ t.label }}</span>
              <div class="flex gap-2 items-baseline justify-between">
                <span class="text-[22px] tracking-[-0.02em] font-semibold num truncate" :class="t.tone">{{ t.value }}</span>
                <UiButton
                  v-if="t.id === 'done' && summary.done"
                  size="xs"
                  variant="ghost"
                  icon="i-carbon-clean"
                  data-testid="downloads-clear"
                  @click="clearFinishedDownloads()"
                >
                  Clear
                </UiButton>
              </div>
              <span class="text-[11.5px] text-fg-muted" :class="compact ? '' : 'truncate'">{{ t.sub }}<template v-if="'failed' in t && t.failed"><template v-if="t.sub"> · </template><span class="text-danger">{{ t.failed }} failed</span></template></span>
            </div>
          </section>

          <div v-if="downloadPrefs.paused" class="text-[12.5px] px-4 py-3 border border-warn/30 rounded-[var(--radius-md)] bg-warn/8 flex gap-3 items-center" role="status" data-testid="downloads-held">
            <span class="i-carbon-pause-filled text-[16px] text-warn shrink-0" />
            <span class="text-fg-muted flex-1">Downloads are paused. Nothing downloads until you go on; each keeps its place, and the ones that were running wait at the front of the queue.</span>
            <UiButton size="xs" variant="primary" icon="i-carbon-play-filled-alt" @click="setDownloadsPaused(false)">
              Go on
            </UiButton>
          </div>

          <div v-for="q in quotaLines" :key="q.label" class="text-[12.5px] px-4 py-3 border border-warn/30 rounded-[var(--radius-md)] bg-warn/8 flex gap-3 items-center" role="status" data-testid="downloads-quota">
            <span class="i-carbon-warning-alt text-[16px] text-warn shrink-0" />
            <span class="text-fg-muted flex-1">{{ q.text }}</span>
          </div>

          <p v-if="anyBackground" class="text-[12px] text-fg-muted flex gap-2 items-center" data-testid="downloads-background">
            <span class="i-carbon-cloud-download text-[15px] text-accent-300 shrink-0" />
            Saving in the background: these keep going with this page closed, and one that was running when playhound closed goes on at the next start.
          </p>

          <UiEmpty
            v-if="!groups.length"
            icon="i-carbon-download"
            title="No downloads"
            description="Download a video from an EroScripts post and you can follow it here, connection by connection."
          />

          <section v-for="g in groups" :key="g.id" class="flex flex-col gap-2" :data-testid="`downloads-${g.id}`">
            <button
              type="button"
              class="eyebrow focusable rounded-[var(--radius-sm)] flex gap-1.5 items-center self-start hover:text-fg"
              :aria-expanded="!isFolded(g.id)"
              :data-testid="`downloads-fold-${g.id}`"
              @click="toggleGroup(g.id)"
            >
              <span class="i-carbon-chevron-right text-[12px] transition-transform" :class="isFolded(g.id) ? '' : 'rotate-90'" />
              {{ g.label }} <span class="text-fg-faint num">· {{ g.jobs.length }}</span>
              <UiBadge v-if="'held' in g && g.held" v-tip="quotaTipFor(g.jobs.find(j => j.waitUntil)?.waitFor)" size="xs" tone="warn" icon="i-carbon-warning-alt" class="ml-1" data-testid="downloads-quota-held">
                {{ g.held === g.jobs.length ? 'all' : g.held }} held by quota
              </UiBadge>
            </button>

            <UiCollapse :open="!isFolded(g.id)">
              <!-- Running ones: a card each -->
              <div v-if="g.id === 'running'" class="flex flex-col gap-2">
                <article
                  v-for="j in g.jobs"
                  :key="j.key"
                  class="p-4 card flex flex-col gap-2.5"
                  :data-phase="j.phase"
                >
                  <div class="flex gap-3 items-start" :class="compact ? 'flex-wrap gap-y-1' : ''">
                    <div class="mt-0.5 rounded-[var(--radius-md)] center shrink-0 h-9 w-9" :class="iconTone(j)">
                      <UiSpinner :size="15" />
                    </div>
                    <div class="flex flex-1 flex-col gap-0.5 min-w-0">
                      <span v-tip="j.saved ?? j.title" class="text-[13px] text-fg font-medium truncate">{{ j.title }}</span>
                      <span v-if="j.topicTitle && j.topicTitle !== j.title" class="text-[11.5px] text-fg-faint truncate">{{ j.topicTitle }}</span>
                      <span class="text-[12px] text-fg-muted break-words">{{ status(j) }}</span>
                    </div>
                    <div class="flex shrink-0 flex-wrap gap-1 items-center justify-end" :class="compact ? 'basis-full' : ''">
                      <UiButton size="xs" variant="ghost" icon="i-carbon-pause" :disabled="j.finishing?.step === 'saving'" @click="pauseDownload(j.key)">
                        Pause
                      </UiButton>
                      <UiButton v-tip="j.finishing?.step === 'saving' ? 'All of it came: it is being saved' : undefined" size="xs" variant="ghost" :disabled="j.finishing?.step === 'saving'" @click="cancelDownload(j.key)">
                        Cancel
                      </UiButton>
                    </div>
                  </div>

                  <!-- How far: the bar and the numbers -->
                  <template v-if="j.finishing">
                    <UiProgress :value="j.finishing.progress" data-testid="download-finishing" />
                    <span class="text-[11.5px] text-fg-muted num">{{ finishingLine(j) }}</span>
                  </template>
                  <UiProgress v-else-if="j.verifying" :value="j.verifyProgress ?? undefined" tone="ok" data-testid="download-verifying" />
                  <template v-else>
                    <UiProgress :value="jobProgress(j) ?? undefined" />
                    <div v-if="j.phase === 'video' && !j.packaging" class="text-[11.5px] text-fg-muted flex flex-wrap gap-x-4 gap-y-1 items-center">
                      <span class="num">{{ progressLine(j) }}</span>
                      <span v-if="j.route" class="text-fg-faint break-words" data-testid="download-route">Route: {{ j.route }}</span>
                      <div v-if="canPickRoute(j)" class="max-w-full w-[260px]">
                        <UiSelect
                          :model-value="j.routePick ?? ''"
                          :options="routeOptionsFor(j)"
                          aria-label="This download's route"
                          data-testid="download-route-pick"
                          @update:model-value="pickRoute(j, $event)"
                        />
                      </div>
                      <span v-if="slowPath(j)" v-tip="'The browser writes to a .crswap file and reads the whole file through again when it closes it. Library folders go through the app instead.'" class="text-fg-faint">Saved by the page: the slow path</span>
                    </div>

                    <!-- Its connections and pieces, folded under one line -->
                    <template v-if="hasDetails(j)">
                      <button
                        type="button"
                        class="text-[11.5px] text-fg-muted focusable rounded-[var(--radius-sm)] flex gap-1.5 items-center self-start hover:text-fg"
                        :aria-expanded="openDetails.has(j.key)"
                        data-testid="download-details-toggle"
                        @click="toggleDetails(j.key)"
                      >
                        <span class="i-carbon-chevron-right text-[11px] transition-transform" :class="openDetails.has(j.key) ? 'rotate-90' : ''" />
                        {{ connectionsLine(j) }}
                        <span v-if="retrying(j)" class="text-warn">· {{ retrying(j) }} trying again</span>
                      </button>
                      <UiCollapse :open="openDetails.has(j.key)">
                        <div class="pt-1 flex flex-col gap-2.5">
                          <div
                            v-if="pieceMap(j).length > 1"
                            class="rounded-full bg-surface-700 flex h-2 w-full overflow-hidden"
                            role="img"
                            :aria-label="`The file's pieces: ${j.pieces.filter(p => p.state === 'written').length} of ${j.pieces.length} saved`"
                            data-testid="download-pieces"
                          >
                            <div
                              v-for="c in pieceMap(j)"
                              :key="c.key"
                              class="h-full relative overflow-hidden"
                              :style="{ width: `${c.width * 100}%` }"
                            >
                              <div class="transition-[width] inset-y-0 left-0 absolute duration-300" :class="c.tone" :style="{ width: `${c.fill * 100}%` }" />
                            </div>
                          </div>

                          <div v-if="j.threads.length" class="pt-2 border-t border-edge flex flex-col gap-1.5" data-testid="download-threads">
                            <div
                              v-for="t in j.threads"
                              :key="t.id"
                              class="text-[11.5px] gap-x-3 grid items-center"
                              :class="compact ? 'grid-cols-[auto_1fr_auto]' : 'grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_minmax(80px,0.8fr)_auto]'"
                              :data-state="t.state"
                            >
                              <span class="text-[10.5px] font-semibold num px-1.5 py-0.5 rounded-[var(--radius-sm)]" :class="threadTone(t)">#{{ t.id + 1 }}</span>
                              <span class="text-fg-muted truncate">
                                {{ THREAD_WORDS[t.state] }}<template v-if="t.state === 'retrying'"> (try {{ t.attempt }}){{ t.error ? `: ${t.error}` : '' }}</template><template v-else-if="t.state === 'waiting' && t.error">: {{ t.error }}</template>
                                <template v-if="t.route && routeName(t.route)"> · via {{ routeName(t.route) }}</template>
                                <template v-if="(t.carried ?? 0) > 1"> · piece {{ t.carried }} on one connection</template>
                              </span>
                              <span v-if="!compact" class="text-fg-faint num truncate">{{ threadRange(t) }}</span>
                              <UiProgress v-if="!compact" :value="t.state === 'receiving' || t.state === 'retrying' ? threadShare(t) : t.state === 'done' ? 1 : 0" :tone="t.state === 'retrying' ? 'warn' : 'accent'" />
                              <span class="text-fg-muted num text-right whitespace-nowrap">{{ t.speed ? formatSpeed(t.speed) : '' }}</span>
                            </div>
                          </div>
                        </div>
                      </UiCollapse>
                    </template>
                  </template>
                  <p v-if="j.note" class="text-[11.5px] text-fg-faint">
                    {{ j.note }}
                  </p>
                </article>
              </div>

              <!-- The rest: rows in one card -->
              <div v-else class="card overflow-hidden">
                <article
                  v-for="(j, i) in g.jobs"
                  :key="j.key"
                  class="px-3.5 py-2.5 flex flex-col gap-2 relative"
                  :class="[i ? 'border-t border-edge' : '', dragging === j.key ? 'opacity-50' : '']"
                  :data-phase="j.phase"
                  :draggable="canMove(j)"
                  :data-testid="canMove(j) ? 'download-queued' : undefined"
                  @dragstart="canMove(j) && dragStart(j, $event)"
                  @dragover="dragOver(j, $event)"
                  @drop.prevent="drop()"
                  @dragend="dragEnd()"
                >
                  <div v-if="dropLine(j)" class="bg-accent h-0.5 pointer-events-none inset-x-2 absolute" :class="dropLine(j) === 'top' ? '-top-px' : '-bottom-px'" />
                  <div class="flex gap-3 items-center" :class="compact ? 'flex-wrap gap-y-1' : ''">
                    <span v-if="canMove(j)" v-tip="'Drag to change its place in the queue'" class="i-carbon-draggable text-[14px] text-fg-faint shrink-0 cursor-grab" aria-hidden="true" />
                    <div class="rounded-[var(--radius-md)] center shrink-0 h-7 w-7" :class="iconTone(j)">
                      <span class="text-[14px]" :class="iconName(j)" />
                    </div>
                    <div class="flex flex-1 flex-col min-w-0">
                      <span class="flex gap-1.5 min-w-0 items-center">
                        <span v-tip="j.saved ?? j.title" class="text-[12.5px] text-fg font-medium truncate">{{ j.saved ?? j.title }}</span>
                        <UiBadge v-if="j.phase === 'queued' && j.waitUntil" v-tip="quotaTipFor(j.waitFor)" size="xs" tone="warn" data-testid="download-quota-tag">{{ j.waitFor ?? 'Host' }} quota</UiBadge>
                      </span>
                      <span class="text-[11.5px] break-words" :class="j.phase === 'error' ? 'text-danger' : j.phase === 'queued' && j.waitUntil ? 'text-warn' : 'text-fg-muted'" :data-held="j.phase === 'queued' && j.waitUntil ? '' : undefined">{{ status(j) }}</span>
                      <span v-if="j.phase === 'done' && j.verified?.text" class="text-[11px] text-ok flex gap-1 items-center" data-testid="download-verified">
                        <span class="i-carbon-security text-[12px]" />Checked: {{ j.verified.text }}
                      </span>
                      <span v-if="j.note" class="text-[11px] text-fg-faint">{{ j.note }}</span>
                      <span v-if="j.postUrl && !isActive(j) && j.phase !== 'done'" class="text-[11.5px] flex flex-wrap gap-x-3 items-center" data-testid="download-post">
                        <a :href="j.postUrl" target="_blank" rel="noopener" class="text-accent-300 focusable rounded inline-flex gap-1 items-center hover:underline">
                          Open its post<span class="i-carbon-launch text-[11px]" />
                        </a>
                        <button type="button" class="text-fg-muted focusable rounded inline-flex gap-1 items-center hover:text-fg" @click="copyText(j.postUrl)">
                          <span class="i-carbon-copy text-[11px]" />Copy link
                        </button>
                      </span>
                    </div>
                    <div class="flex shrink-0 flex-wrap gap-1 items-center justify-end" :class="compact && j.phase !== 'done' ? 'basis-full' : ''">
                      <template v-if="isActive(j)">
                        <UiIconButton
                          v-if="canMove(j) && (j.queuePosition ?? 1) > 1"
                          icon="i-carbon-up-to-top"
                          label="Move to top: next to start"
                          size="xs"
                          data-testid="download-move-top"
                          @click="moveTo(j, 0)"
                        />
                        <UiButton size="xs" variant="ghost" icon="i-carbon-pause" @click="pauseDownload(j.key)">
                          Pause
                        </UiButton>
                        <UiButton size="xs" variant="ghost" @click="cancelDownload(j.key)">
                          Cancel
                        </UiButton>
                      </template>
                      <template v-else-if="canResume(j)">
                        <UiButton size="xs" variant="primary" icon="i-carbon-play" @click="resumeDownload(j.key)">
                          Resume
                        </UiButton>
                        <UiButton v-if="j.phase === 'error'" size="xs" variant="ghost" icon="i-carbon-renew" @click="retryDownload(j.key)">
                          Start over
                        </UiButton>
                        <UiIconButton icon="i-carbon-trash-can" label="Discard: remove what came" size="xs" @click="dismissDownload(j.key)" />
                      </template>
                      <template v-else>
                        <UiButton v-if="j.phase === 'error' && j.retryable !== false" size="xs" icon="i-carbon-renew" @click="retryDownload(j.key)">
                          {{ j.written ? 'Start over' : 'Retry' }}
                        </UiButton>
                        <UiButton
                          v-if="j.had"
                          v-tip="'Fetch it after all: saved beside the one there as a copy, Name (2)'"
                          size="xs"
                          variant="ghost"
                          icon="i-carbon-download"
                          data-testid="download-anyway"
                          @click="downloadAnyway(j.key)"
                        >
                          Download anyway
                        </UiButton>
                        <UiIconButton icon="i-carbon-close" :label="j.phase === 'error' ? 'Dismiss' : 'Clear'" size="xs" @click="dismissDownload(j.key)" />
                      </template>
                    </div>
                  </div>
                  <UiProgress v-if="keptProgress(j) !== null" :value="keptProgress(j)!" :tone="j.phase === 'error' ? 'danger' : 'info'" />
                </article>
              </div>
            </UiCollapse>
          </section>
        </div>
      </div>

      <!-- How downloads go: the sidebar -->
      <aside v-if="!compact && sidebar" class="scroll-y border-l border-edge bg-surface-900/40 shrink-0 w-[300px]" data-testid="downloads-sidebar">
        <div class="p-4 flex flex-col gap-4">
          <div class="flex gap-2 items-center justify-between">
            <h2 class="text-[13px] text-fg font-semibold">
              Download settings
            </h2>
            <UiIconButton icon="i-carbon-close" label="Hide settings" size="xs" @click="sidebar = false" />
          </div>
          <DownloadSettings />
        </div>
      </aside>
    </div>
  </div>
</template>
