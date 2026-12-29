<script setup lang="ts">
import type { SectionId } from './settingsSections'
import type { MotionLevel } from '~/lib/appearance'
import type { TagCount } from '~/lib/tags'
import type { AnyViewId, FloatingId } from '~/lib/views'
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, nextTick, ref, watch } from 'vue'
import { showInFolder } from '~/components/library/useEntryActions'
import { filterLibraryByTag, useLibraryTags } from '~/components/library/useLibraryTags'
import UiKbd from '~/components/ui/UiKbd.vue'
import { AUDIO_VISUALS, useAudioVisual } from '~/composables/useAudioVisual'
import { saveLoopAsClip } from '~/composables/useClips'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { openFaceWindow } from '~/composables/useFaceScreen'
import { coolAfterFinish } from '~/composables/useRules'
import { useSessionActions } from '~/composables/useSessionActions'
import { useSessionMood } from '~/composables/useSessionMood'
import { toast } from '~/composables/useToast'
import { useVideoPicture, VIDEO_PICTURES } from '~/composables/useVideoPicture'
import { useAndroidBack } from '~/lib/android/back'
import { offeredHere } from '~/lib/android/features'
import { plural } from '~/lib/entryInfo'
import { isAndroidApp } from '~/lib/platform'
import { canPickFrame, pickThumbFromPlayer } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { ALL_VIEWS, pluginFloatingId } from '~/lib/views'
import { useAppearanceStore } from '~/stores/appearanceStore'
import { useBookmarkStore } from '~/stores/bookmarkStore'
import { useClipRunStore } from '~/stores/clipRunStore'
import { useClipStore } from '~/stores/clipStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { usePluginStore } from '~/stores/pluginStore'
import { usePrivacyStore } from '~/stores/privacyStore'
import { useQueueStore } from '~/stores/queueStore'
import { useRecordingStore } from '~/stores/recordingStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptEditStore } from '~/stores/scriptEditStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStatsStore } from '~/stores/statsStore'
import { THEMES, useThemeStore } from '~/stores/themeStore'
import { useUiStore } from '~/stores/uiStore'
import { SETTINGS_SECTIONS } from './settingsSections'

/**
 * Ctrl+K: one box that reaches everything — views and panels, commands, and
 * every video in the library, and its tags.
 *
 * Prefixes narrow the search: `>` commands, `/` views and panels, `#` videos.
 * With an empty box it shows what you used last, so the palette doubles as a
 * "do that again" key.
 */
const emit = defineEmits<{ openFile: [] }>()

const ui = useUiStore()
const appearance = useAppearanceStore()
const hotkeys = useHotkeyStore()
const session = useSessionActions()
const control = useSessionControlStore()
const player = usePlayerStore()
const audioVisual = useAudioVisual()
const picture = useVideoPicture()
const playback = usePlaybackStore()
const queue = useQueueStore()
const library = useLibraryStore()
const bookmarks = useBookmarkStore()
const clipStore = useClipStore()
const clipRun = useClipRunStore()
const stats = useStatsStore()
const theme = useThemeStore()
const recorder = useRecordingStore()
const privacy = usePrivacyStore()
const scriptEdit = useScriptEditStore()
const scripts = useScriptStore()
const mood = useSessionMood()

// ─── Items ───────────────────────────────────────────────────────────────────
type Kind = 'command' | 'view' | 'panel' | 'video'

/** Words that find a Settings section besides its name. */
const SECTION_WORDS: Partial<Record<SectionId, string>> = {
  appearance: 'theme dark light colour color accent corners logo interface size sidebar',
  controls: 'buttons dock bar phone quick layout',
  playback: 'next video autoplay sound boost subtitles captions resume',
  edges: 'edge finish came hold cooldown',
  safety: 'panic idle speed limit stop',
  keyboard: 'shortcuts hotkeys keys bind',
  library: 'folder tags thumbnails previews watch',
  network: 'proxy cookies forum eroscripts',
  plugins: 'store extensions add-ons',
  discord: 'rich presence status',
  startup: 'intro splash first run setup',
  privacy: 'lock pin hide',
  updates: 'version new release',
  about: 'version credits thanks links',
  android: 'phone app permissions report',
}
const MOTION_LEVELS: { value: MotionLevel, label: string, hint: string }[] = [
  { value: 'system', label: 'System', hint: 'Follow the computer\'s reduced-motion setting' },
  { value: 'full', label: 'Full', hint: 'Every animation, whatever the system says' },
  { value: 'subtle', label: 'Subtle', hint: 'Short fades only' },
  { value: 'off', label: 'Off', hint: 'Nothing moves but spinners and progress' },
]

interface Item {
  /** Stable, for the recent list. */
  id: string
  kind: Kind
  label: string
  hint?: string
  icon: string
  /** A plugin's own icon, an inline SVG; shown instead of `icon`. */
  svg?: string
  /** Extra words that should find this item without being shown. */
  keywords?: string
  kbd?: string[]
  /** Right-hand note, e.g. "Open" for a panel that is showing. */
  meta?: string
  /** Currently on (theme in use, shuffle on…). */
  on?: boolean
  entry?: VideoEntry
  run: (opts: { shift: boolean }) => void
}

function panic() {
  useSafetyStore().toggle()
}

async function openFolder() {
  try {
    if (await library.pickFolder())
      ui.openView('library')
  }
  catch (err) {
    console.error('Folder pick failed:', err)
  }
}

function starCurrent() {
  const entry = playback.currentEntry
  if (!entry)
    return
  library.toggleStar(entry)
  toast(entry.starred ? 'Starred' : 'Unstarred', { icon: entry.starred ? 'i-carbon-star-filled' : 'i-carbon-star', key: 'star' })
}

/** The mood started, switched or stopped: said, since the palette closes over nothing that shows it. */
function moodSaid() {
  toast(mood.running.value ? `${mood.mood.value.label}: playhound is moving it` : 'Stopped moving the device', { icon: 'i-carbon-magic-wand', key: 'mood' })
}

/** The frame on screen becomes the playing video's library preview, and stays (lib/thumbs.ts). */
async function framePreview(entry: VideoEntry) {
  const at = await pickThumbFromPlayer(entry, player.currentTime)
  if (at === null)
    toast.error('Could not take that frame')
  else
    toast.success('Preview set', { detail: `${entry.basename}, at ${formatTime(at)}`, icon: 'i-carbon-image', key: 'thumb' })
}

