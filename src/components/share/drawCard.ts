/**
 * Drawing a share card: four looks (Forum, Chart, Paper, Poster) in three
 * sizes, with or without pictures from the video.
 *
 * Every look is the same parts laid out its own way: a header (the title,
 * who made it, a few tags, playhound's name), a stack of rows on one time
 * axis (the motion, a speed strip, the stroke type, the pace, the other
 * axes: whichever the user picked, in their order), the numbers they picked,
 * and the keys to the colours. Forum keeps its numbers up by the title,
 * Chart puts them along the bottom, Paper in a column at the side, Poster
 * big under everything.
 *
 * Everything is laid out in card units (1200 wide) and drawn at CARD_SCALE,
 * on whatever 2D context it is given: an OffscreenCanvas for the export, the
 * same for the dialog's preview. The numbers, the columns, the colour scales,
 * the row sizes and the text fitting come from ~/lib/shareCard.
 *
 * Text is never smaller than about 13 units: the forum shows a card 690
 * wide, a little over half its size, and smaller than that does not read.
 *
 * Fonts must already be loaded (see cardAssets.ts): a canvas does not wait
 * for a web font, it draws in the fallback.
 */
import type { Action } from '~/lib/funscriptAnalysis'
import type { CardAnalysis, CardChapter, CardPrefs, CardSize, CardStyle, HeatScale, LaneData, LaneFit, LaneId, Measure, MovingKind, Rect, StatCell, StatId, StrokeCol } from '~/lib/shareCard'
import {
  activeLanes,
  analyseCard,
  bannerSplit,
  CARD_SCALE,
  CARD_SIZES,
  chapterLabels,
  coverCrop,
  ellipsize,
  fitCount,
  fitRow,
  fitText,
  fitWrapped,
  formatDuration,
  heatScale,
  HOLD_SPEED,
  kindColumns,
  laneData,
  MOVING_KINDS,
  oklchToRgb,
  rgbCss,
  speedMix,
  speedRange,
  stackLanes,
  statCells,
  strokeColumns,
  tileGrid,
  timeTicks,
} from '~/lib/shareCard'

export interface CardAxis {
  /** "stroke", "twist", … */
  name: string
  actions: Action[]
}

export interface CardData {
  title: string
  creator: string
  /** Pills in the header: tags or whatever the user typed. */
  tags: string[]
  /** The video's length when known, else the script's. */
  durationMs: number
  /** The main axis first (stroke when there is one). */
  axes: CardAxis[]
  chapters: CardChapter[]
}

/** An image and its size. */
export interface Pic {
  img: CanvasImageSource
  w: number
  h: number
}

/** A picture from the video and when in it. */
export interface Shot {
  pic: Pic
  atMs: number
}

export interface CardAssets {
  /** The drawn wordmark in the logo's own pink. */
  wordmark: Pic | null
  /** The logo's tile, the dog's face: the small mark. */
  icon: Pic | null
  /** A frame of the video behind the card, or null for none. */
  frame?: Pic | null
  /** The pictures for the card itself: the main one first. */
  shots?: Shot[]
}

/** Everything the user picks, but the frame (that comes as a picture in `assets`). */
export type CardOptions = Omit<CardPrefs, 'frame'>

