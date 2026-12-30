/**
 * Which controls the player shows, and presets for them (Settings → Player
 * controls). Two surfaces:
 *
 * - The desktop dock (NowPlayingBar). Each of its controls can be hidden;
 *   play, previous, next, mute and fullscreen always stay.
 * - The phone: up to two quick buttons on the player bar beside the
 *   transport (CompactDock), and a strip of buttons over one side of the
 *   video (PhoneStrip). All of it stays in the "…" controls too.
 *
 * A preset is followed as it is, so controls added later turn up in it.
 * Changing one control copies the preset into "custom" first.
 *
 * Plugins' commands can be buttons too, on the dock and the strip: those are
 * kept apart from the presets (`plugins`), by `<plugin id>/<command id>`, and
 * show while the plugin is on and has the command.
 */

export type DockItem
  = | 'star' | 'rating' | 'shuffle' | 'repeat'
    | 'chapters' | 'peaks' | 'heatmap'
    | 'edge' | 'came' | 'mood' | 'intensity'
    | 'device' | 'motion' | 'binaural'
    | 'speed' | 'tempo' | 'loop' | 'offset' | 'vr'
    | 'subtitles' | 'sound' | 'volume' | 'queue' | 'popout'

export type PhoneItem
  = | 'edge' | 'came' | 'mood' | 'peak' | 'finish' | 'chapters' | 'seek'
    | 'intensity' | 'intensitySlider' | 'speed' | 'tempo' | 'loop' | 'reel' | 'reelBan' | 'mute' | 'star'

export type StripSide = 'left' | 'right'

export interface ControlInfo<T extends string> {
  id: T
  label: string
  icon: string
  /** Said under it in Settings. */
  hint?: string
}

export interface PhoneControlInfo extends ControlInfo<PhoneItem> {
  /** Room it takes on the player bar, in buttons; 0: strip only. */
  slots: 0 | 1 | 2
  /** Its height on the strip, px. */
  height: number
}

export interface DockGroup { label: string, items: ControlInfo<DockItem>[] }

/**
 * Double / half strokes' look: the strokes icon with a number beside it
 * (TEMPO_TEXT). It read "×1" once, which beside the speed button's "1×" looked
 * like the same control twice.
 */
export const TEMPO_ICON = 'i-carbon-chart-line'

export const DOCK_GROUPS: DockGroup[] = [
  { label: 'Now playing and transport', items: [
    { id: 'star', label: 'Star', icon: 'i-carbon-star' },
    { id: 'rating', label: 'Rating', icon: 'i-carbon-star-review', hint: 'One to five stars, for a library video' },
    { id: 'shuffle', label: 'Shuffle', icon: 'i-carbon-shuffle' },
    { id: 'repeat', label: 'Repeat', icon: 'i-carbon-repeat' },
  ] },
  { label: 'Beside the timeline', items: [
    { id: 'chapters', label: 'Chapters', icon: 'i-carbon-list', hint: 'Skip either way, or pick from the list' },
    { id: 'peaks', label: 'Next peak and Finish', icon: 'i-carbon-fire' },
    { id: 'heatmap', label: 'Heatmap switch', icon: 'i-carbon-chart-histogram' },
  ] },
  { label: 'Session', items: [
    { id: 'edge', label: 'Edge', icon: 'i-carbon-temperature-hot', hint: 'A running edge shows anyway' },
    { id: 'came', label: 'I came', icon: 'i-carbon-rain-drop' },
    { id: 'mood', label: 'Let playhound move it', icon: 'i-carbon-magic-wand', hint: 'No script needed: starts or stops the mood picked in Motion' },
    { id: 'intensity', label: 'Intensity knob', icon: 'i-carbon-meter-alt' },
  ] },
  { label: 'Status', items: [
    { id: 'device', label: 'Device and heart rate', icon: 'i-carbon-plug' },
    { id: 'motion', label: 'Motion meter', icon: 'i-carbon-activity' },
    { id: 'binaural', label: 'Binaural tone', icon: 'i-carbon-headphones' },
  ] },
  { label: 'Tools', items: [
    { id: 'speed', label: 'Playback speed', icon: 'i-carbon-meter' },
    { id: 'tempo', label: 'Double / half strokes', icon: TEMPO_ICON, hint: 'The script\'s own tempo; the video plays on as it is' },
    { id: 'loop', label: 'A–B loop', icon: 'i-carbon-repeat' },
    { id: 'offset', label: 'Script offset', icon: 'i-carbon-time' },
    { id: 'vr', label: 'VR view', icon: 'i-carbon-3d-cursor' },
  ] },
  { label: 'Right end', items: [
    { id: 'subtitles', label: 'Subtitles', icon: 'i-carbon-closed-caption' },
    { id: 'sound', label: 'Sound', icon: 'i-carbon-audio-console', hint: 'Boost, even out loudness, headphone delay. A boosted video shows it anyway' },
    { id: 'volume', label: 'Volume slider', icon: 'i-carbon-volume-up', hint: 'Mute stays' },
    { id: 'queue', label: 'Queue', icon: 'i-carbon-list-boxes' },
    { id: 'popout', label: 'Pop out', icon: 'i-carbon-popup' },
  ] },
]