function addBookmark() {
  if (!player.videoPath)
    return
  const name = player.videoPath.split(/[\\/]/).pop() ?? player.videoPath
  bookmarks.add(name, player.currentTime)
  toast('Bookmark added', { icon: 'i-carbon-bookmark', key: 'bookmark' })
}

const commands = computed<Item[]>(() => {
  const loaded = !!player.videoUrl
  const has = library.hasVideos
  const current = playback.currentEntry
  const list: (Item | false)[] = [
    loaded && {
      id: 'cmd:play',
      kind: 'command',
      label: player.isPlaying ? 'Pause' : 'Play',
      icon: player.isPlaying ? 'i-carbon-pause-filled' : 'i-carbon-play-filled-alt',
      keywords: 'play pause resume toggle',
      kbd: hotkeys.capsOf('play-pause'),
      run: () => playback.togglePlay(),
    },
    { id: 'cmd:play-link', kind: 'command', label: 'Play a link…', hint: 'Pixeldrain, Gofile, MEGA, Iwara and more', icon: 'i-carbon-link', keywords: 'url stream pixeldrain gofile mega iwara rule34video pmvhaven pornhub twitter yt-dlp paste', run: () => { ui.playLinkOpen = true } },
    { id: 'cmd:face-window', kind: 'command', label: 'Open face window', hint: 'Kerfus on a second screen', icon: 'i-carbon-screen', keywords: 'kerfus face cat second monitor screen display', run: openFaceWindow },
    { id: 'cmd:next', kind: 'command', label: 'Next video', icon: 'i-carbon-skip-forward', keywords: 'skip forward', kbd: hotkeys.capsOf('next'), run: () => void playback.next() },
    loaded && { id: 'cmd:prev', kind: 'command', label: 'Previous video', icon: 'i-carbon-skip-back', keywords: 'back restart', kbd: hotkeys.capsOf('prev'), run: () => void playback.prev() },
    has && { id: 'cmd:random', kind: 'command', label: 'Random scripted video', icon: 'i-carbon-shuffle', keywords: 'surprise any', kbd: hotkeys.capsOf('random'), run: () => {
      ui.openView('player')
      void playback.random()
    } },
    { id: 'cmd:shuffle', kind: 'command', label: queue.shuffle ? 'Turn shuffle off' : 'Turn shuffle on', icon: 'i-carbon-shuffle', keywords: 'shuffle random order', kbd: hotkeys.capsOf('shuffle'), on: queue.shuffle, run: () => playback.toggleShuffle() },
    {
      id: 'cmd:repeat',
      kind: 'command',
      label: 'Cycle repeat',
      hint: { off: 'Now off', all: 'Now repeating all', one: 'Now repeating one' }[queue.repeatMode],
      icon: queue.repeatMode === 'one' ? 'i-carbon-repeat-one' : 'i-carbon-repeat',
      keywords: 'loop repeat one all',
      kbd: hotkeys.capsOf('repeat'),
      on: queue.repeatMode !== 'off',
      run: () => playback.cycleRepeat(),
    },
    loaded && { id: 'cmd:mute', kind: 'command', label: player.isMuted ? 'Unmute' : 'Mute', icon: player.isMuted ? 'i-carbon-volume-up' : 'i-carbon-volume-mute', keywords: 'sound audio volume', kbd: hotkeys.capsOf('mute'), run: () => playback.toggleMute() },
    loaded && { id: 'cmd:fullscreen', kind: 'command', label: 'Toggle fullscreen', icon: 'i-carbon-fit-to-screen', keywords: 'full screen maximise maximize', kbd: hotkeys.capsOf('fullscreen'), run: () => {
      ui.openView('player')
      playback.toggleFullscreen()
    } },
    !!current && { id: 'cmd:star', kind: 'command', label: current.starred ? 'Unstar current video' : 'Star current video', icon: current.starred ? 'i-carbon-star-filled' : 'i-carbon-star', keywords: 'favourite favorite like', kbd: hotkeys.capsOf('star'), on: current.starred, run: starCurrent },
    // With an audio file: what the stage shows.
    ...(player.audioOnly && loaded
      ? AUDIO_VISUALS.map<Item>(v => ({ id: `cmd:audio-visual:${v.value}`, kind: 'command', label: `Show with the track: ${v.label}`, hint: v.hint, icon: v.icon, keywords: 'audio visual stage slideshow wall hypno cover picture', on: audioVisual.value === v.value, run: () => {
          audioVisual.value = v.value
          ui.openView('player')
        } }))
      : []),
    // With a video: the video itself, or something in place of its picture.
    ...(!player.audioOnly && loaded && player.videoKind !== 'external'
      ? VIDEO_PICTURES.map<Item>(v => ({ id: `cmd:video-picture:${v.value}`, kind: 'command', label: `Show for this video: ${v.label}`, hint: v.hint, icon: v.icon, keywords: 'video picture stage slideshow wall hypno cover instead still', on: picture.choice.value === v.value, run: () => {
          picture.set(v.value)
          ui.openView('player')
        } }))
      : []),
    loaded && { id: 'cmd:bookmark', kind: 'command', label: 'Add bookmark here', icon: 'i-carbon-bookmark-add', keywords: 'mark position', kbd: hotkeys.capsOf('bookmark'), run: addBookmark },
    loaded && player.hasLoop && { id: 'cmd:save-clip', kind: 'command', label: 'Save the A–B loop as a clip', icon: 'i-carbon-cut', keywords: 'clip loop ab a-b keep compilation', kbd: hotkeys.capsOf('save-clip'), run: () => void saveLoopAsClip() },
    clipRun.active && { id: 'cmd:clips-stop', kind: 'command', label: 'Stop playing clips', hint: `Clip ${clipRun.position.at} of ${clipRun.position.of}`, icon: 'i-carbon-stop-filled-alt', keywords: 'clips end compilation', run: () => clipRun.stop() },
    clipStore.clips.length > 0 && { id: 'cmd:clips-play-all', kind: 'command', label: 'Play all clips', hint: 'One after another', icon: 'i-carbon-cut', keywords: 'clips compilation loops back to back', run: () => {
      ui.openView('player')
      void clipRun.start(clipStore.newestFirst.map(c => c.id), { label: 'All clips' })
    } },
    ...clipStore.lists.filter(l => l.clipIds.length).map<Item>(l => ({ id: `cmd:clips-list:${l.id}`, kind: 'command', label: `Play clip list: ${l.name}`, hint: plural(l.clipIds.length, 'clip'), icon: 'i-carbon-cut', keywords: 'clips compilation list', run: () => {
      ui.openView('player')
      void clipRun.start(l.clipIds, { label: l.name, listId: l.id })
    } })),
    queue.upcoming.length > 0 && { id: 'cmd:clear-next', kind: 'command', label: 'Clear up next', hint: `${queue.upcoming.length} queued`, icon: 'i-carbon-clean', keywords: 'queue empty', run: () => queue.clearUpcoming() },
    (loaded || scripts.hasScripts) && { id: 'cmd:clear-player', kind: 'command', label: 'Clear the player', hint: 'Stop and unload the video, its scripts and the queue', icon: 'i-carbon-close-outline', keywords: 'close eject unload stop empty reset remove nothing', run: () => void playback.clearPlayer() },
    { id: 'cmd:open-folder', kind: 'command', label: has ? 'Switch folder…' : 'Open folder…', icon: 'i-carbon-folder-add', keywords: 'library directory open browse', run: () => void openFolder() },
    { id: 'cmd:open-file', kind: 'command', label: 'Open video or audio file…', icon: 'i-carbon-document-video', keywords: 'file open single audio mp3', run: () => emit('openFile') },
    library.needsReconnect && !!library.savedFolderName && { id: 'cmd:reconnect', kind: 'command', label: `Reconnect “${library.savedFolderName}”`, icon: 'i-carbon-connect', keywords: 'folder permission restore library', run: () => void library.reconnect() },
    library.hasVideos && library.folders.length > 0 && { id: 'cmd:rescan', kind: 'command', label: 'Rescan library folder', icon: 'i-carbon-renew', keywords: 'refresh reload scan', run: () => void library.rescan() },
    !!current && library.canReveal(current) && { id: 'cmd:show-in-folder', kind: 'command', label: 'Show the playing video in its folder', icon: 'i-carbon-folder-move-to', keywords: 'explorer finder open location file reveal', run: () => void showInFolder(current) },
    !isAndroidApp && scripts.hasScripts && { id: 'cmd:edit-script', kind: 'command', label: scriptEdit.open ? 'Close the script editor' : 'Edit script', hint: 'Move, add and delete points', icon: 'i-carbon-edit', keywords: 'editor points funscript change fix', run: () => {
      if (scriptEdit.open)
        return void scriptEdit.closeEditor()
      ui.openView('player')
      scriptEdit.openEditor()
    } },
    scriptEdit.open && !!scriptEdit.target && {
      id: 'cmd:edit-fill',
      kind: 'command',
      label: scriptEdit.selection.length >= 2 ? 'Fill between the selected points…' : 'Fill or insert a pattern…',
      hint: 'Strokes or a pattern, with a preview',
      icon: 'i-carbon-chart-line-smooth',
      keywords: 'fill generate strokes pattern insert gap sine ramp beats editor',
      kbd: ['Shift', 'I'],
      run: () => scriptEdit.openFill(),
    },
    scriptEdit.open && scriptEdit.selection.length >= 2 && {
      id: 'cmd:edit-save-pattern',
      kind: 'command',
      label: 'Save the selection as a pattern…',
      icon: 'i-carbon-save-series',
      keywords: 'pattern keep reuse editor',
      run: () => scriptEdit.openPatternSave(),
    },
    loaded && !!current && canPickFrame(current) && { id: 'cmd:frame-preview', kind: 'command', label: 'Use this frame as the video\'s preview', hint: 'Its picture in the library, kept', icon: 'i-carbon-image-search', keywords: 'thumbnail preview picture cover poster frame library card', run: () => void framePreview(current) },
    scripts.hasScripts && { id: 'cmd:share-card', kind: 'command', label: 'Share card…', hint: 'A heatmap picture of the script, for its post', icon: 'i-carbon-image', keywords: 'heatmap image picture png post forum eroscripts export share', run: () => { ui.shareCard = { kind: 'loaded' } } },
    scripts.anyTweaked && { id: 'cmd:reset-tweaks', kind: 'command', label: 'Reset script tweaks', hint: 'Play the script as written', icon: 'i-carbon-reset', keywords: 'invert range speed limit smoothing offset strokes repeat humanise axis filler rebound bounce', run: () => scripts.resetTweaks() },
    control.settings.enabled && { id: 'cmd:edge', kind: 'command', label: 'Edge', hint: 'Back everything off, then build again', icon: 'i-carbon-hourglass', keywords: 'close hold stop slow cooldown', kbd: hotkeys.capsOf('edge'), run: () => session.edge('ui') },
    loaded && { id: 'cmd:next-peak', kind: 'command', label: 'Jump to the next peak', icon: 'i-carbon-skip-forward-outline', keywords: 'good part intense fast chapter', kbd: hotkeys.capsOf('next-peak'), run: () => session.nextPeak() },
    loaded && { id: 'cmd:finish', kind: 'command', label: 'Finish', hint: 'Jump to the most intense part', icon: 'i-carbon-flash', keywords: 'climax end peak best', kbd: hotkeys.capsOf('finish'), run: () => session.finish() },
    loaded && { id: 'cmd:came', kind: 'command', label: 'I came', hint: 'Mark it on this video', icon: 'i-carbon-rain-drop', keywords: 'came cum finished orgasm mark', kbd: hotkeys.capsOf('came'), run: () => session.came() },
    useProgrammeBans().canBan().clip && { id: 'cmd:ban-clip', kind: 'command', label: 'Never use this clip', hint: 'In programmes: on to the next one, with an Undo', icon: 'i-carbon-view-off', keywords: 'programme reel blacklist ban never exclude skip intro credits worthless hide block', kbd: hotkeys.capsOf('ban-clip'), run: () => void useProgrammeBans().banCurrent('clip') },
    !!current && !useProgrammeBans().isBanned(current.name) && { id: 'cmd:ban-video', kind: 'command', label: 'Never use this video in programmes', hint: 'Highlight reels and whole-video programmes leave it out', icon: 'i-carbon-misuse', keywords: 'programme reel blacklist ban never exclude skip hide block video', kbd: hotkeys.capsOf('ban-video'), run: () => void useProgrammeBans().banVideo(current.name) },
    { id: 'cmd:banned', kind: 'command', label: 'Programmes: never-used list…', hint: 'What programmes leave out, to take things off again', icon: 'i-carbon-view-off', keywords: 'programme reel blacklist banned never used excluded list unban restore', run: () => useProgrammeBans().openList() },
    { id: 'cmd:finish-back', kind: 'command', label: 'Mark finishes earlier…', hint: control.finishBackSec ? `${control.finishBackSec} s back now · Settings → Edges and finishes` : 'Settings → Edges and finishes', icon: 'i-carbon-rain-drop', keywords: 'came cum finish orgasm mark late earlier back offset delay seconds bookmark', run: () => {
      ui.settingsSection = 'edges'
      ui.settingsOpen = true
      // The setting is the section's last card: bring it into sight once Settings is open.
      setTimeout(() => document.getElementById('settings-finish-back')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 400)
    } },
    { id: 'cmd:finish-cool', kind: 'command', label: coolAfterFinish.value ? 'Don\'t cool down after I came' : 'Cool down after I came', hint: 'Eases down, then pauses', icon: 'i-carbon-temperature-frigid', keywords: 'came cum finish orgasm cooldown slow stop pause rule', run: () => (coolAfterFinish.value = !coolAfterFinish.value) },
    {
      id: 'cmd:mood',
      kind: 'command',
      label: mood.running.value ? 'Stop moving the device' : 'Let playhound move it',
      hint: mood.running.value ? `${mood.mood.value.label}, no script` : `${mood.mood.value.label}: no script needed`,
      icon: 'i-carbon-magic-wand',
      keywords: 'mood auto generate session device move stroke without no script edgy relaxed playful intense tease balanced',
      on: mood.running.value,
      run: () => {
        mood.toggle()
        moodSaid()
      },
    },
    // Each mood by name, the user's own too; only when searching, so the empty list stays short.
    ...mood.all.value.map<Item>(m => ({
      id: `cmd:mood-${m.id}`,
      kind: 'command',
      label: `Let playhound move it: ${m.label}`,
      hint: m.hint,
      icon: m.icon,
      keywords: `mood auto generate session device move stroke without no script${m.custom ? ' my own custom' : ''}`,
      on: mood.running.value && mood.moodId.value === m.id,
      meta: mood.running.value && mood.moodId.value === m.id ? 'On' : undefined,
      run: () => {
        mood.start(m.id)
        moodSaid()
      },
    })),
    {
      id: 'cmd:record',
      kind: 'command',
      label: recorder.recording ? 'Stop recording' : 'Record',
      hint: recorder.recording ? 'Then save it or discard it' : 'Save what the device does as a funscript',
      icon: recorder.recording ? 'i-carbon-stop-filled-alt' : 'i-carbon-recording-filled',
      keywords: 'record capture save funscript session take',
      kbd: hotkeys.capsOf('record'),
      on: recorder.recording,
      run: () => recorder.toggle(),
    },
    { id: 'cmd:panic', kind: 'command', label: 'Panic', hint: 'Stop everything and cover the screen', icon: 'i-carbon-warning-hex', keywords: 'stop emergency hide boss', kbd: hotkeys.capsOf('panic'), run: panic },
    privacy.enabled && { id: 'cmd:lock', kind: 'command', label: 'Lock now', hint: 'Pauses everything; your PIN opens it again', icon: 'i-carbon-locked', keywords: 'lock pin privacy hide away', run: () => privacy.lockNow() },
    { id: 'cmd:settings', kind: 'command', label: 'Open settings', icon: 'i-carbon-settings', keywords: 'preferences options config', run: () => (ui.settingsOpen = true) },
    // Settings, a section at a time.
    ...SETTINGS_SECTIONS.map<Item>(sec => ({ id: `cmd:settings:${sec.id}`, kind: 'command', label: `Settings: ${sec.label}`, icon: sec.icon, keywords: `preferences options config ${SECTION_WORDS[sec.id] ?? ''}`, run: () => {
      ui.settingsSection = sec.id
      ui.settingsOpen = true
    } })),
    ...MOTION_LEVELS.map<Item>(m => ({ id: `cmd:motion:${m.value}`, kind: 'command', label: `Animation: ${m.label}`, hint: m.hint, icon: 'i-carbon-movement', keywords: 'animation motion reduce reduced transitions effects move appearance', on: appearance.state.motion === m.value, run: () => appearance.set({ motion: m.value }) })),
    !isAndroidApp && { id: 'cmd:glass', kind: 'command', label: appearance.state.glass ? 'Turn frosted glass off' : 'Turn frosted glass on', hint: 'The blur behind dialogs and floating windows', icon: 'i-carbon-opacity', keywords: 'blur glass frosted backdrop transparency performance gpu appearance', on: appearance.state.glass, run: () => appearance.set({ glass: !appearance.state.glass }) },
    { id: 'cmd:shortcuts', kind: 'command', label: 'Keyboard shortcuts', icon: 'i-carbon-keyboard', keywords: 'hotkeys keys help cheat sheet shortcuts', kbd: hotkeys.capsOf('help'), run: () => (ui.shortcutsOpen = true) },
    { id: 'cmd:change-keys', kind: 'command', label: 'Change keyboard shortcuts', hint: 'Settings → Keyboard', icon: 'i-carbon-keyboard', keywords: 'hotkeys keys rebind remap bindings shortcuts', run: () => {
      ui.settingsSection = 'keyboard'
      ui.settingsOpen = true
    } },
    { id: 'cmd:sidebar', kind: 'command', label: ui.navExpanded ? 'Collapse sidebar' : 'Expand sidebar', icon: 'i-carbon-side-panel-open', keywords: 'nav labels navigation', run: () => (ui.navExpanded = !ui.navExpanded) },
    ...THEMES.map<Item>(t => ({
      id: `cmd:theme-${t.id}`,
      kind: 'command',
      label: `Theme: ${t.label}`,
      icon: t.id === 'light' ? 'i-carbon-sun' : 'i-carbon-moon',
      keywords: 'theme appearance colour color switch',
      on: theme.current === t.id,
      meta: theme.current === t.id ? 'Current' : undefined,
      run: () => theme.apply(t.id),
    })),
  ]
  return list.filter((c): c is Item => !!c)
})