/** What the card had to leave out or squeeze, for the dialog to say. */
export interface CardReport {
  /** The rows shown, after those with nothing to show are left out. */
  lanes: LaneId[]
  /** The rows had less room than they want. */
  squeezed: boolean
  /** Numbers that did not fit. */
  droppedStats: StatId[]
  /** Pills that did not fit. */
  droppedTags: number
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type Canvas = HTMLCanvasElement | OffscreenCanvas
type Rgb = [number, number, number]

export const SANS = 'Geist, Inter, system-ui, sans-serif'
export const MONO = '"Geist Mono", ui-monospace, Consolas, monospace'

/** Draw the card onto `canvas`, resizing it to the card at CARD_SCALE. */
export function drawCard(canvas: Canvas, data: CardData, assets: CardAssets, opts: CardOptions): CardReport {
  const { w, h } = CARD_SIZES[opts.size]
  canvas.width = w * CARD_SCALE
  canvas.height = h * CARD_SCALE
  const report: CardReport = { lanes: [], squeezed: false, droppedStats: [], droppedTags: 0 }
  const ctx = canvas.getContext('2d') as Ctx | null
  if (!ctx)
    return report
  ctx.setTransform(CARD_SCALE, 0, 0, CARD_SCALE, 0, 0)
  ctx.clearRect(0, 0, w, h)
  ctx.textBaseline = 'alphabetic'
  ctx.imageSmoothingQuality = 'high'
  const k = makeKit(ctx, w, h, data, assets, opts, report)
  if (opts.style === 'poster')
    paintPoster(k)
  else
    paintStandard(k)
  return report
}

// ─── Looks ────────────────────────────────────────────────────────────────────

interface Theme {
  dark: boolean
  bg: string
  text: string
  muted: string
  faint: string
  /** Hairlines: dividers, the lane edges. */
  hair: string
  /** Behind each row; null for none. */
  well: string | null
  wellRadius: number
  accent: string
  /** The pills' outline and text. */
  pill: string
  /** A hold, as a thin line. */
  hold: string
  kind: Record<MovingKind, string>
  paceLine: string
  paceFill: string
  /** Row names: in capitals and spaced (Chart, Poster), or as words. */
  caps: boolean
  labelFont: string
  labelColor: string
  labelAlign: 'left' | 'right'
  tickFont: string
  /** Faint lines down the rows at each time tick. */
  grid: string | null
  /** Hairlines between the rows and a time axis with tick marks under them, as on a chart. */
  rules: boolean
  /** How much the speed colours are darkened, so yellow still reads on a light card (0 none). */
  shade: number
  /** Under the motion line, how strong its colour wash is. */
  wash: number
  /** Where the numbers go, and the name. */
  statsAt: 'top' | 'footer' | 'side'
  logoAt: 'top' | 'bottom'
  /** The numbers' type: Chart reads them out in mono. */
  numFont: string
  numWeight: number
  /** The numbers' labels. */
  capsFont: string
}

// Stroke kinds: white for full (the most common, the plainest), and two
// colours far from each other and from the speed scale's middle for the rest.
const DARK_KINDS: Record<MovingKind, string> = { full: '#e8e8ee', shaft: '#38bdf8', head: '#f472b6' }
const LIGHT_KINDS: Record<MovingKind, string> = { full: '#8b8b96', shaft: '#0284c7', head: '#db2777' }

const THEMES: Record<Exclude<CardStyle, 'poster'>, Theme> = {
  // Sits in a Discourse dark theme post: a neutral grey card, information
  // first, type in the app's own Geist, the mark in a corner.
  forum: {
    dark: true,
    bg: '#202125',
    text: '#f2f2f4',
    muted: '#b4b4bd',
    faint: '#8e8e98',
    hair: 'rgba(255,255,255,0.08)',
    well: '#111113',
    wellRadius: 6,
    accent: '#e879f9',
    pill: '#f0abfc',
    hold: 'rgba(255,255,255,0.32)',
    kind: DARK_KINDS,
    paceLine: '#f0abfc',
    paceFill: 'rgba(232,121,249,0.28)',
    caps: false,
    labelFont: SANS,
    labelColor: '#b4b4bd',
    labelAlign: 'right',
    tickFont: MONO,
    grid: null,
    rules: false,
    shade: 0,
    wash: 0.3,
    statsAt: 'top',
    logoAt: 'bottom',
    numFont: SANS,
    numWeight: 600,
    capsFont: SANS,
  },
  // Dark and exact, a chart more than a card: flat rows on a near-black
  // ground, each named in small capitals, lines down at each time tick, the
  // numbers in a row along the bottom like a readout.
  chart: {
    dark: true,
    bg: '#0d0e11',
    text: '#f4f4f6',
    muted: '#a9abb6',
    faint: '#80828e',
    hair: 'rgba(255,255,255,0.1)',
    well: null,
    wellRadius: 2,
    accent: '#e879f9',
    pill: '#c4c6d0',
    hold: 'rgba(255,255,255,0.3)',
    kind: DARK_KINDS,
    paceLine: '#e8e8ee',
    paceFill: 'rgba(232,232,238,0.16)',
    caps: true,
    labelFont: MONO,
    labelColor: '#9a9ca8',
    labelAlign: 'left',
    tickFont: MONO,
    grid: 'rgba(255,255,255,0.06)',
    rules: true,
    shade: 0,
    wash: 0.24,
    statsAt: 'footer',
    logoAt: 'top',
    numFont: MONO,
    numWeight: 500,
    capsFont: MONO,
  },
  // Light, for a light forum theme (and fine on a dark one): warm paper,
  // dark ink, the rows in pale wells, the numbers in a column at the side
  // like a spec sheet. The speed colours are darkened a little to read on it.
  paper: {
    dark: false,
    bg: '#faf9f6',
    text: '#18181c',
    muted: '#55555f',
    faint: '#7a7a85',
    hair: 'rgba(24,24,28,0.12)',
    well: '#edebe6',
    wellRadius: 5,
    accent: '#a21caf',
    pill: '#86198f',
    hold: 'rgba(24,24,28,0.35)',
    kind: LIGHT_KINDS,
    paceLine: '#18181c',
    paceFill: 'rgba(162,28,175,0.16)',
    caps: false,
    labelFont: SANS,
    labelColor: '#55555f',
    labelAlign: 'left',
    tickFont: MONO,
    grid: null,
    rules: false,
    shade: 0.13,
    wash: 0.22,
    statsAt: 'side',
    logoAt: 'top',
    numFont: SANS,
    numWeight: 600,
    capsFont: SANS,
  },
}

const POSTER_THEME: Theme = {
  ...THEMES.chart,
  bg: '#08080a',
  text: '#fafafa',
  muted: '#b4b4bc',
  faint: '#82828c',
  well: 'rgba(255,255,255,0.045)',
  accent: '#f0abfc',
  pill: '#f0abfc',
  paceLine: '#f0abfc',
  paceFill: 'rgba(240,171,252,0.22)',
  labelColor: '#b4b4bc',
  grid: null,
  rules: false,
  wash: 0.32,
  numFont: SANS,
  numWeight: 700,
  capsFont: MONO,
}

/** Sizes of things, by card size: the bigger cards are seen bigger, so everything grows a little. */
interface Sizes {
  P: number
  gap: number
  title: [number, number]
  meta: number
  label: number
  tick: number
  statLabel: number
  statValue: [number, number]
  pill: number
  key: number
  peak: number
  logo: number
  /** Row sizes grow by this. */
  lane: number
}

const SIZES: Record<CardSize, Sizes> = {
  banner: { P: 28, gap: 6, title: [30, 21], meta: 16, label: 14.5, tick: 14, statLabel: 14, statValue: [26, 18], pill: 13, key: 13.5, peak: 14, logo: 34, lane: 1 },
  medium: { P: 34, gap: 8, title: [38, 26], meta: 18, label: 15.5, tick: 15, statLabel: 14.5, statValue: [32, 21], pill: 14, key: 14.5, peak: 15, logo: 42, lane: 1.25 },
  tall: { P: 40, gap: 10, title: [46, 30], meta: 20, label: 16.5, tick: 16, statLabel: 15.5, statValue: [38, 24], pill: 15, key: 15.5, peak: 16, logo: 52, lane: 1.5 },
}

// ─── Kit: what every look needs ───────────────────────────────────────────────

interface Kit {
  ctx: Ctx
  W: number
  H: number
  data: CardData
  assets: CardAssets
  opts: CardOptions
  T: Theme
  z: Sizes
  a: CardAnalysis
  main: CardAxis | null
  extra: CardAxis[]
  chapters: CardChapter[]
  scale: HeatScale
  /** The pictures to show: one, or up to four in time order. Empty for none. */
  shots: Shot[]
  lanes: LaneId[]
  cells: StatCell[]
  report: CardReport
}

/** One analysis per script: the dialog redraws on every keystroke, the script does not change. */
const analyses = new WeakMap<Action[], Map<number, CardAnalysis>>()

function analysisOf(actions: Action[], durationMs: number): CardAnalysis {
  let byLength = analyses.get(actions)
  if (!byLength) {
    byLength = new Map()
    analyses.set(actions, byLength)
  }
  let a = byLength.get(durationMs)
  if (!a) {
    a = analyseCard(actions, durationMs)
    byLength.set(durationMs, a)
  }
  return a
}

/** What each row would have to show for `data`: the dialog marks the rows a script cannot fill. */
export function cardLaneData(data: Pick<CardData, 'axes' | 'durationMs'>): LaneData {
  const main = data.axes[0]?.actions ?? []
  const a = analysisOf(main, data.durationMs)
  return laneData(main, Math.max(0, data.axes.length - 1), a.types, a.stats.strokes)
}

function makeKit(ctx: Ctx, W: number, H: number, data: CardData, assets: CardAssets, opts: CardOptions, report: CardReport): Kit {
  const main = data.axes[0] ?? null
  const a = analysisOf(main?.actions ?? [], data.durationMs)
  const all = opts.picture === 'none' ? [] : (assets.shots ?? []).filter(s => s.pic)
  const shots = opts.picture === 'four' ? all.slice(0, 4).sort((x, y) => x.atMs - y.atMs) : all.slice(0, 1)
  const extra = data.axes.slice(1)
  const lanes = activeLanes(opts.lanes, laneData(main?.actions ?? [], extra.length, a.types, a.stats.strokes))
  report.lanes = lanes
  return {
    ctx,
    W,
    H,
    data: { ...data, durationMs: a.stats.durationMs },
    assets,
    opts,
    T: opts.style === 'poster' ? POSTER_THEME : THEMES[opts.style] ?? THEMES.forum,
    z: SIZES[opts.size],
    a,
    main,
    extra,
    chapters: opts.chapters ? data.chapters.filter(c => c.name.trim()) : [],
    scale: heatScale(opts.palette, opts.fit ? speedRange(main?.actions ?? []) : null),
    shots,
    lanes,
    cells: statCells(opts.stats, a, data.axes.length),
    report,
  }
}

// ─── Text ─────────────────────────────────────────────────────────────────────

function setFont(ctx: Ctx, weight: number | string, size: number, family: string, spacing = 0) {
  ctx.font = `${weight} ${size}px ${family}`
  ctx.letterSpacing = `${spacing}px`
}

function measurer(ctx: Ctx, weight: number | string, family: string, spacing = 0): Measure {
  return (text, size) => {
    setFont(ctx, weight, size, family, spacing)
    return ctx.measureText(text).width
  }
}

interface TextOpts { weight: number | string, size: number, family: string, color: string, spacing?: number, align?: CanvasTextAlign, shadow?: string }

function text(ctx: Ctx, s: string, x: number, y: number, o: TextOpts) {
  setFont(ctx, o.weight, o.size, o.family, o.spacing ?? 0)
  ctx.fillStyle = o.color
  ctx.textAlign = o.align ?? 'left'
  if (o.shadow) {
    ctx.save()
    ctx.shadowColor = o.shadow
    ctx.shadowBlur = Math.max(4, o.size * 0.35)
    ctx.shadowOffsetY = 1
    ctx.fillText(s, x, y)
    ctx.restore()
  }
  else {
    ctx.fillText(s, x, y)
  }
  ctx.textAlign = 'left'
  return ctx.measureText(s).width
}

function width(ctx: Ctx, s: string, weight: number | string, size: number, family: string, spacing = 0) {
  setFont(ctx, weight, size, family, spacing)
  return ctx.measureText(s).width
}

/**
 * A title on one line when it fits at `oneMin` or larger, else wrapped onto
 * `lines` from a little smaller down to `twoMin`.
 */
function fitTitle(m: Measure, s: string, maxW: number, max: number, oneMin: number, twoMin: number, lines = 2): { lines: string[], size: number } {
  const one = fitText(m, s, maxW, max, lines < 2 ? twoMin : oneMin)
  if (one.text === s || lines < 2)
    return { lines: [one.text], size: one.size }
  return fitWrapped(m, s, maxW, lines, Math.min(max, oneMin + 2), twoMin)
}

/** Text over a picture gets a soft dark halo; on a plain card it needs none. */
function halo(k: Kit) {
  return k.assets.frame && k.T.dark ? 'rgba(0,0,0,0.6)' : undefined
}

function capWord(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s
}

// ─── Shapes and pictures ──────────────────────────────────────────────────────

function rrect(ctx: Ctx, r: Rect, radius: number | number[]) {
  ctx.beginPath()
  ctx.roundRect(r.x, r.y, r.w, r.h, radius)
}

function inset(r: Rect, dx: number, dy = dx): Rect {
  return { x: r.x + dx, y: r.y + dy, w: r.w - dx * 2, h: r.h - dy * 2 }
}

function picWidth(pic: Pic | null, h: number) {
  return pic ? (h * pic.w) / pic.h : 0
}

/** The video frame, cover-fit into `r`. */
function drawFrame(ctx: Ctx, pic: Pic, r: Rect, filter = 'none', focusY = 0.4) {
  const src = coverCrop(pic.w, pic.h, r, focusY)
  ctx.save()
  ctx.filter = filter
  ctx.drawImage(pic.img, src.x, src.y, src.w, src.h, r.x, r.y, r.w, r.h)
  ctx.restore()
}

/** The background frame: blurred harder when a sharp picture sits on top of it. */
function backdropBlur(k: Kit, base: number) {
  return k.shots.length ? base + 8 : base
}

interface ShotLook { family: string, ring?: string, ringW?: number, shadow?: string, chipSize?: number, radius: number }

/** A picture from the video in a rounded box, with when it is from in a chip. */
function drawShot(ctx: Ctx, shot: Shot, r: Rect, o: ShotLook) {
  if (o.shadow) {
    ctx.save()
    ctx.shadowColor = o.shadow
    ctx.shadowBlur = 18
    ctx.shadowOffsetY = 6
    rrect(ctx, r, o.radius)
    ctx.fillStyle = '#000'
    ctx.fill()
    ctx.restore()
  }
  ctx.save()
  rrect(ctx, r, o.radius)
  ctx.clip()
  ctx.fillStyle = '#000'
  ctx.fillRect(r.x, r.y, r.w, r.h)
  drawFrame(ctx, shot.pic, r, 'none', 0.45)
  ctx.restore()
  if (o.ring) {
    rrect(ctx, inset(r, -(o.ringW ?? 1) / 2), o.radius + (o.ringW ?? 1) / 2)
    ctx.strokeStyle = o.ring
    ctx.lineWidth = o.ringW ?? 1
    ctx.stroke()
  }
  const size = o.chipSize ?? 13
  const label = formatDuration(shot.atMs)
  setFont(ctx, 600, size, o.family)
  const w = ctx.measureText(label).width + size * 1.1
  const h = size * 1.7
  const chip: Rect = { x: r.x + 8, y: r.y + r.h - h - 8, w, h }
  rrect(ctx, chip, h / 2)
  ctx.fillStyle = 'rgba(10,10,14,0.72)'
  ctx.fill()
  text(ctx, label, chip.x + w / 2, chip.y + h / 2 + size * 0.36, { weight: 600, size, family: o.family, color: '#fff', align: 'center' })
}

/** One big picture, or a grid of up to four. */
function drawShots(k: Kit, r: Rect, cols: number, gap: number, o: ShotLook) {
  const tiles = k.shots.length > 1 ? tileGrid(r, k.shots.length, cols, gap) : [r]
  k.shots.forEach((s, i) => drawShot(k.ctx, s, tiles[i], o))
}

/** The pictures on Forum, Chart and Paper: rounded, with a fine ring. */
function standardShots(k: Kit, r: Rect, cols: number) {
  const ring = k.T.dark ? 'rgba(255,255,255,0.14)' : 'rgba(24,24,28,0.14)'
  drawShots(k, r, cols, k.opts.size === 'banner' ? 8 : 10, { family: SANS, ring, radius: k.T.wellRadius + 4, shadow: k.T.dark ? 'rgba(0,0,0,0.45)' : 'rgba(60,40,20,0.18)', chipSize: k.opts.size === 'tall' ? 14 : 13 })
}

/** Little pins along the top of the rows where the pictures are from. */
function drawMomentPins(k: Kit, r: Rect, color: string) {
  if (!k.shots.length || k.data.durationMs <= 0)
    return
  const { ctx } = k
  for (const s of k.shots) {
    const x = r.x + (s.atMs / k.data.durationMs) * r.w
    ctx.beginPath()
    ctx.moveTo(x - 5, r.y - 7)
    ctx.lineTo(x + 5, r.y - 7)
    ctx.lineTo(x, r.y - 1)
    ctx.closePath()
    ctx.lineWidth = 2
    ctx.strokeStyle = k.T.dark ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.9)'
    ctx.stroke()
    ctx.fillStyle = color
    ctx.fill()
  }
}

// ─── playhound's name ─────────────────────────────────────────────────────────

/** How wide the logo is at height `h`. */
function logoWidth(k: Kit, h: number): number {
  const logo = k.opts.logo
  if (logo === 'mark')
    return k.assets.icon ? h : 0
  if (logo === 'wordmark')
    return width(k.ctx, 'playhound', 700, wordSize(h), SANS, -wordSize(h) * 0.035)
  return picWidth(k.assets.wordmark, h)
}

/** The plain wordmark's type size for a logo `h` tall: the drawn one's letters are about this big. */
function wordSize(h: number) {
  return Math.round(h * 0.68)
}

/**
 * playhound's name with its top-left at (x, y), `h` tall: the drawn wordmark
 * lifted off the card by a soft shadow, the plain word ("play" in the
 * card's ink, "hound" in pink) on the same baseline the drawn one sits on,
 * or the little face.
 */