export const DOCK_ITEMS: DockItem[] = DOCK_GROUPS.flatMap(g => g.items.map(i => i.id))

/** On the strip, a button is this tall and this far from the next. */
export const STRIP_BUTTON = 44
export const STRIP_GAP = 8

export const PHONE_ITEMS: PhoneControlInfo[] = [
  { id: 'edge', label: 'Edge', icon: 'i-carbon-temperature-hot', slots: 1, height: 44 },
  { id: 'came', label: 'I came', icon: 'i-carbon-rain-drop', slots: 1, height: 44 },
  { id: 'mood', label: 'Let playhound move it', icon: 'i-carbon-magic-wand', hint: 'No script needed: starts or stops the mood picked in Motion', slots: 1, height: 44 },
  { id: 'peak', label: 'Next peak', icon: 'i-carbon-fire', slots: 1, height: 44 },
  { id: 'finish', label: 'Finish', icon: 'i-carbon-flag-filled', slots: 1, height: 44 },
  { id: 'chapters', label: 'Previous and next chapter', icon: 'i-carbon-skip-forward-outline', slots: 2, height: 94 },
  { id: 'seek', label: 'Back and ahead 10 seconds', icon: 'i-carbon-forward-10', slots: 2, height: 94 },
  { id: 'intensity', label: 'Intensity − and +', icon: 'i-carbon-meter-alt', hint: 'With the level between them', slots: 0, height: 120 },
  { id: 'intensitySlider', label: 'Intensity slider', icon: 'i-carbon-meter-alt', hint: 'Drag up and down', slots: 0, height: 168 },
  { id: 'speed', label: 'Playback speed', icon: 'i-carbon-meter', hint: 'Each tap: 1×, 1.5×, 2×, ½×, ¾×', slots: 1, height: 44 },
  { id: 'tempo', label: 'Double / half strokes', icon: TEMPO_ICON, hint: 'Each tap: as written, double, half; the video plays on as it is', slots: 1, height: 44 },
  { id: 'loop', label: 'A–B loop', icon: 'i-carbon-repeat', hint: 'Tap for A, again for B, again to clear', slots: 1, height: 44 },
  { id: 'reel', label: 'Keep longer and Next clip', icon: 'i-carbon-skip-forward', hint: 'While a highlight reel plays', slots: 2, height: 94 },
  { id: 'reelBan', label: 'Never use this clip', icon: 'i-carbon-view-off', hint: 'While a programme plays; the whole video when it plays whole videos', slots: 1, height: 44 },
  { id: 'mute', label: 'Mute', icon: 'i-carbon-volume-mute', slots: 1, height: 44 },
  { id: 'star', label: 'Star', icon: 'i-carbon-star', slots: 1, height: 44 },
]