const pluginStore = usePluginStore()
/** Plugins' stage pages, after playhound's own views. */
const pluginPages = computed<Item[]>(() => pluginStore.pages.map((p) => {
  const open = ui.view === 'plugin' && ui.pluginView === p.manifest.id
  return {
    id: `view:plugin:${p.manifest.id}`,
    kind: 'view',
    label: p.page?.title || p.manifest.name,
    hint: p.manifest.description || 'A plugin\'s page',
    icon: 'i-carbon-application',
    on: open,
    meta: open ? 'Showing' : 'Plugin',
    run: () => ui.openPluginView(p.manifest.id),
  }
}))

/** Plugins' floating windows, with the emulator and Kerfus among the panels. */
const pluginWindows = computed<Item[]>(() => pluginStore.floatings.map((p) => {
  const fid = pluginFloatingId(p.manifest.id)
  const open = ui.isFloatingOpen(fid)
  return {
    id: `window:${fid}`,
    kind: 'panel',
    label: p.manifest.name,
    hint: p.floating?.title && p.floating.title !== p.manifest.name ? p.floating.title : 'A plugin\'s window',
    icon: 'i-carbon-application',
    svg: p.floating?.icon,
    keywords: 'window floating plugin',
    on: open,
    meta: open ? 'Open' : 'Window',
    run: () => ui.toggleFloating(fid),
  }
}))