function drawLogo(k: Kit, x: number, y: number, h: number) {
  const { ctx } = k
  const logo = k.opts.logo
  if (logo === 'wordmark') {
    const size = wordSize(h)
    const sp = -size * 0.035
    const base = y + h * 0.5 + size * 0.36
    const shadow = halo(k)
    const w = text(ctx, 'play', x, base, { weight: 700, size, family: SANS, color: k.T.dark ? '#ffffff' : '#18181c', spacing: sp, shadow })
    text(ctx, 'hound', x + w, base, { weight: 700, size, family: SANS, color: k.T.dark ? '#f0abfc' : '#a21caf', spacing: sp, shadow })
    return
  }
  const pic = logo === 'mark' ? k.assets.icon : k.assets.wordmark
  if (!pic)
    return
  const ph = logo === 'mark' ? h * 0.92 : h
  const pw = picWidth(pic, ph)
  ctx.save()
  ctx.shadowColor = k.T.dark ? 'rgba(0,0,0,0.5)' : 'rgba(80,20,90,0.22)'
  ctx.shadowBlur = h * 0.24
  ctx.shadowOffsetY = h * 0.05
  ctx.drawImage(pic.img, x + (logo === 'mark' ? h - pw : 0), y + (h - ph) / 2, pw, ph)
  ctx.restore()
}

// ─── Pills ────────────────────────────────────────────────────────────────────

/** The pills that fit in `maxW`, right to left from `right` (or left to right from `left`), centred on `cy`. Returns their width. */
function drawPills(k: Kit, at: { left?: number, right?: number }, cy: number, maxW: number): number {
  const tags = k.data.tags.map(t => t.trim()).filter(Boolean)
  if (!tags.length)
    return 0
  const { ctx, T, z } = k
  const size = z.pill
  const sp = 0.9
  const pad = size * 0.75
  const gap = 8
  const words = tags.map(t => t.toUpperCase())
  const widths = words.map(t => width(ctx, t, 600, size, SANS, sp) + pad * 2)
  const n = fitCount(widths, maxW, gap)
  k.report.droppedTags = tags.length - n
  if (!n)
    return 0
  const total = widths.slice(0, n).reduce((a, b) => a + b, 0) + gap * (n - 1)
  let x = at.right !== undefined ? at.right - total : at.left ?? 0
  const h = Math.round(size * 1.85)
  for (let i = 0; i < n; i++) {
    const r: Rect = { x, y: Math.round(cy - h / 2), w: widths[i], h }
    rrect(ctx, inset(r, 0.6), h / 2)
    ctx.fillStyle = T.dark ? 'rgba(12,12,16,0.55)' : 'rgba(255,255,255,0.7)'
    ctx.fill()
    ctx.strokeStyle = T.pill
    ctx.globalAlpha = 0.7
    ctx.lineWidth = 1.2
    ctx.stroke()
    ctx.globalAlpha = 1
    text(ctx, words[i], x + widths[i] / 2, cy + size * 0.36, { weight: 600, size, family: SANS, color: T.pill, spacing: sp, align: 'center' })
    x += widths[i] + gap
  }
  return total
}

// ─── Rows ─────────────────────────────────────────────────────────────────────

/** Below this (units/s) the line counts as holding still. */
const REST_SPEED = HOLD_SPEED
/** Bands in the wash under the line, each fainter than the last. */
const WASH_STEPS = 6

/** One column per device pixel of `width` card units. */
function colsFor(k: Kit, axis: CardAxis | null, w: number, speedWindowMs?: number): StrokeCol[] {
  return strokeColumns(axis?.actions ?? [], Math.max(80, Math.round(w * CARD_SCALE)), k.data.durationMs, speedWindowMs)
}

/** Column `i` of `n` across `r`, snapped to device pixels so neighbours neither overlap nor gap. */
function colX(r: Rect, i: number, n: number): [number, number] {
  const x0 = Math.round((r.x + (i * r.w) / n) * CARD_SCALE) / CARD_SCALE
  const x1 = Math.round((r.x + ((i + 1) * r.w) / n) * CARD_SCALE) / CARD_SCALE
  return [x0, x1 - x0]
}

/** A speed colour for this look: as it is on a dark card, a little deeper on a light one. */
function tone(k: Kit, rgb: Rgb): Rgb {
  if (!k.T.shade)
    return rgb
  return darken(rgb, k.T.shade)
}