const PHONE_BY_ID = new Map(PHONE_ITEMS.map(i => [i.id, i]))
export const phoneItem = (id: PhoneItem) => PHONE_BY_ID.get(id)!

/** Room beside the transport on the phone's player bar, in buttons. */
export const BAR_SLOTS = 2

export interface Preset<T> {
  id: string
  label: string
  hint: string
  value: T
}

export const DOCK_PRESETS: Preset<DockItem[]>[] = [
  {
    id: 'everything',
    label: 'Everything',
    hint: 'All of it, folding into ⋯ as the window narrows',
    value: DOCK_ITEMS,
  },
  {
    id: 'simple',
    label: 'Simple',
    hint: 'A plain video player',
    value: ['star', 'shuffle', 'repeat', 'chapters', 'subtitles', 'volume', 'queue', 'popout'],
  },
  {
    id: 'session',
    label: 'Session',
    hint: 'The device, peaks, edges and intensity',
    value: ['star', 'chapters', 'peaks', 'heatmap', 'edge', 'came', 'mood', 'intensity', 'device', 'motion', 'volume', 'queue'],
  },
  {
    id: 'scripting',
    label: 'Script work',
    hint: 'Speed, loop, offset and the heatmap',
    value: ['chapters', 'peaks', 'heatmap', 'intensity', 'device', 'motion', 'speed', 'tempo', 'loop', 'offset', 'vr', 'volume', 'queue'],
  },
]

export interface PhoneSet {
  bar: PhoneItem[]
  strip: PhoneItem[]
}

export const PHONE_PRESETS: Preset<PhoneSet>[] = [
  {
    id: 'simple',
    label: 'Simple',
    hint: 'Edge on the bar; nothing over the video',
    value: { bar: ['edge'], strip: [] },
  },
  {
    id: 'session',
    label: 'Session',
    hint: 'Intensity, peaks and Finish beside the video',
    value: { bar: ['edge', 'came'], strip: ['intensity', 'peak', 'finish'] },
  },
  {
    id: 'reel',
    label: 'Highlight reel',
    hint: 'Keep longer, Next clip, Never use this clip, double / half strokes, and intensity',
    value: { bar: ['edge'], strip: ['reel', 'reelBan', 'tempo', 'intensity'] },
  },
  {
    id: 'everything',
    label: 'Everything',
    hint: 'Every button there is room for',
    value: { bar: ['edge', 'came'], strip: ['intensitySlider', 'peak', 'finish', 'chapters', 'seek', 'speed', 'tempo', 'loop', 'reel', 'reelBan'] },
  },
]

/** Plugins' commands picked as buttons, by `<plugin id>/<command id>`. */
export interface PluginPicks {
  dock: string[]
  strip: string[]
}

export interface PlayerControlsPrefs {
  dock: { preset: string, custom: DockItem[] }
  phone: { preset: string, custom: PhoneSet, side: StripSide, always: boolean }
  plugins: PluginPicks
}

export const DEFAULT_PREFS: PlayerControlsPrefs = {
  dock: { preset: 'everything', custom: [...DOCK_ITEMS] },
  phone: { preset: 'simple', custom: { bar: ['edge'], strip: [] }, side: 'right', always: false },
  plugins: { dock: [], strip: [] },
}

/** The key a plugin's command is picked by. */
export const pluginKey = (pluginId: string, commandId: string) => `${pluginId}/${commandId}`
const isPluginKey = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && /^[^/]+\/./.test(v)
/** Enough for any sane setup; a broken copy can't grow without end. */
const MAX_PLUGIN_PICKS = 24

function pluginPicks(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter(isPluginKey))].slice(0, MAX_PLUGIN_PICKS) : []
}

const DOCK_SET = new Set<string>(DOCK_ITEMS)
const isDockItem = (v: unknown): v is DockItem => typeof v === 'string' && DOCK_SET.has(v)
const isPhoneItem = (v: unknown): v is PhoneItem => typeof v === 'string' && PHONE_BY_ID.has(v as PhoneItem)