/** Plugins' commands, one group per plugin, titled with its name. */
const pluginCommands = computed<{ id: string, title: string, items: Item[] }[]>(() => pluginStore.commandGroups.map(p => ({
  id: `plugin:${p.manifest.id}`,
  title: p.manifest.name,
  items: p.commands.map<Item>(c => ({
    id: `plugin:${p.manifest.id}:${c.id}`,
    kind: 'command',
    label: c.title,
    hint: c.hint,
    icon: 'i-carbon-application',
    svg: c.icon,
    keywords: p.manifest.name,
    kbd: c.kbd ? hotkeys.caps(c.kbd) : undefined,
    run: () => pluginStore.runCommand(p, c),
  })),
})))

const views = computed<Item[]>(() => ALL_VIEWS.filter(v => offeredHere(v.id)).map((v) => {
  const open = v.kind === 'view'
    ? ui.view === v.id
    : v.kind === 'inspector'
      ? ui.inspector === v.id || ui.pinned === v.id
      : ui.isFloatingOpen(v.id as FloatingId)
  return {
    id: `view:${v.id}`,
    kind: v.kind === 'view' ? 'view' : 'panel',
    label: v.label,
    hint: v.hint,
    icon: v.icon,
    kbd: v.hotkey && hotkeys.capsOf(v.hotkey),
    on: open,
    meta: v.kind === 'view' ? (open ? 'Showing' : undefined) : open ? 'Open' : v.kind === 'floating' ? 'Window' : 'Panel',
    run: () => {
      // Activating an open panel would close it; from the palette you want it shown.
      if (v.kind === 'inspector' && open)
        return
      ui.activate(v.id as AnyViewId)
    },
  }
}))