/** `rgb` darker by `by` in OKLab lightness, its hue and chroma kept. */
function darken([r, g, b]: Rgb, by: number): Rgb {
  const lin = (c: number) => {
    const x = c / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  const R = lin(r)
  const G = lin(g)
  const B = lin(b)
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
  const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  return oklchToRgb(Math.max(0, L - by), Math.hypot(A, Bb), (Math.atan2(Bb, A) * 180) / Math.PI)
}

/**
 * The script's position line, one pixel column at a time, in the colour of
 * its speed there, with a wash of the same colour under it: each stroke a
 * peak and a valley, solid only where strokes are narrower than a pixel or
 * two. A hold is a thin pale line; the wash fades out as the line slows, so
 * a script sitting still mid-range is not a block.
 */
function drawStrokes(k: Kit, r: Rect, cols: StrokeCol[], o: { line?: number, wash?: number } = {}) {
  const { ctx } = k
  const n = cols.length
  const lw = o.line ?? 1.5
  const wash = o.wash ?? k.T.wash
  const top = r.y + lw / 2
  const span = r.h - lw
  const Y = (p: number) => top + (1 - p) * span
  const bottom = r.y + r.h
  const depth = r.h * 0.45
  for (let i = 0; i < n; i++) {
    const c = cols[i]
    if (c.speed === null)
      continue
    const [x, w] = colX(r, i, n)
    if (w <= 0)
      continue
    const yHi = Y(c.hi)
    const yLo = Y(c.lo)
    if (c.speed < REST_SPEED) {
      ctx.fillStyle = k.T.hold
      ctx.fillRect(x, yHi - lw * 0.3, w, yLo - yHi + lw * 0.6)
      continue
    }
    const rgb = tone(k, k.scale.rgb(c.speed))
    const a = wash * Math.min(1, c.speed / 80)
    if (a > 0.01) {
      // Strongest just under the line, gone a little way down: a glow, not a block.
      const step = depth / WASH_STEPS
      for (let j = 0; j < WASH_STEPS; j++) {
        const y0 = yHi + j * step
        if (y0 >= bottom)
          break
        ctx.fillStyle = rgbCss(rgb, Math.round(a * (1 - j / WASH_STEPS) * 1000) / 1000)
        ctx.fillRect(x, y0, w, Math.min(step, bottom - y0))
      }
    }
    ctx.fillStyle = rgbCss(rgb)
    ctx.fillRect(x, yHi - lw / 2, w, yLo - yHi + lw)
  }
}

/** A strip in the colour of the speed, column by column; holds left empty. */
function drawStrip(k: Kit, r: Rect, cols: StrokeCol[]) {
  const { ctx } = k
  const n = cols.length
  for (let i = 0; i < n; i++) {
    const c = cols[i]
    if (c.speed === null || c.speed < REST_SPEED)
      continue
    const [x, w] = colX(r, i, n)
    ctx.fillStyle = rgbCss(tone(k, k.scale.rgb(c.speed)))
    ctx.fillRect(x, r.y, w, r.h)
  }
}

/** The stroke type, a block of its colour per run of columns; a hold a thin line. */
function drawKinds(k: Kit, r: Rect) {
  const { ctx, T } = k
  const n = Math.max(80, Math.round(r.w * CARD_SCALE))
  const kinds = kindColumns(k.a.types.spans, n, k.data.durationMs)
  let i = 0
  while (i < n) {
    const kind = kinds[i]
    let j = i + 1
    while (j < n && kinds[j] === kind)
      j++
    if (kind) {
      const [x0] = colX(r, i, n)
      const [x1, w1] = colX(r, j - 1, n)
      if (kind === 'hold') {
        ctx.fillStyle = T.hold
        ctx.fillRect(x0, r.y + r.h / 2 - 1, x1 + w1 - x0, 2)
      }
      else {
        ctx.fillStyle = T.kind[kind]
        ctx.fillRect(x0, r.y, x1 + w1 - x0, r.h)
      }
    }
    i = j
  }
}

/** A light moving average, so the pace reads as a line rather than as steps. */
function smooth(series: (number | null)[], radius: number): (number | null)[] {
  return series.map((v, i) => {
    if (v === null)
      return null
    let sum = 0
    let wsum = 0
    for (let d = -radius; d <= radius; d++) {
      const x = series[i + d]
      if (x === null || x === undefined)
        continue
      const w = radius + 1 - Math.abs(d)
      sum += x * w
      wsum += w
    }
    return wsum ? sum / wsum : v
  })
}

/** Strokes a minute as a line with a soft fill under it, the busiest point marked and named. */
function drawPace(k: Kit, r: Rect) {
  const { ctx, T, z } = k
  const peak = k.a.peak
  if (!peak)
    return
  const series = smooth(k.a.pace, 3)
  const n = series.length
  const size = z.peak
  const padTop = Math.min(r.h * 0.4, size * 0.7)
  const max = Math.max(1, ...series.map(v => v ?? 0))
  const X = (i: number) => r.x + ((i + 0.5) / n) * r.w
  const Y = (v: number) => r.y + r.h - 1 - (v / max) * (r.h - 1 - padTop)
  const lw = k.opts.size === 'banner' ? 1.6 : k.opts.size === 'medium' ? 2 : 2.4
  // Runs of points, broken where the script is not.
  const runs: [number, number][] = []
  for (let i = 0; i < n; i++) {
    if (series[i] === null)
      continue
    const s = i
    while (i + 1 < n && series[i + 1] !== null)
      i++
    runs.push([s, i])
  }
  const fill = ctx.createLinearGradient(0, r.y + padTop, 0, r.y + r.h)
  fill.addColorStop(0, T.paceFill)
  fill.addColorStop(1, 'rgba(0,0,0,0)')
  for (const [s, e] of runs) {
    ctx.beginPath()
    ctx.moveTo(X(s), r.y + r.h)
    for (let i = s; i <= e; i++)
      ctx.lineTo(X(i), Y(series[i] as number))
    ctx.lineTo(X(e), r.y + r.h)
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    ctx.beginPath()
    for (let i = s; i <= e; i++) {
      if (i === s)
        ctx.moveTo(X(i), Y(series[i] as number))
      else
        ctx.lineTo(X(i), Y(series[i] as number))
    }
    ctx.strokeStyle = T.paceLine
    ctx.lineWidth = lw
    ctx.lineJoin = 'round'
    ctx.stroke()
  }
  // The busiest point: where the smoothed line is highest, named with the count there.
  let top = 0
  for (let i = 1; i < n; i++) {
    if ((series[i] ?? -1) > (series[top] ?? -1))
      top = i
  }
  const px = X(top)
  const py = Y(series[top] as number)
  ctx.beginPath()
  ctx.arc(px, py, lw + 2.2, 0, Math.PI * 2)
  ctx.fillStyle = T.accent
  ctx.fill()
  ctx.lineWidth = 1.5
  ctx.strokeStyle = T.dark ? 'rgba(0,0,0,0.7)' : '#ffffff'
  ctx.stroke()
  const label = `peak ${Math.round(peak.spm)}/min`
  const lwid = width(ctx, label, 600, size, SANS)
  const right = px + 10 + lwid <= r.x + r.w - 4
  const lx = right ? px + 10 : px - 10 - lwid
  const ly = Math.max(r.y + size * 0.82, py + size * 0.36)
  ctx.fillStyle = T.dark ? 'rgba(10,10,14,0.72)' : 'rgba(250,249,246,0.85)'
  rrect(ctx, { x: lx - 4, y: ly - size * 0.86, w: lwid + 8, h: size * 1.16 }, 3)
  ctx.fill()
  text(ctx, label, lx, ly, { weight: 600, size, family: SANS, color: T.text })
}

/** An extra axis: a strip coloured by its own speed, or its motion as a thin line. */
function drawAxis(k: Kit, r: Rect, axis: CardAxis) {
  if (k.opts.axesLook === 'line')
    drawStrokes(k, inset(r, 0, 1), colsFor(k, axis, r.w), { line: 1.2, wash: k.T.wash * 0.6 })
  else
    drawStrip(k, r, colsFor(k, axis, r.w, 800))
}

const LANE_NAMES: Record<Exclude<LaneId, 'axes'>, string> = { position: 'Motion', speed: 'Speed', type: 'Type', pace: 'Pace' }

/** How each row likes to be sized, before the card size's growth. */
const LANE_FITS: Record<Exclude<LaneId, 'axes'> | 'axisHeat' | 'axisLine', LaneFit> = {
  position: { weight: 3, min: 34, max: Number.POSITIVE_INFINITY, floor: 30 },
  speed: { weight: 1, min: 12, max: 40, floor: 8 },
  type: { weight: 0.8, min: 10, max: 28, floor: 7 },
  pace: { weight: 1.6, min: 28, max: 120, floor: 20 },
  axisHeat: { weight: 0.5, min: 8, max: 22, floor: 6 },
  axisLine: { weight: 0.8, min: 14, max: 44, floor: 10 },
}

interface Row { id: Exclude<LaneId, 'axes'> | 'axis', name: string, axis?: CardAxis, fit: LaneFit }

/** The rows to stack, an extra axis each its own. */
function rowsOf(k: Kit): Row[] {
  const g = k.z.lane
  const grow = (f: LaneFit): LaneFit => ({ weight: f.weight, min: f.min * g, max: f.max * g, floor: (f.floor ?? f.min) * g })
  const rows: Row[] = []
  for (const id of k.lanes) {
    if (id === 'axes') {
      k.extra.forEach((axis, i) => {
        const fit = grow(k.opts.axesLook === 'line' ? LANE_FITS.axisLine : LANE_FITS.axisHeat)
        // One axis after another sit closer than the other rows: they read as one group.
        rows.push({ id: 'axis', name: capWord(axis.name), axis, fit: i ? { ...fit, gap: Math.max(3, Math.round(k.z.gap * 0.6)) } : fit })
      })
    }
    else {
      rows.push({ id, name: LANE_NAMES[id], fit: grow(LANE_FITS[id]) })
    }
  }
  return rows
}

interface StackOpts {
  /** Where the row names go: a gutter at the left of `area`. Off: no names. */
  names?: boolean
  /** The rows run on past the area's right edge to here (Poster bleeds to the card's edge). */
  bleedTo?: number
  ticks?: boolean
  /** Ticks stop short of this x, for a key at the end of their line. */
  ticksStop?: number
  /** The motion glows: drawn again under itself, blurred this much. */
  glow?: number
}

interface Stack {
  /** The rows' own box: from the first's top to the last's bottom, after the names. */
  box: Rect
  /** The time labels' baseline. */
  ticksY: number
}

/**
 * The rows, stacked in `area`: chapter names over them, time under them,
 * each named in a gutter on the left (when there is more than the motion
 * alone), with the look's wells, grid and chapter lines.
 */
function drawStack(k: Kit, area: Rect, o: StackOpts = {}): Stack {
  const { ctx, T, z } = k
  const rows = rowsOf(k)
  const sh = halo(k)
  const named = k.chapters.length > 1
  // On a tall card the chapter names go over the rows; on the smaller ones
  // they take the time labels' place under them, where there is no room for both.
  const namesOver = named && k.opts.size === 'tall'
  const tickH = o.ticks === false ? 0 : Math.round(z.tick + (T.rules ? 14 : 10))
  const top = area.y + (namesOver ? Math.round(z.label + 10) : 0)
  const labelWeight = 500
  const labelSpacing = T.caps ? 1.4 : 0
  const labelOf = (s: string) => (T.caps ? s.toUpperCase() : s)
  const showNames = o.names !== false && (rows.length > 1 || (rows[0] && rows[0].id !== 'position'))
  const gutter = showNames && rows.length
    ? Math.ceil(Math.max(...rows.map(r => width(ctx, labelOf(r.name), labelWeight, z.label, T.labelFont, labelSpacing)))) + 16
    : 0
  const x = area.x + gutter
  const right = o.bleedTo ?? area.x + area.w
  const lanesArea: Rect = { x, y: top, w: right - x, h: area.y + area.h - tickH - top }
  const { rects, squeezed } = stackLanes(lanesArea, rows.map(r => r.fit), z.gap)
  if (squeezed)
    k.report.squeezed = true
  const box: Rect = rects.length
    ? { x, y: rects[0].y, w: right - x, h: rects[rects.length - 1].y + rects[rects.length - 1].h - rects[0].y }
    : { x, y: top, w: right - x, h: 0 }

  rows.forEach((row, i) => {
    const r = rects[i]
    if (o.glow && row.id === 'position')
      drawGlow(k, r, o.glow)
    if (T.well) {
      rrect(ctx, r, Math.min(T.wellRadius, r.h / 2))
      ctx.fillStyle = T.well
      ctx.fill()
    }
    ctx.save()
    rrect(ctx, r, Math.min(T.wellRadius, r.h / 2))
    ctx.clip()
    if (row.id === 'position')
      drawStrokes(k, inset(r, 0, Math.min(6, r.h * 0.08)), colsFor(k, k.main, r.w))
    else if (row.id === 'speed')
      drawStrip(k, r, colsFor(k, k.main, r.w, 1000))
    else if (row.id === 'type')
      drawKinds(k, r)
    else if (row.id === 'pace')
      drawPace(k, r)
    else if (row.axis)
      drawAxis(k, r, row.axis)
    ctx.restore()
  })

  // Time ticks and chapter lines down through every row.
  const stackR: Rect = { x, y: box.y, w: area.x + area.w - x, h: box.h }
  if (T.grid) {
    ctx.fillStyle = T.grid
    for (const t of timeTicks(k.data.durationMs, maxTicks(k))) {
      if (t <= 0)
        continue
      ctx.fillRect(Math.round(x + (t / k.data.durationMs) * stackR.w), box.y, 1, box.h)
    }
  }
  if (T.rules && rects.length) {
    ctx.fillStyle = T.hair
    for (let i = 1; i < rects.length; i++)
      ctx.fillRect(x, Math.round(rects[i].y - z.gap / 2), stackR.w, 1)
    // The time axis: a line under the rows, a mark at each tick.
    const ay = Math.round(box.y + box.h + 3)
    ctx.fillStyle = T.faint
    ctx.globalAlpha = 0.6
    ctx.fillRect(x, ay, stackR.w, 1)
    for (const t of timeTicks(k.data.durationMs, maxTicks(k)))
      ctx.fillRect(Math.round(x + (t / k.data.durationMs) * stackR.w), ay, 1, 5)
    ctx.fillRect(x + stackR.w - 1, ay, 1, 5)
    ctx.globalAlpha = 1
  }
  drawChapterLines(k, stackR, T.dark ? 'rgba(255,255,255,0.5)' : 'rgba(24,24,28,0.45)')

  if (showNames) {
    // Squeezed rows closer than the names are tall: the names shrink to the rows.
    const pitch = rects.length > 1 ? Math.min(...rects.slice(1).map((r, i) => r.y - rects[i].y)) : z.label * 2
    const size = Math.max(10, Math.min(z.label, pitch - 1))
    rows.forEach((row, i) => {
      const r = rects[i]
      const ax = T.labelAlign === 'right' ? x - 12 : area.x
      text(ctx, labelOf(row.name), ax, r.y + r.h / 2 + size * 0.36, { weight: labelWeight, size, family: T.labelFont, color: T.labelColor, spacing: labelSpacing, align: T.labelAlign, shadow: sh })
    })
  }
  if (namesOver)
    drawChapterNames(k, stackR, box.y - 9, { minX: area.x })
  const ticksY = box.y + box.h + z.tick + (T.rules ? 10 : 6)
  if (o.ticks !== false) {
    const axisR = { ...stackR, w: Math.min(stackR.w, area.x + area.w - x) }
    if (named && !namesOver)
      drawChapterAxis(k, axisR, ticksY, o.ticksStop)
    else
      drawTicks(k, axisR, ticksY, o.ticksStop)
  }
  drawMomentPins(k, stackR, T.accent)
  return { box, ticksY }
}

/**
 * The motion again, thicker, blurred and faint, under the sharp one. Drawn
 * on a layer of its own and blurred once: a canvas filter on each of the
 * thousands of columns took minutes.
 */
function drawGlow(k: Kit, r: Rect, blur: number) {
  const w = k.W * CARD_SCALE
  const h = k.H * CARD_SCALE
  const layer = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h })
  const g = layer.getContext('2d') as Ctx | null
  if (!g)
    return
  g.setTransform(CARD_SCALE, 0, 0, CARD_SCALE, 0, 0)
  drawStrokes({ ...k, ctx: g }, r, colsFor(k, k.main, r.w), { line: 3, wash: 0.5 })
  const { ctx } = k
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.filter = `blur(${blur * CARD_SCALE}px)`
  ctx.globalAlpha = 0.55
  ctx.drawImage(layer, 0, 0)
  ctx.restore()
}

function maxTicks(k: Kit) {
  return k.opts.size === 'banner' ? 8 : 10
}

/** Chapter dividers through `r`, at each chapter's start but the first. */
function drawChapterLines(k: Kit, r: Rect, color: string) {
  if (k.chapters.length < 2)
    return
  const { ctx } = k
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1
  ctx.setLineDash([3, 3])
  for (const c of k.chapters) {
    if (c.start <= 0)
      continue
    const x = Math.round(r.x + (c.start / k.data.durationMs) * r.w) + 0.5
    if (x >= r.x + r.w - 1)
      continue
    ctx.beginPath()
    ctx.moveTo(x, r.y)
    ctx.lineTo(x, r.y + r.h)
    ctx.stroke()
  }
  ctx.restore()
}