/** In catalogue order, each once. */
function ordered<T extends string>(items: readonly T[], order: readonly T[]): T[] {
  const want = new Set(items)
  return order.filter(i => want.has(i))
}
const PHONE_ORDER = PHONE_ITEMS.map(i => i.id)

/** What fits on the bar from these, in order: up to BAR_SLOTS buttons. */
export function fitBar(items: readonly PhoneItem[]): PhoneItem[] {
  const out: PhoneItem[] = []
  let used = 0
  for (const id of items) {
    const s = phoneItem(id).slots
    if (!s || used + s > BAR_SLOTS || out.includes(id))
      continue
    out.push(id)
    used += s
  }
  return out
}

/** Stored prefs, read defensively: what is left from an older or hand-edited copy. */
export function normalizePrefs(raw: unknown): PlayerControlsPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const d = r.dock ?? {}
  const p = r.phone ?? {}
  const dockPreset = typeof d.preset === 'string' && (d.preset === 'custom' || DOCK_PRESETS.some(x => x.id === d.preset)) ? d.preset : DEFAULT_PREFS.dock.preset
  const phonePreset = typeof p.preset === 'string' && (p.preset === 'custom' || PHONE_PRESETS.some(x => x.id === p.preset)) ? p.preset : DEFAULT_PREFS.phone.preset
  const custom = p.custom ?? {}
  const plugins = r.plugins ?? {}
  return {
    dock: {
      preset: dockPreset,
      custom: Array.isArray(d.custom) ? ordered(d.custom.filter(isDockItem), DOCK_ITEMS) : [...DEFAULT_PREFS.dock.custom],
    },
    phone: {
      preset: phonePreset,
      custom: {
        bar: Array.isArray(custom.bar) ? fitBar(custom.bar.filter(isPhoneItem)) : [...DEFAULT_PREFS.phone.custom.bar],
        strip: Array.isArray(custom.strip) ? ordered(custom.strip.filter(isPhoneItem), PHONE_ORDER) : [...DEFAULT_PREFS.phone.custom.strip],
      },
      side: p.side === 'left' ? 'left' : 'right',
      always: p.always === true,
    },
    plugins: { dock: pluginPicks(plugins.dock), strip: pluginPicks(plugins.strip) },
  }
}

/** The dock's controls these prefs show. */
export function dockItems(prefs: PlayerControlsPrefs): DockItem[] {
  return DOCK_PRESETS.find(p => p.id === prefs.dock.preset)?.value ?? prefs.dock.custom
}

/** The phone's quick buttons and strip these prefs show. */
export function phoneSet(prefs: PlayerControlsPrefs): PhoneSet {
  const preset = PHONE_PRESETS.find(p => p.id === prefs.phone.preset)?.value ?? prefs.phone.custom
  return { bar: fitBar(preset.bar), strip: ordered(preset.strip, PHONE_ORDER) }
}

/** Show or hide one of the dock's controls: the preset becomes "custom". */
export function toggleDockItem(prefs: PlayerControlsPrefs, id: DockItem): PlayerControlsPrefs {
  const now = dockItems(prefs)
  const next = now.includes(id) ? now.filter(i => i !== id) : ordered([...now, id], DOCK_ITEMS)
  return { ...prefs, dock: { preset: 'custom', custom: next } }
}

/**
 * Put one of the phone's controls on the bar or the strip, or take it off.
 * On the bar a new one pushes out the oldest when there is no room.
 */
export function togglePhoneItem(prefs: PlayerControlsPrefs, where: keyof PhoneSet, id: PhoneItem): PlayerControlsPrefs {
  const now = phoneSet(prefs)
  let next: PhoneSet
  if (where === 'strip') {
    next = { ...now, strip: now.strip.includes(id) ? now.strip.filter(i => i !== id) : ordered([...now.strip, id], PHONE_ORDER) }
  }
  else if (now.bar.includes(id)) {
    next = { ...now, bar: now.bar.filter(i => i !== id) }
  }
  else if (!phoneItem(id).slots) {
    return prefs
  }
  else {
    let bar = [...now.bar, id]
    while (bar.length > 1 && fitBar(bar).length < bar.length)
      bar = bar.slice(1)
    next = { ...now, bar: fitBar(bar) }
  }
  return { ...prefs, phone: { ...prefs.phone, preset: 'custom', custom: next } }
}