function videoItem(entry: VideoEntry): Item {
  const bits = [
    entry.kind === 'audio' ? 'Audio' : '',
    entry.hasScript ? (entry.scriptCount > 1 ? `${entry.scriptCount} axes` : 'Scripted') : 'No script',
    entry.duration ? formatTime(entry.duration) : '',
  ].filter(Boolean)
  return {
    id: `video:${entry.name}`,
    kind: 'video',
    label: entry.basename,
    hint: bits.join(' · '),
    icon: entry.kind === 'audio' ? 'i-carbon-music' : 'i-carbon-video',
    on: playback.currentEntry?.name === entry.name,
    meta: playback.currentEntry?.name === entry.name ? 'Playing' : undefined,
    entry,
    run: ({ shift }) => {
      if (shift) {
        playback.playNextInQueue(entry)
        return
      }
      ui.openView('player')
      void playback.play(entry)
    },
  }
}

// ─── Tags ────────────────────────────────────────────────────────────────────
// A tag search lands in the Library view with just that tag picked, which is
// what someone typing a tag name into the palette is usually after.
const tagView = useLibraryTags()
const TAG_LABEL = 'Filter library by tag '

function tagItem(t: TagCount): Item {
  return {
    id: `tag:${t.tag}`,
    kind: 'command',
    label: `${TAG_LABEL}“${t.tag}”`,
    hint: plural(t.count, 'video'),
    icon: 'i-carbon-tag',
    meta: t.auto ? 'Automatic' : undefined,
    run: () => filterLibraryByTag(t.tag),
  }
}

// ─── Matching ────────────────────────────────────────────────────────────────
interface Hit { item: Item, score: number, hits: number[] }

const BOUNDARY = /[\s\-_.()[\]/:]/

/**
 * Substring first (scored by position and word start), then an in-order
 * subsequence with bonuses for runs and word starts — close enough to the
 * fuzzy finders people are used to, and cheap enough for a few thousand
 * file names per keystroke.
 */
function fuzzy(q: string, text: string, loose = true): { score: number, hits: number[] } | null {
  const t = text.toLowerCase()
  const at = t.indexOf(q)
  if (at >= 0) {
    const wordStart = at === 0 || BOUNDARY.test(t[at - 1])
    return {
      score: 100 + (wordStart ? 30 : 0) + (at === 0 ? 20 : 0) - at * 0.4 - (t.length - q.length) * 0.05,
      hits: Array.from({ length: q.length }, (_, i) => at + i),
    }
  }
  if (!loose)
    return null
  let from = 0
  let prev = -2
  let score = 0
  const hits: number[] = []
  for (const ch of q) {
    if (ch === ' ')
      continue
    const found = t.indexOf(ch, from)
    if (found < 0)
      return null
    const wordStart = found === 0 || BOUNDARY.test(t[found - 1])
    score += found === prev + 1 ? 6 : wordStart ? 5 : 1
    score -= Math.min(found - from, 12) * 0.25
    hits.push(found)
    prev = found
    from = found + 1
  }
  return { score, hits }
}