/** Chapter names along the top of `r`, baseline at `y`. */
function drawChapterNames(k: Kit, r: Rect, y: number, o: { minX?: number } = {}) {
  const { ctx, T, z } = k
  const size = z.label
  const labels = chapterLabels(k.chapters, k.data.durationMs, r.w, measurer(ctx, 500, SANS), size, 14)
  for (const l of labels) {
    const x = Math.max(o.minX ?? Number.NEGATIVE_INFINITY, r.x + l.x)
    ctx.fillStyle = T.accent
    ctx.fillRect(x, y - size * 0.72, 2, size * 0.8)
    text(ctx, l.text, x + 6, y, { weight: 500, size, family: SANS, color: T.muted, shadow: halo(k) })
  }
}

/**
 * Chapter names under `r` in place of the time labels, baseline at `y`:
 * each at its chapter's start with a mark, cut to the room before the next
 * and dropped when not even a few letters fit; the length at the end.
 */
function drawChapterAxis(k: Kit, r: Rect, y: number, stopX?: number) {
  const { ctx, T, z } = k
  const size = z.tick
  const end = formatDuration(k.data.durationMs)
  const stop = stopX ?? r.x + r.w
  const atEnd = stop >= r.x + r.w - 1
  const endW = atEnd ? width(ctx, end, 400, size, T.tickFont) + 16 : 0
  const room = Math.min(stop - 10, r.x + r.w - endW) - r.x
  const labels = chapterLabels(k.chapters, k.data.durationMs, room, measurer(ctx, 500, SANS), size, 14)
  for (const l of labels) {
    const x = r.x + l.x
    ctx.fillStyle = T.accent
    ctx.fillRect(Math.round(x), y - size * 0.72, 2, size * 0.8)
    text(ctx, l.text, x + 6, y, { weight: 500, size, family: SANS, color: T.muted, shadow: halo(k) })
  }
  if (atEnd)
    text(ctx, end, r.x + r.w, y, { weight: 400, size, family: T.tickFont, color: T.faint, align: 'right', shadow: halo(k) })
}

/** Time labels under `r`, baseline at `y`, kept left of `stopX`. */
function drawTicks(k: Kit, r: Rect, y: number, stopX?: number) {
  const { ctx, T, z } = k
  const ticks = timeTicks(k.data.durationMs, maxTicks(k))
  const stop = stopX ?? r.x + r.w
  const end = formatDuration(k.data.durationMs)
  const t: TextOpts = { weight: 400, size: z.tick, family: T.tickFont, color: T.faint, shadow: halo(k) }
  const endW = width(ctx, end, 400, z.tick, T.tickFont)
  const atEnd = stop >= r.x + r.w - 1
  let lastRight = Number.NEGATIVE_INFINITY
  for (const tick of ticks) {
    const x = r.x + (tick / k.data.durationMs) * r.w
    const label = formatDuration(tick)
    const w = width(ctx, label, 400, z.tick, T.tickFont)
    if (x < lastRight + 12 || x + w > stop - 10)
      continue
    if (atEnd && x + w > r.x + r.w - endW - 20)
      continue
    text(ctx, label, x, y, t)
    lastRight = x + w
  }
  if (atEnd)
    text(ctx, end, r.x + r.w, y, { ...t, align: 'right' })
}

// ─── Keys ─────────────────────────────────────────────────────────────────────

/** The speed colours are on the card: the motion, a speed strip, or axes in colour. */
function showsSpeed(k: Kit) {
  return k.lanes.includes('position') || k.lanes.includes('speed') || (k.lanes.includes('axes') && k.opts.axesLook === 'heat')
}

/** The stroke types need a key: their row is there and the mix (which names them) is not. */
function needsKindKey(k: Kit) {
  return k.lanes.includes('type') && !k.cells.some(c => c.mix)
}

/**
 * The keys, one line, ending at `right` with `y` its baseline: "■ full
 * ■ shaft ■ head" when the stroke types need one, "slow ▬▬ fast" when the
 * legend is on. Returns how wide it is (0 for nothing).
 */
function drawKeys(k: Kit, right: number, y: number, o: { measureOnly?: boolean, barW?: number } = {}): number {
  const { ctx, T, z } = k
  const size = z.key
  const t: TextOpts = { weight: 500, size, family: SANS, color: T.muted, shadow: halo(k) }
  const parts: { w: number, draw: (x: number) => void }[] = []
  if (needsKindKey(k)) {
    for (const kind of MOVING_KINDS) {
      const w = size * 0.7 + 5 + width(ctx, kind, 500, size, SANS)
      parts.push({
        w,
        draw: (x) => {
          ctx.fillStyle = T.kind[kind]
          rrect(ctx, { x, y: y - size * 0.68, w: size * 0.7, h: size * 0.7 }, 2)
          ctx.fill()
          text(ctx, kind, x + size * 0.7 + 5, y, t)
        },
      })
    }
  }
  if (k.opts.legend && showsSpeed(k)) {
    const barW = o.barW ?? (k.opts.size === 'banner' ? 96 : 120)
    const lo = 'slow'
    const hi = k.scale.fit ? 'fast · fitted' : 'fast'
    const loW = width(ctx, lo, 500, size, SANS)
    const hiW = width(ctx, hi, 500, size, SANS)
    parts.push({
      w: loW + 8 + barW + 8 + hiW,
      draw: (x) => {
        text(ctx, lo, x, y, t)
        const bx = x + loW + 8
        const g = ctx.createLinearGradient(bx, 0, bx + barW, 0)
        for (let i = 0; i <= 24; i++)
          g.addColorStop(i / 24, rgbCss(tone(k, k.scale.rgb(k.scale.at(i / 24)))))
        rrect(ctx, { x: bx, y: y - size * 0.36 - 3, w: barW, h: 6 }, 3)
        ctx.fillStyle = g
        ctx.fill()
        text(ctx, hi, bx + barW + 8, y, t)
      },
    })
  }
  if (!parts.length)
    return 0
  const gap = size * 1.1
  const total = parts.reduce((a, p) => a + p.w, 0) + gap * (parts.length - 1)
  if (o.measureOnly)
    return total
  let x = right - total
  for (const p of parts) {
    p.draw(x)
    x += p.w + gap
  }
  return total
}

// ─── Numbers ──────────────────────────────────────────────────────────────────

interface CellLook {
  size: number
  labelSize: number
  /** Gap between the label's baseline and the value's top. */
  lead?: number
}

/** How wide a number's value is drawn at `size`. */
function valueWidth(k: Kit, c: StatCell, size: number): number {
  const { ctx, T } = k
  if (c.mix) {
    const ps = size * 0.82
    return c.mix.reduce((a, p, i) => a + (i ? ps * 0.5 : 0) + ps * 0.46 + 5 + width(ctx, `${p.pct}%`, T.numWeight, ps, T.numFont, -0.3), 0)
  }
  return width(ctx, c.value, T.numWeight, size, T.numFont, -size * 0.02) + (c.unit ? 3 + width(ctx, c.unit, 500, size * 0.5, SANS) : 0)
}

function labelWidth(k: Kit, c: StatCell, size: number) {
  return width(k.ctx, c.label.toUpperCase(), 600, size, k.T.capsFont, 1.1)
}

function cellWidth(k: Kit, c: StatCell, l: CellLook): number {
  return Math.max(labelWidth(k, c, l.labelSize), valueWidth(k, c, l.size))
}

/** A number's value with its baseline at `y`, from `x` (or ending at `x`, right-aligned). */
function drawValue(k: Kit, c: StatCell, x: number, y: number, size: number, align: 'left' | 'right' = 'left') {
  const { ctx, T } = k
  const sh = halo(k)
  let at = align === 'right' ? x - valueWidth(k, c, size) : x
  if (c.mix) {
    // A square of each kind's colour and its share: the label over it names them in order.
    const ps = size * 0.82
    c.mix.forEach((p, i) => {
      if (i)
        at += ps * 0.5
      ctx.fillStyle = T.kind[p.kind]
      rrect(ctx, { x: at, y: y - ps * 0.6, w: ps * 0.46, h: ps * 0.46 }, 2)
      ctx.fill()
      at += ps * 0.46 + 5
      at += text(ctx, `${p.pct}%`, at, y, { weight: T.numWeight, size: ps, family: T.numFont, color: T.text, spacing: -0.3, shadow: sh })
    })
    return
  }
  at += text(ctx, c.value, at, y, { weight: T.numWeight, size, family: T.numFont, color: T.text, spacing: -size * 0.02, shadow: sh })
  if (c.unit)
    text(ctx, c.unit, at + 3, y, { weight: 500, size: size * 0.5, family: SANS, color: T.muted, shadow: sh })
}

/** A number with its label over it, from the top at `y`. Returns its bottom. */
function drawCell(k: Kit, c: StatCell, x: number, y: number, l: CellLook) {
  const ly = y + l.labelSize * 0.8
  text(k.ctx, c.label.toUpperCase(), x, ly, { weight: 600, size: l.labelSize, family: k.T.capsFont, color: k.T.faint, spacing: 1.1, shadow: halo(k) })
  const vy = ly + (l.lead ?? 6) + l.size * 0.74
  drawValue(k, c, x, vy, l.size)
  return vy
}

/** Height of a number with its label. */
function cellHeight(l: CellLook) {
  return l.labelSize * 0.8 + (l.lead ?? 6) + l.size * 0.74
}

/**
 * The numbers in a row from `x`, `avail` wide, top at `y`: as big as they
 * all fit (down to the size's smallest), with hairlines between; those that
 * still do not fit are left out and reported. Returns the row's width.
 */
function drawStatRow(k: Kit, x: number, y: number, avail: number, o: { max?: number, min?: number, gap?: number, lines?: boolean, spread?: boolean } = {}): number {
  const cells = k.cells
  if (!cells.length)
    return 0
  const labelSize = k.z.statLabel
  const gap = o.gap ?? 34
  const fit = fitRow(size => cells.map(c => cellWidth(k, c, { size, labelSize })), avail, o.max ?? k.z.statValue[0], o.min ?? k.z.statValue[1], gap)
  const shown = cells.slice(0, fit.count)
  k.report.droppedStats.push(...cells.slice(fit.count).map(c => c.id))
  const widths = shown.map(c => cellWidth(k, c, { size: fit.size, labelSize }))
  const used = widths.reduce((a, b) => a + b, 0)
  // Spread: the row fills its width, the gaps grow to match.
  const g = o.spread && shown.length > 1 ? Math.max(gap, (avail - used) / (shown.length - 1)) : gap
  let at = x
  shown.forEach((c, i) => {
    if (i > 0 && o.lines !== false) {
      k.ctx.fillStyle = k.T.hair
      k.ctx.fillRect(Math.round(at - g / 2), y + 2, 1, cellHeight({ size: fit.size, labelSize }) + 4)
    }
    drawCell(k, c, at, y, { size: fit.size, labelSize })
    at += widths[i] + g
  })
  return at - g - x
}