/** Put a plugin's command on the dock or the strip, or take it off. */
export function togglePluginItem(prefs: PlayerControlsPrefs, where: keyof PluginPicks, key: string): PlayerControlsPrefs {
  const now = prefs.plugins[where]
  const next = now.includes(key) ? now.filter(k => k !== key) : [...now, key].slice(-MAX_PLUGIN_PICKS)
  return { ...prefs, plugins: { ...prefs.plugins, [where]: next } }
}

/** A strip item's height: a plugin's command is one button. */
export const stripHeight = (id: string) => (id.includes('/') ? STRIP_BUTTON : phoneItem(id as PhoneItem).height)

/**
 * The strip's buttons in columns: down the side of the video, then another
 * column beside the first when it runs out of height.
 */
export function stripColumns<T extends string>(items: readonly T[], height: number, heightOf: (id: T) => number = stripHeight): T[][] {
  const cols: T[][] = []
  let col: T[] = []
  let used = 0
  for (const id of items) {
    const h = Math.min(heightOf(id), Math.max(STRIP_BUTTON, height))
    const need = col.length ? h + STRIP_GAP : h
    if (col.length && used + need > height) {
      cols.push(col)
      col = []
      used = 0
    }
    col.push(id)
    used += col.length > 1 ? h + STRIP_GAP : h
  }
  if (col.length)
    cols.push(col)
  return cols
}

/** What the tempo button steps through: the script's strokes as written, doubled, halved. */
export const TEMPO_STEPS = ['as-is', 'double', 'half'] as const
export type Tempo = typeof TEMPO_STEPS[number]
export const nextTempo = (now: Tempo): Tempo => TEMPO_STEPS[(TEMPO_STEPS.indexOf(now) + 1) % TEMPO_STEPS.length]
export const TEMPO_TEXT: Record<Tempo, string> = { 'as-is': '1', 'double': '2', 'half': '½' }
/** Said by the button (its tooltip and accessible name), after "Double / half strokes". */
export const TEMPO_WORDS: Record<Tempo, string> = { 'as-is': 'as written', 'double': 'doubled', 'half': 'halved' }

/** Playback speeds the phone's speed button steps through. */
export const SPEED_STEPS = [1, 1.5, 2, 0.5, 0.75]

export function nextSpeed(now: number): number {
  const i = SPEED_STEPS.findIndex(s => Math.abs(s - now) < 0.01)
  return i < 0 ? 1 : SPEED_STEPS[(i + 1) % SPEED_STEPS.length]
}

/** Width the dock's right side needs for each of its controls, about; hidden ones leave the room to others. */
export const DOCK_WIDTH: Partial<Record<DockItem, number>> = {
  came: 30,
  mood: 30,
  intensity: 124,
  device: 46,
  motion: 100,
  binaural: 84,
  speed: 48,
  tempo: 40,
  loop: 64,
  offset: 56,
  vr: 40,
  subtitles: 30,
  volume: 92,
  queue: 30,
  popout: 30,
}

/** Room the hidden controls leave on the dock's right side. */
export function dockRoomFreed(shown: ReadonlySet<DockItem>): number {
  let px = 0
  for (const [id, w] of Object.entries(DOCK_WIDTH) as [DockItem, number][]) {
    if (!shown.has(id))
      px += w
  }
  // A group with nothing left in it drops its divider too.
  if (!['speed', 'tempo', 'loop', 'offset', 'vr'].some(i => shown.has(i as DockItem)))
    px += 13
  if (!['device', 'motion', 'binaural'].some(i => shown.has(i as DockItem)))
    px += 13
  return px
}