function match(q: string, item: Item): Hit | null {
  const onLabel = fuzzy(q, item.label)
  if (onLabel)
    return { item, ...onLabel }
  const extra = [item.keywords, item.kind === 'video' ? '' : item.hint].filter(Boolean).join(' ')
  const onExtra = extra ? fuzzy(q, extra) : null
  return onExtra ? { item, score: onExtra.score * 0.6, hits: [] } : null
}

// ─── Recent ──────────────────────────────────────────────────────────────────
const RECENT_KEY = 'ph:ui.palette.recent'
const RECENT_MAX = 6
const recentIds = ref<string[]>(loadRecent())

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []
  }
  catch { return [] }
}

function remember(id: string) {
  recentIds.value = [id, ...recentIds.value.filter(x => x !== id)].slice(0, RECENT_MAX)
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentIds.value)) }
  catch {}
}

// ─── Results ─────────────────────────────────────────────────────────────────
const query = ref('')
const VIDEO_CAP = 30

const scope = computed<'all' | 'command' | 'view' | 'video'>(() => {
  const c = query.value.trimStart()[0]
  return c === '>' ? 'command' : c === '/' ? 'view' : c === '#' ? 'video' : 'all'
})
const needle = computed(() => {
  const q = query.value.trimStart()
  return (scope.value === 'all' ? q : q.slice(1)).trim().toLowerCase()
})

interface Group { id: string, title: string, rows: Hit[] }

const byName = computed(() => new Map(library.videos.map(v => [v.name, v])))

function recentlyPlayed(n: number): Item[] {
  const out: Item[] = []
  for (const s of stats.allStats()) {
    if (out.length >= n)
      break
    const e = byName.value.get(s.videoName)
    if (e)
      out.push(videoItem(e))
  }
  return out
}

const plain = (items: Item[]): Hit[] => items.map(item => ({ item, score: 0, hits: [] }))

const groups = computed<Group[]>(() => {
  if (!ui.paletteOpen)
    return []
  const q = needle.value
  const s = scope.value
  const cmd = commands.value
  const vw = [...views.value, ...pluginPages.value, ...pluginWindows.value]
  const byPlugin = pluginCommands.value

  if (!q) {
    if (s === 'command')
      return [{ id: 'commands', title: 'Commands', rows: plain(cmd) }, ...byPlugin.map(g => ({ id: g.id, title: g.title, rows: plain(g.items) }))]
    if (s === 'view') {
      return [
        { id: 'views', title: 'Views', rows: plain(vw.filter(v => v.kind === 'view')) },
        { id: 'panels', title: 'Panels', rows: plain(vw.filter(v => v.kind === 'panel')) },
      ]
    }
    if (s === 'video') {
      const recent = recentlyPlayed(8)
      const seen = new Set(recent.map(r => r.id))
      const rest = library.videos.slice(0, VIDEO_CAP).map(videoItem).filter(v => !seen.has(v.id))
      return [
        { id: 'played', title: 'Recently played', rows: plain(recent) },
        { id: 'videos', title: 'Library', rows: plain(rest.slice(0, VIDEO_CAP - recent.length)) },
      ].filter(g => g.rows.length)
    }
    const all = new Map([...cmd, ...vw, ...byPlugin.flatMap(g => g.items)].map(i => [i.id, i]))
    const recent = recentIds.value
      .map(id => all.get(id)
        ?? (id.startsWith('video:') ? (e => e && videoItem(e))(byName.value.get(id.slice(6))) : undefined)
        ?? (id.startsWith('tag:') ? (t => t && tagItem(t))(tagView.all.value.find(x => x.tag === id.slice(4))) : undefined))
      .filter((i): i is Item => !!i)
    return [
      { id: 'recent', title: 'Recent', rows: plain(recent) },
      { id: 'played', title: 'Jump back in', rows: plain(recentlyPlayed(3)) },
      { id: 'views', title: 'Go to', rows: plain(vw.filter(v => v.kind === 'view')) },
      { id: 'commands', title: 'Commands', rows: plain(cmd.filter(c => !c.id.startsWith('cmd:theme-') && !c.id.startsWith('cmd:mood-'))) },
      ...byPlugin.map(g => ({ id: g.id, title: g.title, rows: plain(g.items) })),
      { id: 'panels', title: 'Panels', rows: plain(vw.filter(v => v.kind === 'panel')) },
    ].filter(g => g.rows.length)
  }

  const rank = (items: Item[], cap = Infinity) => items
    .map(i => match(q, i))
    .filter((h): h is Hit => !!h)
    .sort((a, b) => b.score - a.score)
    .slice(0, cap)

  const out: Group[] = []
  if (s === 'all' || s === 'command') {
    out.push({ id: 'commands', title: 'Commands', rows: rank(cmd, 12) })
    for (const g of byPlugin)
      out.push({ id: g.id, title: g.title, rows: rank(g.items, 8) })
  }
  if (s === 'all' || s === 'view') {
    out.push({ id: 'views', title: 'Views', rows: rank(vw.filter(v => v.kind === 'view')) })
    out.push({ id: 'panels', title: 'Panels', rows: rank(vw.filter(v => v.kind === 'panel')) })
  }
  if ((s === 'all' || s === 'video') && library.hasVideos) {
    const found: { entry: VideoEntry, score: number, hits: number[] }[] = []
    for (const entry of library.videos) {
      // One or two letters scattered across a long file name match nearly
      // everything, so short queries only count as a substring.
      const m = fuzzy(q, entry.basename, q.length > 2)
      if (m)
        found.push({ entry, score: m.score + (entry.starred ? 4 : 0), hits: m.hits })
    }
    found.sort((a, b) => b.score - a.score)
    // Only the rows that show pay for building an item.
    const rows: Hit[] = found.slice(0, VIDEO_CAP).map(f => ({ item: videoItem(f.entry), score: f.score, hits: f.hits }))
    out.push({ id: 'videos', title: found.length > VIDEO_CAP ? `Videos · top ${VIDEO_CAP} of ${found.length.toLocaleString()}` : 'Videos', rows })
  }
  if (s === 'all' && library.hasVideos) {
    // "tag:vr" or "tag vr" asks for tags outright; otherwise the tag name alone is matched.
    const asked = /^(?:tag:|tag\s+)/.test(q)
    const tq = q.replace(/^(?:tag:|tag\s+)/, '').trim()
    const prefix = TAG_LABEL.length + 1
    const rows: Hit[] = []
    if (tq) {
      for (const t of tagView.all.value) {
        const m = fuzzy(tq, t.tag, tq.length > 2)
        if (m)
          rows.push({ item: tagItem(t), score: m.score + (asked ? 60 : 0), hits: m.hits.map(h => h + prefix) })
      }
    }
    rows.sort((a, b) => b.score - a.score)
    out.push({ id: 'tags', title: 'Tags', rows: rows.slice(0, 6) })
  }
  // The group with the best match goes first, so Enter does the obvious thing.
  return out
    .filter(g => g.rows.length)
    .sort((a, b) => b.rows[0].score - a.rows[0].score)
})