/** Whether every number fits in a row `avail` wide, at the size's smallest. */
function statsFit(k: Kit, avail: number, gap = 34) {
  const labelSize = k.z.statLabel
  return fitRow(size => k.cells.map(c => cellWidth(k, c, { size, labelSize })), avail, k.z.statValue[1], k.z.statValue[1], gap).count === k.cells.length
}

/** How tall a row of numbers is at the size's biggest. */
function statRowHeight(k: Kit) {
  return k.cells.length ? cellHeight({ size: k.z.statValue[0], labelSize: k.z.statLabel }) + 4 : 0
}

/**
 * The numbers as tiles filling `r`, in as many rows as there is height for
 * (about `cols` to a row): each row shared by its tiles in proportion to
 * what they hold, so the stroke mix gets a wider tile than a length; the
 * values all one size, as big as every tile allows.
 */
function drawStatTiles(k: Kit, r: Rect, cols: number) {
  const { ctx, T } = k
  const cells = k.cells
  if (!cells.length)
    return
  const labelSize = k.z.statLabel
  const gap = 10
  const pad = 14
  const min = k.z.statValue[1]
  const tileMin = labelSize + 18 + min * 0.74
  const maxRows = Math.max(1, Math.floor((r.h + gap) / (tileMin + gap)))
  const natural = (c: StatCell) => cellWidth(k, c, { size: min, labelSize }) + pad * 2
  let rowsN = Math.max(1, Math.min(maxRows, Math.ceil(cells.length / cols)))
  const split = (n: number) => {
    const per = Math.ceil(cells.length / n)
    return Array.from({ length: Math.ceil(cells.length / per) }, (_, i) => cells.slice(i * per, (i + 1) * per))
  }
  let rows = split(rowsN)
  const fitsRow = (row: StatCell[]) => row.reduce((a, c) => a + natural(c), 0) + gap * (row.length - 1) <= r.w
  while (rowsN < maxRows && !rows.every(fitsRow))
    rows = split(++rowsN)
  const rowH = (r.h - gap * (rows.length - 1)) / rows.length
  const placed: [StatCell, Rect][] = []
  rows.forEach((row, ri) => {
    const nat = row.map(natural)
    const extra = (r.w - gap * (row.length - 1) - nat.reduce((a, b) => a + b, 0)) / row.length
    let x = r.x
    row.forEach((c, i) => {
      const w = Math.max(0, nat[i] + extra)
      placed.push([c, { x: Math.round(x), y: Math.round(r.y + ri * (rowH + gap)), w: Math.round(x + w) - Math.round(x), h: Math.round(rowH) }])
      x += w + gap
    })
  })
  // One size for every value: the biggest each tile can take.
  let size = Math.min(k.z.statValue[0], (rowH - labelSize - 18) / 0.74)
  while (size > 12 && placed.some(([c, t]) => cellWidth(k, c, { size, labelSize }) > t.w - pad * 2))
    size -= 1
  for (const [cell, t] of placed) {
    if (size < 12 || cellWidth(k, cell, { size, labelSize }) > t.w - pad * 2) {
      k.report.droppedStats.push(cell.id)
      continue
    }
    rrect(ctx, t, T.wellRadius + 3)
    ctx.fillStyle = T.dark ? (k.assets.frame ? 'rgba(40,41,46,0.86)' : 'rgba(255,255,255,0.05)') : 'rgba(255,255,255,0.75)'
    ctx.fill()
    if (!T.dark) {
      ctx.strokeStyle = T.hair
      ctx.lineWidth = 1
      ctx.stroke()
    }
    const h = cellHeight({ size, labelSize })
    drawCell(k, cell, t.x + pad, t.y + (t.h - h) / 2, { size, labelSize })
  }
}

/**
 * The numbers in a column, `r` wide: the label on the left, the value on the
 * right, a hairline under each. The mix takes two lines. Those that do not
 * fit down the column are left out and reported.
 */
function drawStatColumn(k: Kit, r: Rect) {
  const { ctx, T } = k
  const cells = k.cells
  const labelSize = k.z.statLabel
  // As big as they fit, rows at least the value's height apart.
  const lines = cells.reduce((a, c) => a + (c.mix ? 2 : 1), 0)
  let size = Math.round(k.z.statValue[0] * 0.8)
  let rowH = Math.min(size * 1.6, r.h / Math.max(1, lines))
  size = Math.max(14, Math.min(size, rowH / 1.35))
  rowH = Math.max(rowH, size * 1.3)
  let y = r.y
  for (const c of cells) {
    const h = rowH * (c.mix ? 2 : 1)
    if (y + h > r.y + r.h + 1) {
      k.report.droppedStats.push(c.id)
      continue
    }
    const base = y + rowH / 2 + labelSize * 0.36
    text(ctx, c.label.toUpperCase(), r.x, base, { weight: 600, size: labelSize, family: T.capsFont, color: T.faint, spacing: 1.1 })
    if (c.mix) {
      // The shares under the label, and a bar of the kinds across under those.
      const vy = y + rowH + rowH * 0.3
      drawValue(k, c, r.x + r.w, vy, size * 0.9, 'right')
      const bar: Rect = { x: r.x, y: vy + rowH * 0.3, w: r.w, h: 6 }
      let bx = bar.x
      for (const p of c.mix) {
        ctx.fillStyle = T.kind[p.kind]
        const w = (p.pct / 100) * bar.w
        ctx.fillRect(bx, bar.y, w, bar.h)
        bx += w
      }
    }
    else {
      drawValue(k, c, r.x + r.w, base + (size * 0.74 - labelSize * 0.72) / 2, size, 'right')
    }
    y += h
    if (y < r.y + r.h - 4) {
      ctx.fillStyle = T.hair
      ctx.fillRect(r.x, Math.round(y) - 0.5, r.w, 1)
    }
  }
}

// ─── Header ───────────────────────────────────────────────────────────────────

/** "by Name · 4 axes · 6 chapters", leaving out what is not there. */
function metaLine(k: Kit): string {
  const parts: string[] = []
  if (k.data.creator.trim())
    parts.push(`by ${k.data.creator.trim()}`)
  const n = k.data.axes.length
  if (n > 1)
    parts.push(`${n} axes`)
  if (k.chapters.length > 1)
    parts.push(`${k.chapters.length} chapters`)
  return parts.join('  ·  ')
}

interface HeaderOpts {
  x: number
  y: number
  w: number
  /** Lines the title may take. */
  lines?: number
  /** Pills after the meta line, when the look puts them there. */
  pillsInline?: boolean
}

/**
 * The title (one line, or two on the bigger cards when it is long), and
 * under it who made it and how many axes and chapters, with the pills after
 * when they go there. Returns the bottom of the last line.
 */
function drawHeader(k: Kit, o: HeaderOpts): number {
  const { ctx, T, z } = k
  const sh = halo(k)
  const [max, min] = z.title
  const t = fitTitle(measurer(ctx, 650, SANS, -0.4), k.data.title, o.w, max, Math.round(min + (max - min) * 0.4), min, o.lines ?? 1)
  let y = o.y + t.size * 0.76
  t.lines.forEach((line, i) => {
    if (i > 0)
      y += t.size * 1.12
    text(ctx, line, o.x, y, { weight: 650, size: t.size, family: SANS, color: T.text, spacing: -0.4, shadow: sh })
  })
  const meta = metaLine(k)
  const hasPills = o.pillsInline && k.data.tags.some(s => s.trim())
  if (!meta && !hasPills)
    return y + t.size * 0.24
  const my = y + z.meta + 10
  let mw = 0
  if (meta) {
    const m = ellipsize(measurer(ctx, 400, SANS), meta, z.meta, o.w)
    mw = text(ctx, m, o.x, my, { weight: 400, size: z.meta, family: SANS, color: T.muted, shadow: sh })
  }
  if (hasPills) {
    const left = o.x + (mw ? mw + 14 : 0)
    drawPills(k, { left }, my - z.meta * 0.34, o.x + o.w - left)
  }
  return my + z.meta * 0.3
}

// ─── Forum, Chart, Paper ──────────────────────────────────────────────────────

function paintBackground(k: Kit) {
  const { ctx, W, H, T } = k
  const card: Rect = { x: 0, y: 0, w: W, h: H }
  const radius = k.opts.style === 'chart' ? 12 : 18
  ctx.save()
  rrect(ctx, card, radius)
  ctx.clip()
  if (k.opts.style === 'forum') {
    const g = ctx.createLinearGradient(0, 0, 0, H)
    g.addColorStop(0, '#26272c')
    g.addColorStop(1, T.bg)
    ctx.fillStyle = g
  }
  else {
    ctx.fillStyle = T.bg
  }
  ctx.fillRect(0, 0, W, H)
  if (k.assets.frame) {
    if (T.dark) {
      const chart = k.opts.style === 'chart'
      drawFrame(ctx, k.assets.frame, card, `blur(${backdropBlur(k, chart ? 6 : 3)}px) brightness(${chart ? 0.34 : 0.42}) saturate(${chart ? 0.7 : 0.85})`)
      const veil = ctx.createLinearGradient(0, 0, 0, H)
      const c = chart ? '13,14,17' : '22,22,26'
      veil.addColorStop(0, `rgba(${c},0.55)`)
      veil.addColorStop(0.5, `rgba(${c},${chart ? 0.5 : 0.35})`)
      veil.addColorStop(1, `rgba(${c},0.65)`)
      ctx.fillStyle = veil
    }
    else {
      // On paper the picture is only a tint: soft, and mostly paper.
      drawFrame(ctx, k.assets.frame, card, `blur(${backdropBlur(k, 8)}px) saturate(0.9)`)
      ctx.fillStyle = 'rgba(250,249,246,0.86)'
    }
    ctx.fillRect(0, 0, W, H)
  }
  if (k.opts.style === 'forum') {
    // A whisper of the brand along the top edge.
    const top = ctx.createLinearGradient(0, 0, W, 0)
    top.addColorStop(0, 'rgba(232,121,249,0)')
    top.addColorStop(0.5, 'rgba(232,121,249,0.55)')
    top.addColorStop(1, 'rgba(232,121,249,0)')
    ctx.fillStyle = top
    ctx.fillRect(0, 0, W, 2)
  }
  ctx.restore()
}

function paintEdge(k: Kit) {
  const { ctx, W, H, T } = k
  const radius = k.opts.style === 'chart' ? 12 : 18
  rrect(ctx, inset({ x: 0, y: 0, w: W, h: H }, 0.5), radius - 0.5)
  ctx.strokeStyle = T.dark ? 'rgba(255,255,255,0.09)' : 'rgba(24,24,28,0.14)'
  ctx.lineWidth = 1
  ctx.stroke()
}

