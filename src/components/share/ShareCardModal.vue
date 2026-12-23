<script setup lang="ts">
import type { FrameGrabber } from './cardFrames'
import type { CardSource } from './cardSource'
import type { CardAssets, CardReport, Pic, Shot } from './drawCard'
import type { AxesLook, CardLogo, CardPicture, CardPrefs, CardSize, CardStyle, HeatPalette, StatId } from '~/lib/shareCard'
import { computed, onBeforeUnmount, ref, shallowReactive, shallowRef, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import UiTabs from '~/components/ui/UiTabs.vue'
import { countMoment } from '~/composables/achievementEvents'
import { toast } from '~/composables/useToast'
import { KEYS } from '~/lib/persist'
import { isAndroidApp, isTouchOnly } from '~/lib/platform'
import { getStrip } from '~/lib/previews'
import { CARD_LANES, CARD_LOGOS, CARD_PICTURES, CARD_SCALE, CARD_SIZES, CARD_STATS, CARD_STYLES, cardFileName, defaultMoments, heatScale, moveLane, normaliseCardPrefs, PALETTES, speedRange } from '~/lib/shareCard'
import { useLibraryStore } from '~/stores/libraryStore'
import { useUiStore } from '~/stores/uiStore'
import { loadCardAssets } from './cardAssets'
import { copyPng, savePngAs, writePng } from './cardExport'
import { openGrabber } from './cardFrames'
import { loadCardSource } from './cardSource'
import CardTimeline from './CardTimeline.vue'
import { cardLaneData, drawCard } from './drawCard'

/**
 * "Share card…": a picture of a script for its forum post. Pick a look and a
 * size, which rows the card stacks (in what order) and which numbers it
 * shows, fix the title, the creator and the tags, pick the moments of the
 * video it shows, then copy it or save it. The preview is the export, drawn
 * at the same size. Everything but the title, the creator and the tags (which
 * belong to this video) is remembered for the next card.
 */
const ui = useUiStore()
const library = useLibraryStore()

const open = computed({
  get: () => !!ui.shareCard,
  set: (v) => {
    if (!v)
      ui.shareCard = null
  },
})

function readPrefs(): CardPrefs & { v: number } {
  try {
    return normaliseCardPrefs(JSON.parse(localStorage.getItem(KEYS.shareCard.key) ?? 'null'))
  }
  catch {
    return normaliseCardPrefs(null)
  }
}
const prefs = ref(readPrefs())
watch(prefs, (p) => {
  try {
    localStorage.setItem(KEYS.shareCard.key, JSON.stringify(p))
  }
  catch {}
}, { deep: true })

const source = shallowRef<CardSource | null>(null)
const assets = shallowRef<CardAssets | null>(null)
const loading = ref(false)
const failed = ref(false)
const title = ref('')
const creator = ref('')
/** The pills on the card, in the order they were picked. */
const tags = ref<string[]>([])
const MAX_TAGS = 6
/** A tag being typed. */
const tagDraft = ref('')
/** A folder to save next to the video, when the library can write there. */
const canSaveBeside = ref(false)
const busy = ref<'copy' | 'save' | 'saveAs' | 'share' | null>(null)

type Tab = 'style' | 'rows' | 'numbers' | 'header' | 'pictures'
const tab = ref<Tab>('style')
const tabs: { value: Tab, label: string }[] = [
  { value: 'style', label: 'Style' },
  { value: 'rows', label: 'Rows' },
  { value: 'numbers', label: 'Numbers' },
  { value: 'header', label: 'Header' },
  { value: 'pictures', label: 'Pictures' },
]

// ─── Frames ──────────────────────────────────────────────────────────────────

/**
 * Where the frames come from: a hidden video of our own ('ready'), only the
 * picture in the player ('player'), or nothing ('none').
 */
const frameState = ref<'idle' | 'opening' | 'ready' | 'player' | 'none'>('idle')
const grabber = shallowRef<FrameGrabber | null>(null)
/** The card's moments in seconds: the first is also the background. */
const moments = ref<number[]>([])
const activeMoment = ref(0)
/**
 * The full-size frame for each moment, by its place in `moments`, and the
 * time it is from: kept until a moved moment's new frame is in, so the card
 * never shows a gap while one loads.
 */
const pics = shallowReactive(new Map<number, { pic: Pic, sec: number }>())
/** The player's own picture, when that is all there is. */
const playerPic = shallowRef<Pic | null>(null)
/** Small frames for the timeline row, when the library has no previews. */
const thumbs = ref<[number, string][]>([])
const durationSec = computed(() => grabber.value?.duration || (source.value?.durationMs ?? 0) / 1000)

function dropFrames() {
  grabber.value?.dispose()
  grabber.value = null
  pics.clear()
  playerPic.value = null
  thumbs.value = []
  moments.value = []
  activeMoment.value = 0
  frameState.value = 'idle'
}

const preview = ref<HTMLCanvasElement | null>(null)
const card = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(10, 10) : null

let seq = 0
watch(() => ui.shareCard, async (target) => {
  const mine = ++seq
  source.value = null
  dropFrames()
  failed.value = false
  canSaveBeside.value = false
  if (!target)
    return
  loading.value = true
  try {
    const [src, a] = await Promise.all([loadCardSource(target), loadCardAssets()])
    if (mine !== seq)
      return
    assets.value = a
    source.value = src
    failed.value = !src
    resetText()
    if (src)
      void openFrames(src, mine)
    if (src?.video)
      canSaveBeside.value = !!await library.writableDirOf(src.video, false)
  }
  catch (err) {
    console.warn('Share card', err)
    failed.value = true
  }
  finally {
    if (mine === seq)
      loading.value = false
  }
}, { immediate: true })
onBeforeUnmount(dropFrames)

/** The title, the creator and the tags as the video has them. */
function resetText() {
  title.value = source.value?.title ?? ''
  creator.value = source.value?.creator ?? ''
  tags.value = []
  tagDraft.value = ''
}

async function openFrames(src: CardSource, mine: number) {
  frameState.value = 'opening'
  const media = await src.media().catch(() => null)
  const g = media ? await openGrabber(media) : null
  if (mine !== seq) {
    g?.dispose()
    return
  }
  if (g) {
    grabber.value = g
    moments.value = defaultMoments(g.duration, src.startSec)
    frameState.value = 'ready'
    void wantPics()
    void grabThumbs(g, src, mine)
    return
  }
  // No frames of our own: the picture in the player, if it shows this.
  playerPic.value = src.playerFrame ? await src.playerFrame().catch(() => null) : null
  if (mine !== seq)
    return
  moments.value = [src.startSec ?? 0]
  frameState.value = playerPic.value ? 'player' : 'none'
}

/** The timeline's row of frames, when the library has no scrub previews for it. */
async function grabThumbs(g: FrameGrabber, src: CardSource, mine: number) {
  if (src.preview && getStrip(src.preview))
    return
  const n = 12
  for (let i = 0; i < n; i++) {
    // The card's own frames go first.
    for (let wait = 0; missing() >= 0 && wait < 100; wait++)
      await new Promise(r => setTimeout(r, 150))
    if (mine !== seq)
      return
    const t = ((i + 0.5) / n) * g.duration
    const pic = await g.grab(t, 192)
    if (mine !== seq || !pic)
      return
    thumbs.value = [...thumbs.value, [t, (pic.img as HTMLCanvasElement).toDataURL('image/jpeg', 0.7)]]
  }
}

const strip = computed(() => (source.value?.preview ? getStrip(source.value.preview) : null))

/** The moments the card shows now. */
function needed(): number[] {
  const n = prefs.value.picture === 'four' ? 4 : 1
  return moments.value.slice(0, prefs.value.frame || prefs.value.picture !== 'none' ? n : 0)
}

/** The first moment whose frame is not in (or is from where it was before it moved); -1 for none. */
function missing() {
  return needed().findIndex((t, i) => pics.get(i)?.sec !== t)
}

let fetching = false
/** Grab every moment the card shows that is not in yet, and let go of the rest. */
async function wantPics() {
  const g = grabber.value
  if (!g || fetching)
    return
  fetching = true
  try {
    for (;;) {
      const n = needed().length
      for (const i of [...pics.keys()]) {
        if (i >= n)
          pics.delete(i)
      }
      const i = missing()
      if (i < 0 || grabber.value !== g)
        break
      const sec = moments.value[i]
      const pic = await g.grab(sec, 1600, 'card')
      if (!pic || grabber.value !== g)
        break
      pics.set(i, { pic, sec })
    }
  }
  finally {
    fetching = false
  }
}
watch(() => [prefs.value.picture, prefs.value.frame], () => void wantPics())

/** A live frame for the timeline's preview. */
async function peek(sec: number): Promise<string | null> {
  const pic = await grabber.value?.grab(sec, 352, 'peek')
  return pic ? (pic.img as HTMLCanvasElement).toDataURL('image/jpeg', 0.75) : null
}

/** A pin let go: its frame for the card. */
function onCommit() {
  void wantPics()
}

const background = computed<Pic | null>(() => {
  if (!prefs.value.frame)
    return null
  if (frameState.value === 'player')
    return playerPic.value
  return pics.get(0)?.pic ?? null
})

const shots = computed<Shot[]>(() => {
  if (prefs.value.picture === 'none')
    return []
  if (frameState.value === 'player')
    return playerPic.value ? [{ pic: playerPic.value, atMs: (moments.value[0] ?? 0) * 1000 }] : []
  const out: Shot[] = []
  needed().forEach((_, i) => {
    const p = pics.get(i)
    if (p)
      out.push({ pic: p.pic, atMs: p.sec * 1000 })
  })
  return out
})

const framesOk = computed(() => frameState.value === 'ready' || frameState.value === 'player')
const pictureOptions = computed(() => CARD_PICTURES
  .filter(p => p.id !== 'four' || frameState.value !== 'player')
  .map(p => ({ value: p.id as CardPicture, label: p.label })))
/** What the card asks for, put back when frames turn out not to be there. */
const picture = computed({
  get: () => (frameState.value === 'player' && prefs.value.picture === 'four' ? 'one' : prefs.value.picture),
  set: (v: CardPicture) => (prefs.value.picture = v),
})
const timelineHint = computed(() => {
  if (frameState.value === 'opening')
    return 'Opening the video…'
  if (frameState.value === 'player')
    return 'Picking moments is not available for this video: the card uses the picture in the player.'
  if (frameState.value === 'none')
    return 'Pictures are not available for this video.'
  const verb = isTouchOnly ? 'Tap' : 'Click'
  if (prefs.value.picture === 'four')
    return `${verb} or drag to place each picture. Picture 1 is also the background.`
  return `${verb} or drag to pick the moment the card shows.`
})

// ─── Rows, numbers, header ───────────────────────────────────────────────────

const hasChapters = computed(() => (source.value?.chapters.length ?? 0) > 1)
/** Shown off when there are none, without forgetting the choice for scripts that have them. */
const showChapters = computed({
  get: () => hasChapters.value && prefs.value.chapters,
  set: (v) => {
    prefs.value.chapters = v
  },
})

/** What this script can fill: a row it cannot is greyed out (and left off the card). */
const laneData = computed(() => (source.value ? cardLaneData(source.value) : null))
const laneRows = computed(() => prefs.value.lanes.map((l) => {
  const def = CARD_LANES.find(d => d.id === l.id)!
  const has = laneData.value?.[l.id] ?? true
  const hint = has ? def.hint : l.id === 'axes' ? 'This script has one axis' : 'Nothing to show for this script'
  return { ...l, label: def.label, hint, has }
}))
function setLane(i: number, on: boolean) {
  prefs.value.lanes[i].on = on
}
function shiftLane(i: number, by: number) {
  prefs.value.lanes = moveLane(prefs.value.lanes, i, by)
}

function statOn(id: StatId) {
  return prefs.value.stats.includes(id)
}
function toggleStat(id: StatId) {
  const on = new Set(prefs.value.stats)
  if (on.has(id))
    on.delete(id)
  else
    on.add(id)
  prefs.value.stats = CARD_STATS.map(s => s.id).filter(s => on.has(s))
}

/** The video's tags not on the card yet, to add with a click. */
const tagSuggestions = computed(() => (source.value?.tags ?? []).filter(t => !tags.value.some(p => p.toLowerCase() === t.toLowerCase())))
function addTag(raw: string) {
  for (const part of raw.split(',')) {
    const t = part.trim().replace(/\s+/g, ' ').slice(0, 24)
    if (t && tags.value.length < MAX_TAGS && !tags.value.some(p => p.toLowerCase() === t.toLowerCase()))
      tags.value = [...tags.value, t]
  }
}
function addDraft() {
  addTag(tagDraft.value)
  tagDraft.value = ''
}
function removeTag(t: string) {
  tags.value = tags.value.filter(p => p !== t)
}

/** Everything back as it starts: the looks and choices, and the words from the video. */
function resetAll() {
  prefs.value = normaliseCardPrefs(null)
  resetText()
}

// ─── Drawing ─────────────────────────────────────────────────────────────────

const size = computed(() => CARD_SIZES[prefs.value.size])
const mainActions = computed(() => source.value?.axes[0]?.actions ?? [])
const scale = computed(() => heatScale(prefs.value.palette, prefs.value.fit ? speedRange(mainActions.value) : null))
const report = shallowRef<CardReport | null>(null)

function render() {
  const src = source.value
  if (!card || !src || !assets.value)
    return
  report.value = drawCard(card, {
    title: title.value.trim() || src.title || 'Untitled',
    creator: creator.value,
    tags: tags.value,
    durationMs: src.durationMs,
    axes: src.axes,
    chapters: src.chapters,
  }, { ...assets.value, frame: background.value, shots: shots.value }, { ...prefs.value, picture: picture.value })
  const c = preview.value
  if (!c)
    return
  c.width = card.width
  c.height = card.height
  c.getContext('2d')?.drawImage(card, 0, 0)
}

let raf = 0
watch([source, assets, title, creator, tags, prefs, background, shots, picture, preview], () => {
  cancelAnimationFrame(raf)
  raf = requestAnimationFrame(render)
}, { deep: true })
onBeforeUnmount(() => cancelAnimationFrame(raf))

/** What the card had to leave out, in a line under the preview. */
const fitNote = computed(() => {
  const r = report.value
  if (!r)
    return ''
  const notes: string[] = []
  if (r.squeezed)
    notes.push(`The rows are squeezed at this size: ${prefs.value.size === 'tall' ? 'turn some off' : 'a bigger size or fewer rows'} reads better.`)
  if (r.droppedStats.length) {
    const names = r.droppedStats.map(id => CARD_STATS.find(s => s.id === id)?.label ?? id)
    notes.push(`No room for ${names.join(', ')}.`)
  }
  if (r.droppedTags)
    notes.push(r.droppedTags === 1 ? 'One tag does not fit.' : `${r.droppedTags} tags do not fit.`)
  return notes.join(' ')
})

async function png(): Promise<Blob> {
  render()
  if (!card)
    throw new Error('No canvas')
  return card.convertToBlob({ type: 'image/png' })
}

const fileName = computed(() => cardFileName(source.value?.videoName || title.value))

async function copy() {
  busy.value = 'copy'
  try {
    await copyPng(png())
    countMoment('share-card')
    toast.success('Card copied', { detail: 'Paste it into your post', icon: 'i-carbon-copy' })
  }
  catch {
    toast.error('Could not copy the image', { detail: 'Save it instead' })
  }
  finally {
    busy.value = null
  }
}

async function saveBeside() {
  const video = source.value?.video
  if (!video)
    return
  busy.value = 'save'
  try {
    const dir = await library.writableDirOf(video, true)
    if (!dir) {
      toast.error('No permission to save in that folder')
      return
    }
    await writePng(dir, fileName.value, await png())
    countMoment('share-card')
    toast.success('Card saved next to the video', { detail: fileName.value, icon: 'i-carbon-image' })
  }
  catch {
    toast.error('Could not save the card')
  }
  finally {
    busy.value = null
  }
}

/** The Android app: the share sheet, which posts, sends or saves it wherever the user likes. */
async function share() {
  busy.value = 'share'
  try {
    const { shareFile } = await import('~/lib/android/app')
    await shareFile(await png(), fileName.value, 'Share card')
  }
  catch (err) {
    toast.error('Could not share the card', { detail: (err as Error)?.message })
  }
  finally {
    busy.value = null
  }
}

/**
 * The Android app: into the video's folder when the library can write
 * there, else wherever the user picks on Android's Save as screen.
 */
function saveOnPhone() {
  return canSaveBeside.value ? saveBeside() : saveAs()
}

async function saveAs() {
  busy.value = 'saveAs'
  try {
    const video = source.value?.video
    const dir = video ? await library.writableDirOf(video, false) : null
    const saved = await savePngAs(await png(), fileName.value, dir)
    if (saved.kind !== 'cancelled')
      countMoment('share-card')
    if (saved.kind === 'saved')
      toast.success('Card saved', { detail: saved.name, icon: 'i-carbon-image' })
  }
  catch {
    toast.error('Could not save the card')
  }
  finally {
    busy.value = null
  }
}

const styleOptions = CARD_STYLES.map(s => ({ value: s.id as CardStyle, label: s.label }))
const sizeOptions = (Object.keys(CARD_SIZES) as CardSize[]).map(id => ({ value: id, label: CARD_SIZES[id].label }))
const paletteOptions = PALETTES.map(p => ({ value: p.id as HeatPalette, label: p.label }))
const logoOptions = CARD_LOGOS.map(l => ({ value: l.id as CardLogo, label: l.label }))
const axesLookOptions: { value: AxesLook, label: string }[] = [
  { value: 'heat', label: 'Speed colours' },
  { value: 'line', label: 'Motion line' },
]
const styleNote = computed(() => CARD_STYLES.find(s => s.id === prefs.value.style)?.note ?? '')
/** How big the forum shows it: 690 wide at most. */
const sizeNote = computed(() => `${690} × ${Math.round((690 * size.value.h) / size.value.w)} in a forum post`)
</script>

<template>
  <UiModal
    v-model:open="open"
    title="Share card"
    subtitle="A picture of the script to post with it"
    icon="i-carbon-image"
    width="900px"
  >
    <div class="flex flex-col gap-3">
      <div class="share-stage rounded-[var(--radius-lg)] center min-h-[200px] relative overflow-hidden">
        <canvas
          v-show="source"
          ref="preview"
          class="share-preview"
          :style="{ aspectRatio: `${size.w} / ${size.h}` }"
          role="img"
          :aria-label="`${title} share card`"
        />
        <div v-if="loading" class="text-fg-muted flex gap-2 items-center">
          <UiSpinner /> <span class="text-[12.5px]">Reading the script…</span>
        </div>
        <p v-else-if="failed" class="text-[12.5px] text-fg-muted">
          There is no script to make a card from.
        </p>
      </div>
      <p v-if="source && fitNote" class="hint flex gap-1.5 items-start" role="status">
        <span class="i-carbon-information text-[13px] mt-px shrink-0" />{{ fitNote }}
      </p>

      <template v-if="source">
        <UiTabs v-model="tab" :tabs="tabs" />
        <div class="min-h-[214px]">
          <!-- Style: the look, the size, the colours. -->
          <div v-if="tab === 'style'" class="gap-x-6 gap-y-3 grid grid-cols-1 md:grid-cols-2">
            <div class="flex flex-col gap-1.5 min-w-0">
              <span class="label">Look</span>
              <UiSegmented v-model="prefs.style" :options="styleOptions" block />
              <span class="hint">{{ styleNote }}</span>
            </div>
            <div class="flex flex-col gap-1.5 min-w-0">
              <span class="label">Size</span>
              <UiSegmented v-model="prefs.size" :options="sizeOptions" block />
              <span class="hint">{{ sizeNote }}</span>
            </div>
            <div class="flex flex-col gap-1.5 min-w-0">
              <UiSelect v-model="prefs.palette" label="Speed colours" :options="paletteOptions" />
              <UiSwitch
                v-model="prefs.fit"
                class="mt-1.5"
                size="sm"
                label="Fit colours to this script"
                hint="Stretch the colours over its own speeds, so even an all-fast script shows its shape"
              />
            </div>
            <div class="flex flex-col gap-2.5 min-w-0 md:pt-6">
              <UiSwitch
                v-model="prefs.legend"
                size="sm"
                label="Speed key"
                hint="A slow-to-fast bar, so readers know what the colours mean"
              />
            </div>
          </div>

          <!-- Rows: which, and in what order. -->
          <div v-else-if="tab === 'rows'" class="gap-x-6 gap-y-3 grid grid-cols-1 md:grid-cols-[1fr_250px]">
            <TransitionGroup tag="ul" name="t-list" class="flex flex-col gap-1 min-w-0 relative" aria-label="Rows, top to bottom">
              <li
                v-for="(lane, i) in laneRows"
                :key="lane.id"
                class="px-2.5 py-1.5 well flex gap-2 items-center"
                :class="{ 'opacity-55': !lane.has }"
              >
                <div class="flex flex-1 flex-col min-w-0">
                  <span class="text-[13px] text-fg">{{ lane.label }}</span>
                  <span class="hint truncate">{{ lane.hint }}</span>
                </div>
                <UiIconButton icon="i-carbon-chevron-up" label="Move up" size="xs" :disabled="i === 0" @click="shiftLane(i, -1)" />
                <UiIconButton icon="i-carbon-chevron-down" label="Move down" size="xs" :disabled="i === laneRows.length - 1" @click="shiftLane(i, 1)" />
                <UiSwitch :model-value="lane.on" size="sm" :disabled="!lane.has" class="ml-1" :aria-label="lane.label" @update:model-value="setLane(i, $event)" />
              </li>
            </TransitionGroup>
            <div class="flex flex-col gap-3 min-w-0">
              <div class="flex flex-col gap-1.5">
                <span class="label">Other axes as</span>
                <UiSegmented v-model="prefs.axesLook" :options="axesLookOptions" block size="xs" />
              </div>
              <UiSwitch
                v-model="showChapters"
                size="sm"
                :disabled="!hasChapters"
                label="Chapters"
                :hint="hasChapters ? 'The names the script gives its parts, on the time line' : 'This script names no chapters'"
              />
              <p class="hint">
                Stroke type: full strokes cover 60 or more of the range; shorter ones are head strokes when they stay in the top half, shaft strokes when they reach lower. Still for a second or more is a hold.
              </p>
            </div>
          </div>

          <!-- Numbers: which ones. -->
          <div v-else-if="tab === 'numbers'" class="flex flex-col gap-2.5">
            <p class="hint">
              The numbers on the card. Each look puts them in its own place: up by the title, along the bottom or down the side.
            </p>
            <div class="flex flex-wrap gap-1.5" role="group" aria-label="Numbers on the card">
              <button
                v-for="s in CARD_STATS"
                :key="s.id"
                v-tip="s.hint"
                type="button"
                class="text-[12px] font-medium px-3 focusable rounded-full h-7 pressable"
                :class="statOn(s.id) ? 'bg-accent-soft text-accent-300 ring-1 ring-accent/30' : 'bg-fg/5 text-fg-muted hover:bg-fg/8 hover:text-fg'"
                :aria-pressed="statOn(s.id)"
                @click="toggleStat(s.id)"
              >
                {{ s.label }}
              </button>
            </div>
          </div>

          <!-- Header: the words and the name. -->
          <div v-else-if="tab === 'header'" class="gap-x-6 gap-y-3 grid grid-cols-1 md:grid-cols-2">
            <div class="flex flex-col gap-3 min-w-0">
              <UiInput v-model="title" label="Title" :placeholder="source?.title || 'Title'" />
              <UiInput v-model="creator" label="Scripter" placeholder="Your name, or leave it out" />
              <div class="flex flex-col gap-1.5">
                <span class="label">playhound's name</span>
                <UiSegmented v-model="prefs.logo" :options="logoOptions" block />
              </div>
            </div>
            <div class="flex flex-col gap-1.5 min-w-0">
              <span class="label">Tags</span>
              <div v-if="tags.length" class="flex flex-wrap gap-1.5">
                <button
                  v-for="t in tags"
                  :key="t"
                  type="button"
                  class="text-[12px] text-accent-300 font-medium pl-3 pr-2 focusable rounded-full bg-accent-soft flex gap-1 h-7 ring-1 ring-accent/30 pressable items-center"
                  :aria-label="`Remove ${t}`"
                  @click="removeTag(t)"
                >
                  {{ t }}<span class="i-carbon-close text-[13px] opacity-70" />
                </button>
              </div>
              <UiInput v-model="tagDraft" :placeholder="tags.length >= MAX_TAGS ? 'That is plenty' : 'Type a tag, then Enter'" :disabled="tags.length >= MAX_TAGS" @enter="addDraft" />
              <div v-if="tagSuggestions.length" class="flex flex-wrap gap-1.5 items-center">
                <span class="hint mr-0.5">From the video:</span>
                <button
                  v-for="t in tagSuggestions"
                  :key="t"
                  type="button"
                  class="text-[12px] text-fg-muted font-medium px-2.5 focusable rounded-full bg-fg/5 h-6 pressable hover:text-fg hover:bg-fg/8"
                  :disabled="tags.length >= MAX_TAGS"
                  @click="addTag(t)"
                >
                  + {{ t }}
                </button>
              </div>
              <span class="hint">Small pills by the title, like a category. As many as fit.</span>
            </div>
          </div>

          <!-- Pictures: from the video. -->
          <div v-else class="flex flex-col gap-2">
            <div class="flex gap-3 items-end justify-between">
              <span class="label">Pictures</span>
              <UiSegmented v-model="picture" :options="pictureOptions" size="xs" :class="{ 'opacity-45 pointer-events-none': !framesOk }" />
            </div>
            <CardTimeline
              v-if="frameState === 'ready' && durationSec > 0"
              v-model:moments="moments"
              v-model:active="activeMoment"
              :duration-sec="durationSec"
              :actions="mainActions"
              :scale="scale"
              :count="picture === 'four' ? 4 : 1"
              :strip="strip"
              :thumbs="thumbs"
              :peek="peek"
              @commit="onCommit"
            />
            <span class="hint flex gap-1.5 items-center">
              <UiSpinner v-if="frameState === 'opening'" :size="12" />{{ timelineHint }}
            </span>
            <UiSwitch
              v-model="prefs.frame"
              class="mt-1"
              size="sm"
              :disabled="!framesOk"
              label="Video frame behind it"
              :hint="framesOk ? 'A still from the video, faded back. Remembered for the next card.' : 'Not available for this video'"
            />
          </div>
        </div>
      </template>
    </div>

    <template #footer>
      <UiButton variant="ghost" icon="i-carbon-reset" :disabled="!source" @click="resetAll">
        Reset
      </UiButton>
      <span class="hint num mr-auto">{{ size.w * CARD_SCALE }} × {{ size.h * CARD_SCALE }} PNG</span>
      <template v-if="isAndroidApp">
        <UiButton :disabled="!source" :icon="canSaveBeside ? 'i-carbon-folder' : 'i-carbon-save'" :loading="busy === 'save' || busy === 'saveAs'" @click="saveOnPhone">
          {{ canSaveBeside ? 'Save next to the video' : 'Save as…' }}
        </UiButton>
        <UiButton variant="primary" icon="i-carbon-share" :disabled="!source" :loading="busy === 'share'" @click="share">
          Share…
        </UiButton>
      </template>
      <template v-else>
        <UiButton variant="ghost" :disabled="!source" :loading="busy === 'saveAs'" @click="saveAs">
          Save as…
        </UiButton>
        <UiButton v-if="canSaveBeside" :disabled="!source" icon="i-carbon-save" :loading="busy === 'save'" @click="saveBeside">
          Save next to the video
        </UiButton>
        <UiButton variant="primary" icon="i-carbon-copy" :disabled="!source" :loading="busy === 'copy'" @click="copy">
          Copy image
        </UiButton>
      </template>
    </template>
  </UiModal>
</template>

<style scoped>
/* A checkerboard, faint, so the card's rounded corners read as cut out. */
.share-stage {
  padding: 18px;
  background-color: var(--bg-900);
  background-image:
    linear-gradient(45deg, var(--bg-800) 25%, transparent 25%, transparent 75%, var(--bg-800) 75%),
    linear-gradient(45deg, var(--bg-800) 25%, transparent 25%, transparent 75%, var(--bg-800) 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    8px 8px;
}
.share-preview {
  display: block;
  max-width: 100%;
  max-height: min(40vh, 380px);
  width: auto;
  height: auto;
  filter: drop-shadow(0 10px 24px hsl(var(--shadow-color) / 0.35));
}
</style>