const flat = computed(() => groups.value.flatMap(g => g.rows))
const active = ref(0)
// Reset on a new search only: the lists also change while playing (play/pause
// label, queue size), and the highlight should not jump when they do.
watch([needle, scope], () => (active.value = 0))
watch(() => flat.value.length, n => (active.value = Math.min(active.value, Math.max(0, n - 1))))

const activeItem = computed(() => flat.value[active.value]?.item)

/** Index of a row in the flat list, for the template. */
const offsets = computed(() => {
  const o: number[] = []
  let n = 0
  for (const g of groups.value) {
    o.push(n)
    n += g.rows.length
  }
  return o
})

function segments(label: string, hits: number[]) {
  if (!hits.length)
    return [{ text: label, hit: false }]
  const set = new Set(hits)
  const out: { text: string, hit: boolean }[] = []
  for (let i = 0; i < label.length; i++) {
    const hit = set.has(i)
    const last = out.at(-1)
    if (last && last.hit === hit)
      last.text += label[i]
    else
      out.push({ text: label[i], hit })
  }
  return out
}

// ─── Open / close / run ──────────────────────────────────────────────────────
const inputEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
let returnFocus: HTMLElement | null = null

watch(() => ui.paletteOpen, (open) => {
  if (open) {
    returnFocus = document.activeElement as HTMLElement | null
    query.value = ''
    active.value = 0
    void nextTick(() => inputEl.value?.focus())
  }
  else if (returnFocus?.isConnected) {
    returnFocus.focus({ preventScroll: true })
    returnFocus = null
  }
})

function close() {
  ui.paletteOpen = false
}

// On a phone there are no keys to show, and the phone's Back closes it.
const compact = useCompactLayout()
useAndroidBack(() => ui.paletteOpen, close)

/** Clicks inside the card must not take focus from the input, or the keys stop working. */
function keepFocus(e: MouseEvent) {
  if (e.target !== inputEl.value)
    e.preventDefault()
}

function run(i = active.value, shift = false) {
  const row = flat.value[i]
  if (!row)
    return
  remember(row.item.id)
  // Close first: what the item opens (settings, a picker) should land on a
  // clear screen, and panic must not see the palette as open.
  close()
  row.item.run({ shift })
}

function move(d: number) {
  const n = flat.value.length
  if (!n)
    return
  active.value = (active.value + d + n) % n
}

function clampMove(d: number) {
  const n = flat.value.length
  if (n)
    active.value = Math.max(0, Math.min(n - 1, active.value + d))
}

watch(active, i => nextTick(() => {
  listEl.value?.querySelector(`[data-idx="${i}"]`)?.scrollIntoView({ block: 'nearest' })
}))

function onKey(e: KeyboardEvent) {
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); move(1); break
    case 'ArrowUp': e.preventDefault(); move(-1); break
    case 'PageDown': e.preventDefault(); clampMove(8); break
    case 'PageUp': e.preventDefault(); clampMove(-8); break
    case 'Tab': e.preventDefault(); move(e.shiftKey ? -1 : 1); break
    case 'Enter':
      e.preventDefault()
      run(active.value, e.shiftKey)
      break
    case 'Escape':
      e.preventDefault()
      e.stopPropagation()
      close()
      break
  }
}

/** Hover follows the pointer only when it actually moves, not when the list scrolls under it. */
function hover(i: number) {
  active.value = i
}

const KIND_LABEL: Record<Kind, string> = { command: 'Command', view: 'View', panel: 'Panel', video: 'Video' }

const SCOPES = [
  { prefix: '>', label: 'Commands' },
  { prefix: '/', label: 'Views & panels' },
  { prefix: '#', label: 'Videos' },
]

function setScope(prefix: string) {
  query.value = `${prefix}${needle.value}`
  inputEl.value?.focus()
}
</script>