/**
 * Forum, Chart and Paper: the same parts, placed by the look.
 *
 * Pictures: on a banner a panel down the left; on a medium card one picture
 * (or the four in a 2 × 2) at the top left with the title and the numbers
 * beside it; on a tall card one big picture the same way, or the four in a
 * strip under the title. The rows always get the full width under them.
 */
function paintStandard(k: Kit) {
  const { W, H, z } = k
  paintBackground(k)
  const P = z.P
  const inner: Rect = { x: P, y: P - 2, w: W - P * 2, h: H - P * 2 + 2 }
  const size = k.opts.size
  const pics = k.shots.length > 0

  if (pics && size === 'banner') {
    const split = bannerSplit(inner, 4 / 3, 24, 600)
    if (split) {
      standardShots(k, split.panel, 2)
      paintRegion(k, split.rest)
    }
    else {
      paintRegion(k, inner)
    }
  }
  else if (pics && (k.shots.length === 1 || size === 'medium')) {
    // A picture at the top left, the title and the numbers beside it.
    const pw = size === 'tall' ? 600 : 460
    const box: Rect = { x: inner.x, y: inner.y, w: pw, h: Math.round((pw * 9) / 16) }
    standardShots(k, box, 2)
    const beside: Rect = { x: box.x + box.w + 26, y: box.y, w: inner.x + inner.w - box.x - box.w - 26, h: box.h }
    const hb = paintTop(k, beside, { lines: 2, logo: false })
    drawStatTiles(k, { x: beside.x, y: hb + 14, w: beside.w, h: beside.y + beside.h - hb - 14 }, k.cells.length > 4 ? 3 : 2)
    paintBody(k, { x: inner.x, y: box.y + box.h + 22, w: inner.w, h: inner.y + inner.h - box.y - box.h - 22 }, { noStats: true, logoBottom: true })
  }
  else if (pics) {
    // Tall, four pictures: the title, the strip, the numbers, the rows.
    const hb = paintTop(k, inner, { lines: 1, logo: k.T.logoAt === 'top' })
    const strip: Rect = { x: inner.x, y: hb + 18, w: inner.w, h: 0 }
    strip.h = Math.round(((strip.w - 12 * 3) / 4) * 9 / 16)
    standardShots(k, strip, 4)
    const tilesY = strip.y + strip.h + 14
    const tilesH = k.cells.length ? 78 : 0
    if (tilesH)
      drawStatTiles(k, { x: inner.x, y: tilesY, w: inner.w, h: tilesH }, Math.min(6, k.cells.length))
    const bodyY = tilesY + tilesH + (tilesH ? 20 : 6)
    paintBody(k, { x: inner.x, y: bodyY, w: inner.w, h: inner.y + inner.h - bodyY }, { noStats: true })
  }
  else {
    paintRegion(k, inner)
  }
  paintEdge(k)
}

/**
 * The title, the pills and (on Chart and Paper) the logo across the top of
 * `r`. With `statsBeside`, nothing else is placed there. Returns the bottom.
 */
function paintTop(k: Kit, r: Rect, o: { lines: number, logo?: boolean }): number {
  const { T, z } = k
  const logoTop = o.logo ?? T.logoAt === 'top'
  let right = r.x + r.w
  const logoH = z.logo
  if (logoTop) {
    const lw = logoWidth(k, logoH)
    drawLogo(k, right - lw, r.y + (k.opts.logo === 'drawn' ? -4 : 0), logoH)
    right -= lw + 22
  }
  // Pills: up by the logo on Chart, after the meta line on the others.
  const pillsTop = k.opts.style === 'chart'
  if (pillsTop) {
    const used = drawPills(k, { right }, r.y + logoH / 2, Math.min(360, (right - r.x) * 0.45))
    if (used)
      right -= used + 18
  }
  return drawHeader(k, { x: r.x, y: r.y + 2, w: right - r.x, lines: o.lines, pillsInline: !pillsTop })
}

/** A card or the part beside a banner's picture: the header, then the body. */
function paintRegion(k: Kit, r: Rect) {
  const { T, z } = k
  const lines = k.opts.size === 'banner' ? 1 : 2
  if (T.statsAt === 'side' && r.w >= 900) {
    // Paper: a column at the right, the logo at its top and the numbers down it.
    const sideW = Math.round(k.opts.size === 'banner' ? Math.min(300, r.w * 0.3) : Math.min(340, r.w * 0.3))
    const side: Rect = { x: r.x + r.w - sideW, y: r.y, w: sideW, h: r.h }
    const main: Rect = { x: r.x, y: r.y, w: r.w - sideW - 30, h: r.h }
    k.ctx.fillStyle = T.hair
    k.ctx.fillRect(side.x - 15, r.y + 4, 1, r.h - 8)
    const lw = logoWidth(k, z.logo)
    drawLogo(k, side.x + side.w - lw, side.y + (k.opts.logo === 'drawn' ? -4 : 0), z.logo)
    const colTop = side.y + z.logo + 14
    drawStatColumn(k, { x: side.x, y: colTop, w: side.w, h: side.y + side.h - colTop })
    const hb = drawHeader(k, { x: main.x, y: main.y + 2, w: main.w, lines, pillsInline: true })
    paintBody(k, { x: main.x, y: hb + 18, w: main.w, h: main.y + main.h - hb - 18 }, { noStats: true })
    return
  }
  if (T.statsAt === 'top') {
    // Forum: the numbers along the top right, the title beside them; when
    // they would leave the title too little room, along the bottom instead.
    const labelSize = z.statLabel
    const avail = r.w * 0.62
    const fits = fitRow(s => k.cells.map(c => cellWidth(k, c, { size: s, labelSize })), avail, z.statValue[0], z.statValue[1] + 2, 30)
    if (k.cells.length && fits.count === k.cells.length) {
      const widths = k.cells.map(c => cellWidth(k, c, { size: fits.size, labelSize }))
      const rowW = widths.reduce((a, b) => a + b, 0) + 30 * (widths.length - 1)
      // The whole title beside them, on two lines if need be; else the numbers go to the bottom.
      const titleW = r.w - rowW - 36
      const t = fitTitle(measurer(k.ctx, 650, SANS, -0.4), k.data.title, titleW, z.title[0], z.title[1] + 3, z.title[1], 2)
      if (t.lines.join(' ') === k.data.title.trim().replace(/\s+/g, ' ')) {
        drawStatRow(k, r.x + r.w - rowW, r.y + 6, rowW, { max: fits.size, min: fits.size, gap: 30 })
        const hb = drawHeader(k, { x: r.x, y: r.y + 2, w: titleW, lines: 2, pillsInline: true })
        const top = Math.max(hb, r.y + 6 + cellHeight({ size: fits.size, labelSize }))
        paintBody(k, { x: r.x, y: top + 18, w: r.w, h: r.y + r.h - top - 18 }, { noStats: true })
        return
      }
    }
    // The numbers along the bottom: the name goes up by the title.
    const hb = paintTop(k, r, { lines, logo: true })
    paintBody(k, { x: r.x, y: hb + 18, w: r.w, h: r.y + r.h - hb - 18 }, { logoBottom: false })
    return
  }
  const hb = paintTop(k, r, { lines })
  paintBody(k, { x: r.x, y: hb + 18, w: r.w, h: r.y + r.h - hb - 18 }, {})
}

/**
 * The rows, the time under them, the keys and (on Forum) the logo along the
 * bottom; on Chart, and on Forum when the numbers did not fit up top, the
 * numbers in a row along the very bottom.
 */
function paintBody(k: Kit, r: Rect, o: { noStats?: boolean, logoBottom?: boolean }) {
  const { ctx, T, z } = k
  const statsRow = !o.noStats && k.cells.length > 0
  const rowH = statsRow ? statRowHeight(k) : 0
  const footGap = statsRow ? 14 : 0
  const logoBottom = o.logoBottom ?? T.logoAt === 'bottom'
  const logoH = z.logo
  const lw = logoBottom ? logoWidth(k, logoH) : 0
  // The keys go beside the numbers when all of them fit with the keys there,
  // else at the end of the time labels' line.
  const keysW = drawKeys(k, 0, 0, { measureOnly: true })
  const keysInRow = statsRow && !!keysW && statsFit(k, r.w - keysW - 28)
  const stackArea: Rect = { x: r.x, y: r.y, w: r.w, h: r.h - rowH - footGap - (statsRow ? 6 : 0) }
  const tickRight = r.x + r.w - (logoBottom ? lw + 14 : 0)
  const keysRight = tickRight
  const ticksStop = !keysInRow && keysW ? keysRight - keysW - 20 : (logoBottom ? tickRight - 6 : undefined)
  const stack = drawStack(k, stackArea, { ticksStop })
  if (!keysInRow && keysW)
    drawKeys(k, keysRight, stack.ticksY)
  if (logoBottom)
    drawLogo(k, r.x + r.w - lw + (k.opts.logo === 'drawn' ? 4 : 0), stack.box.y + stack.box.h + 5, logoH)
  if (statsRow) {
    const y = r.y + r.h - rowH + 2
    ctx.fillStyle = T.hair
    ctx.fillRect(r.x, Math.round(y - footGap / 2 - 4) + 0.5, r.w, 1)
    drawStatRow(k, r.x, y, r.w - (keysInRow ? keysW + 28 : 0), {})
    if (keysInRow)
      drawKeys(k, r.x + r.w, y + rowH - 6)
  }
}

// ─── Poster ───────────────────────────────────────────────────────────────────
// Bold and dark: the rows run to the card's right edge and the motion glows,
// the type is big, the numbers are the second thing you read.

const POSTER_SHADOW = 'rgba(0,0,0,0.7)'

/** Seeded so a card always comes out the same. */
function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return ((s >>> 0) % 100_000) / 100_000
  }
}

function grain(ctx: Ctx, r: Rect, amount: number, seed = 7) {
  const rand = rng(seed)
  ctx.save()
  for (let i = 0; i < amount; i++) {
    const x = r.x + rand() * r.w
    const y = r.y + rand() * r.h
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.25)'
    ctx.fillRect(x, y, 1, 1)
  }
  ctx.restore()
}