<template>
  <Teleport to="body">
    <Transition name="palette">
      <div
        v-if="ui.paletteOpen"
        class="ui-backdrop palette-backdrop px-4 pt-[12vh] flex items-start inset-0 justify-center fixed z-[950]"
        @pointerdown.self="close"
      >
        <div
          class="palette-card rounded-[var(--radius-xl)] bg-surface-850 flex flex-col max-h-[min(68vh,620px)] w-[min(640px,100%)] shadow-[var(--shadow-pop)] overflow-hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          @mousedown="keepFocus"
        >
          <!-- Search -->
          <div class="px-4 border-b border-edge flex shrink-0 gap-3 h-14 items-center">
            <span class="i-carbon-search text-[18px] text-fg-faint shrink-0" />
            <input
              ref="inputEl"
              v-model="query"
              type="text"
              class="text-[15px] text-fg outline-none bg-transparent flex-1 h-full min-w-0 placeholder:text-fg-faint"
              placeholder="Search videos, views and commands…"
              spellcheck="false"
              autocomplete="off"
              role="combobox"
              aria-expanded="true"
              aria-controls="ph-palette-list"
              :aria-activedescendant="flat.length ? `ph-palette-${active}` : undefined"
              @keydown="onKey"
            >
            <span v-if="scope !== 'all'" class="text-[11px] text-accent-300 font-medium px-2 rounded-full bg-accent-soft inline-flex shrink-0 h-5 animate-scale-in items-center">
              {{ SCOPES.find(s => s.prefix === query.trimStart()[0])?.label }}
            </span>
            <UiKbd v-if="!compact" class="shrink-0">
              Esc
            </UiKbd>
          </div>

          <!-- Results -->
          <div id="ph-palette-list" ref="listEl" class="p-2 scroll-y flex-1" role="listbox">
            <template v-for="(g, gi) in groups" :key="g.id">
              <div class="eyebrow px-2.5 pb-1.5 pt-2.5" :class="gi === 0 ? '!pt-1' : ''">
                {{ g.title }}
              </div>
              <div
                v-for="(row, ri) in g.rows"
                :id="`ph-palette-${offsets[gi] + ri}`"
                :key="row.item.id"
                :data-idx="offsets[gi] + ri"
                role="option"
                :aria-selected="active === offsets[gi] + ri"
                class="px-2.5 rounded-[var(--radius-md)] flex gap-3 cursor-pointer transition-colors items-center relative duration-100"
                :class="[
                  row.item.kind === 'video' ? 'h-12' : 'h-10',
                  active === offsets[gi] + ri ? 'bg-fg/7' : '',
                ]"
                @mousemove="hover(offsets[gi] + ri)"
                @click="run(offsets[gi] + ri)"
              >
                <span
                  v-if="active === offsets[gi] + ri"
                  class="rounded-full bg-accent w-[3px] animate-fade-in bottom-2 left-0 top-2 absolute"
                />
                <!-- Icon, or a thumbnail for videos -->
                <span
                  v-if="row.item.kind === 'video' && row.item.entry?.thumbnailUrl"
                  class="rounded-[var(--radius-xs)] bg-surface-800 shrink-0 h-[34px] w-[60px] ring-1 ring-edge overflow-hidden"
                >
                  <img :src="row.item.entry.thumbnailUrl" alt="" class="h-full w-full object-cover" loading="lazy">
                </span>
                <span
                  v-else
                  class="rounded-[var(--radius-sm)] center shrink-0 transition-colors"
                  :class="[
                    row.item.kind === 'video' ? 'h-[34px] w-[60px] bg-surface-800 ring-1 ring-edge' : 'h-7 w-7',
                    active === offsets[gi] + ri && row.item.kind !== 'video' ? 'bg-accent-soft text-accent-300' : row.item.on ? 'text-accent-300 bg-fg/5' : 'text-fg-muted bg-fg/5',
                  ]"
                >
                  <span v-if="row.item.svg" class="plugin-icon text-[15px]" v-html="row.item.svg" />
                  <span v-else :class="row.item.icon" class="text-[15px]" />
                </span>

                <span class="flex flex-1 flex-col min-w-0">
                  <span class="text-[13.5px] text-fg truncate">
                    <template v-for="(seg, si) in segments(row.item.label, row.hits)" :key="si">
                      <mark v-if="seg.hit" class="text-accent-300 font-semibold bg-transparent">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </span>
                  <span v-if="row.item.hint && (row.item.kind === 'video' || active === offsets[gi] + ri)" class="text-[11.5px] text-fg-faint truncate">
                    {{ row.item.hint }}
                  </span>
                </span>

                <span v-if="row.item.entry?.starred" class="i-carbon-star-filled text-[12px] text-warn shrink-0" />
                <span v-if="row.item.meta" class="text-[11px] shrink-0" :class="row.item.on ? 'text-accent-300' : 'text-fg-faint'">
                  {{ row.item.meta }}
                </span>
                <span v-if="row.item.kbd && !compact" class="flex shrink-0 gap-1">
                  <UiKbd v-for="k in row.item.kbd" :key="k">{{ k }}</UiKbd>
                </span>
              </div>
            </template>

            <!-- Nothing found -->
            <div v-if="!flat.length" class="px-6 py-10 text-center flex flex-col gap-2 items-center">
              <span class="i-carbon-search text-[22px] text-fg-faint" />
              <p class="text-[13.5px] text-fg m-0">
                Nothing matches “{{ needle }}”
              </p>
              <p class="hint m-0">
                {{ scope === 'video' && !library.hasVideos ? 'Open a folder to search your videos.' : 'Try fewer letters, or another scope below.' }}
              </p>
            </div>
          </div>

          <!-- Footer -->
          <div class="text-[11.5px] text-fg-faint px-3 border-t border-edge bg-surface-900/50 flex shrink-0 gap-4 h-10 items-center">
            <template v-if="!compact">
              <span class="flex gap-1.5 items-center"><UiKbd>↑</UiKbd><UiKbd>↓</UiKbd> Move</span>
              <span class="flex gap-1.5 items-center"><UiKbd>↵</UiKbd> {{ activeItem ? (activeItem.kind === 'video' ? 'Play' : activeItem.kind === 'command' ? 'Run' : 'Open') : 'Select' }}</span>
              <span v-if="activeItem?.kind === 'video'" class="flex gap-1.5 animate-fade-in items-center"><UiKbd>Shift</UiKbd><UiKbd>↵</UiKbd> Play next</span>
            </template>
            <span class="ml-auto flex gap-1 items-center">
              <button
                v-for="s in SCOPES"
                :key="s.prefix"
                v-tip="`Type ${s.prefix} to search ${s.label.toLowerCase()} only`"
                type="button"
                class="px-1.5 focusable rounded-[var(--radius-xs)] transition-colors hover:text-fg hover:bg-fg/6"
                :class="[compact ? 'h-8' : 'h-6', scope !== 'all' && query.trimStart()[0] === s.prefix ? 'text-accent-300' : '']"
                @click="setScope(s.prefix)"
              >
                <span class="font-mono mr-1">{{ s.prefix }}</span>{{ s.label }}
              </button>
            </span>
            <span class="sr-only">{{ activeItem ? KIND_LABEL[activeItem.kind] : '' }}</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.palette-enter-active {
  transition: opacity var(--dur) var(--ease-out);
}
.palette-leave-active {
  transition: opacity 120ms ease-in;
  pointer-events: none;
}
.palette-enter-active .palette-card {
  transition:
    transform var(--dur-slow) var(--ease-out),
    opacity var(--dur) var(--ease-out);
}
.palette-leave-active .palette-card {
  transition:
    transform 120ms ease-in,
    opacity 120ms ease-in;
}
.palette-enter-from,
.palette-leave-to {
  opacity: 0;
}
.palette-enter-from .palette-card {
  transform: translateY(-10px) scale(0.97);
}
.palette-leave-to .palette-card {
  transform: scale(0.98);
}
</style>