function posterBackdrop(k: Kit, glowY: number, under?: () => void) {
  const { ctx, W, H, T } = k
  ctx.fillStyle = T.bg
  ctx.fillRect(0, 0, W, H)
  // A tall card's pictures across its top are its frame: they fade into the dark.
  if (k.assets.frame && !(k.opts.size === 'tall' && k.shots.length)) {
    const r: Rect = { x: 0, y: 0, w: W, h: H }
    drawFrame(ctx, k.assets.frame, r, `blur(${backdropBlur(k, 0)}px) saturate(0.95) brightness(0.62)`)
    const pics = k.shots.length > 0
    const fade = ctx.createLinearGradient(0, 0, 0, H)
    fade.addColorStop(0, `rgba(8,8,10,${pics ? 0.82 : 0.45})`)
    fade.addColorStop(0.5, `rgba(8,8,10,${pics ? 0.86 : 0.8})`)
    fade.addColorStop(1, 'rgba(8,8,10,0.95)')
    ctx.fillStyle = fade
    ctx.fillRect(0, 0, W, H)
  }
  under?.()
  const glow = ctx.createRadialGradient(W * 0.5, glowY, 20, W * 0.5, glowY, W * 0.62)
  glow.addColorStop(0, 'rgba(217,70,239,0.14)')
  glow.addColorStop(1, 'rgba(217,70,239,0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)
  grain(ctx, { x: 0, y: 0, w: W, h: H }, Math.round((W * H) / 220))
}

/**
 * Poster pictures run to the card's edge and melt into it: a fade on the
 * side (or the bottom) that meets the rest of the card.
 */
function posterPictures(k: Kit, r: Rect, cols: number, fade: 'right' | 'bottom') {
  const { ctx } = k
  const tiles = k.shots.length > 1 ? tileGrid(r, k.shots.length, cols, 3) : [r]
  k.shots.forEach((s, i) => {
    ctx.save()
    ctx.beginPath()
    ctx.rect(tiles[i].x, tiles[i].y, tiles[i].w, tiles[i].h)
    ctx.clip()
    ctx.fillStyle = '#000'
    ctx.fillRect(tiles[i].x, tiles[i].y, tiles[i].w, tiles[i].h)
    drawFrame(ctx, s.pic, tiles[i], 'none', 0.45)
    ctx.restore()
  })
  const g = fade === 'right'
    ? ctx.createLinearGradient(r.x + r.w - 200, 0, r.x + r.w, 0)
    : ctx.createLinearGradient(0, r.y + r.h * 0.45, 0, r.y + r.h)
  g.addColorStop(0, 'rgba(8,8,10,0)')
  g.addColorStop(0.6, 'rgba(8,8,10,0.62)')
  g.addColorStop(1, fade === 'right' ? 'rgba(8,8,10,0.9)' : 'rgba(8,8,10,1)')
  ctx.fillStyle = g
  ctx.fillRect(r.x, r.y, r.w, r.h)
  const chip = 13
  k.shots.forEach((s, i) => {
    const t = tiles[i]
    const label = formatDuration(s.atMs)
    setFont(ctx, 500, chip, MONO, 1)
    const w = ctx.measureText(label).width + 14
    // One big picture has the title over its foot: its chip goes top right, under the logo.
    const big = fade === 'bottom' && k.shots.length === 1
    const x = big ? t.x + t.w - 48 - w : t.x + 12
    const y = big ? t.y + 100 : t.y + t.h - 32
    rrect(ctx, { x, y, w, h: 22 }, 4)
    ctx.fillStyle = 'rgba(8,8,10,0.72)'
    ctx.fill()
    text(ctx, label, x + w / 2, y + 15.5, { weight: 500, size: chip, family: MONO, color: '#fafafa', spacing: 1, align: 'center' })
  })
}

function kicker(k: Kit): string {
  const c = k.data.creator.trim()
  const tags = k.data.tags.map(t => t.trim()).filter(Boolean)
  const parts = [c ? `script by ${c}` : 'funscript', ...tags]
  return parts.join('  ·  ')
}

function paintPoster(k: Kit) {
  const { ctx, W, H } = k
  ctx.save()
  rrect(ctx, { x: 0, y: 0, w: W, h: H }, 14)
  ctx.clip()
  if (k.opts.size === 'tall')
    posterTall(k)
  else
    posterWide(k)
  ctx.restore()
}

/** Poster on a banner or a medium card: title up top, the rows, the numbers big along the bottom. */
function posterWide(k: Kit) {
  const { ctx, W, H, T, z } = k
  const medium = k.opts.size === 'medium'
  const P = medium ? 42 : 36
  const split = k.shots.length ? bannerSplit({ x: 0, y: 0, w: W, h: H }, medium ? 0.95 : 1.12, 0, 640) : null
  const textX = split ? split.panel.w + 24 : P
  posterBackdrop(k, H * 0.55)
  if (split)
    posterPictures(k, split.panel, 2, 'right')

  // Top: kicker, title, the logo.
  const logoH = z.logo + 6
  const lw = logoWidth(k, logoH)
  drawLogo(k, W - P - lw + (k.opts.logo === 'drawn' ? 8 : 0), medium ? 24 : 16, logoH)
  const kick = ellipsize(measurer(ctx, 500, MONO, 3), kicker(k).toUpperCase(), z.pill, W - textX - P - lw - 30)
  text(ctx, kick, textX, medium ? 50 : 42, { weight: 500, size: z.pill, family: MONO, color: T.accent, spacing: 3, shadow: POSTER_SHADOW })
  const maxW = W - textX - P - lw - 30
  const t = medium
    ? fitTitle(measurer(ctx, 800, SANS, -1.4), k.data.title, maxW, 54, 44, 34)
    : fitTitle(measurer(ctx, 800, SANS, -1.2), k.data.title, maxW, 46, 26, 26, 1)
  let ty = (medium ? 50 : 42) + 14 + t.size * 0.76
  t.lines.forEach((line, i) => {
    if (i)
      ty += t.size * 0.98
    text(ctx, line, textX - 2, ty, { weight: 800, size: t.size, family: SANS, color: T.text, spacing: medium ? -1.4 : -1.2, shadow: POSTER_SHADOW })
  })

  // Bottom: the numbers, big; the keys on the right.
  const statsH = k.cells.length ? cellHeight({ size: medium ? 38 : 30, labelSize: z.statLabel }) : 0
  const statsY = H - (medium ? 34 : 24) - statsH
  const keysW = drawKeys(k, 0, 0, { measureOnly: true })
  const statGap = split ? 26 : medium ? 40 : 34
  // The keys by the numbers when they all fit with them, else on the time labels' line.
  const keysByStats = !!keysW && (!k.cells.length || statsFit(k, W - P - textX - keysW - 30, statGap))
  if (k.cells.length)
    drawStatRow(k, textX, statsY, W - P - textX - (keysByStats ? keysW + 30 : 0), { max: medium ? 38 : 30, min: z.statValue[1], gap: statGap, lines: false })
  if (keysByStats)
    drawKeys(k, W - P, statsY + statsH - 4)

  // The rows between, running off the right edge.
  const top = ty + (medium ? 26 : 18)
  const area: Rect = { x: textX, y: top, w: W - P - textX, h: statsY - (k.cells.length ? 22 : 8) - top }
  const stack = drawStack(k, area, { bleedTo: W, glow: 14, ticksStop: keysW && !keysByStats ? W - P - keysW - 20 : undefined })
  if (keysW && !keysByStats)
    drawKeys(k, W - P, stack.ticksY)
}

function posterTall(k: Kit) {
  const { ctx, W, H, T, z } = k
  const P = 48
  const one = k.shots.length === 1
  const four = k.shots.length > 1
  const pictured = one || four
  const rowY = H - 50
  const logoH = 58
  const lw = logoWidth(k, logoH)
  // Top down. With pictures: the pictures, the title (over the foot of one
  // big one, under four), the rows in what is left above the numbers.
  // Without: the rows up top, the title huge on the numbers.
  const picH = one ? 360 : four ? Math.round(((W - 9) / 4) * 9 / 16) : 0
  const kickY = four ? picH + 44 : 62
  let title: { lines: string[], size: number, y: number } | null = null
  let stackTop: number
  let stackBottom: number
  const statsTop = rowY - 70
  if (pictured) {
    const t = one
      ? fitTitle(measurer(ctx, 800, SANS, -2), k.data.title, W - P * 2, 64, 50, 38)
      : fitTitle(measurer(ctx, 800, SANS, -2), k.data.title, W - P * 2, 60, 46, 36)
    const lineH = t.size * 0.98
    const first = one ? picH + 22 - (t.lines.length - 1) * lineH : kickY + 18 + t.size * 0.78
    title = { ...t, y: first }
    stackTop = first + (t.lines.length - 1) * lineH + 34
    stackBottom = statsTop - 26
  }
  else {
    stackTop = 104
    stackBottom = 520
  }
  posterBackdrop(k, (stackTop + stackBottom) / 2, pictured
    ? () => {
        posterPictures(k, { x: 0, y: 0, w: W, h: picH }, 4, 'bottom')
        const g = ctx.createLinearGradient(0, 0, 0, 110)
        g.addColorStop(0, 'rgba(8,8,10,0.6)')
        g.addColorStop(1, 'rgba(8,8,10,0)')
        ctx.fillStyle = g
        ctx.fillRect(0, 0, W, 110)
      }
    : undefined)

  drawLogo(k, W - P - lw + (k.opts.logo === 'drawn' ? 10 : 0), 24, logoH)
  const kick = ellipsize(measurer(ctx, 500, MONO, 3), kicker(k).toUpperCase(), 14, W - P * 2 - lw - 30)
  text(ctx, kick, P, kickY, { weight: 500, size: 14, family: MONO, color: T.accent, spacing: 3, shadow: POSTER_SHADOW })

  // The keys at the end of the time labels' line.
  const keysW = drawKeys(k, 0, 0, { measureOnly: true })
  const stack = drawStack(k, { x: P, y: stackTop, w: W - P * 2, h: stackBottom - stackTop }, { bleedTo: W, ticksStop: W - P - (keysW ? keysW + 24 : 0), glow: 20 })
  if (keysW)
    drawKeys(k, W - P, stack.ticksY)

  if (title) {
    let y = title.y
    for (const line of title.lines) {
      text(ctx, line, P - 3, y, { weight: 800, size: title.size, family: SANS, color: T.text, spacing: -2, shadow: POSTER_SHADOW })
      y += title.size * 0.98
    }
  }
  else {
    const t = fitTitle(measurer(ctx, 800, SANS, -2.5), k.data.title, W - P * 2, 80, 64, 40)
    const lineH = t.size * 0.98
    let y = rowY - 112 - (t.lines.length - 1) * lineH
    y = Math.max(y, stack.ticksY + 30 + t.size * 0.75)
    for (const line of t.lines) {
      text(ctx, line, P - 3, y, { weight: 800, size: t.size, family: SANS, color: T.text, spacing: -2.5, shadow: POSTER_SHADOW })
      y += lineH
    }
  }

  // Numbers in a row with hairlines between, as big as they fit.
  if (k.cells.length)
    drawStatRow(k, P, statsTop + 8, W - P * 2, { max: 40, min: z.statValue[1], gap: 34, spread: true })

  // How the time splits by speed: a thin bar along the bottom edge.
  const mix = speedMix(k.main?.actions ?? [])
  let x = 0
  for (const b of mix) {
    if (b.share <= 0)
      continue
    ctx.fillStyle = k.scale.color(b.sample)
    ctx.fillRect(x, H - 6, b.share * W + 0.5, 6)
    x += b.share * W
  }
}
