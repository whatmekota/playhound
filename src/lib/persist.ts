/**
 * Everything the app keeps in localStorage, and how old layouts are upgraded.
 *
 * Keys grew up in four dialects — `mwhoplayer:*` from the player half,
 * `ph-*` from the session half, `bp:`/`es:` from integrations and a few bare
 * names (`theme`, `deviceConfig`, `uiState`) — and each loader carried its own
 * guesses about older shapes. Now:
 *
 * - every key is `ph:<area>.<name>` and is listed in KEYS below, so backup,
 *   reset and the settings screen can enumerate them, and a test fails if code
 *   uses a key that is not listed
 * - `ph:schema` records the layout version, and `runMigrations()` walks it
 *   forward one step at a time before any store reads anything
 *
 * IndexedDB (thumbnails, metadata, folder handles…) is not covered here; its
 * stores are versioned by the database itself, see ./idb.ts.
 */

export type KeyKind
  /** Things you made: playlists, bookmarks, stars, stats. Precious. */
  = | 'data'
  /** How the app behaves: audio, device, safety, appearance. */
    | 'setting'
  /** Where things were left: open panels, collapsed sections, sort order. */
    | 'ui'

export interface KeyDef {
  key: string
  kind: KeyKind
  label: string
}

function def(key: string, kind: KeyKind, label: string): KeyDef {
  return { key, kind, label }
}

/** Every persisted key. Code should take names from here rather than retyping them. */
export const KEYS = {
  schema: def('ph:schema', 'setting', 'Storage layout version'),

  // ── Your data ──────────────────────────────────────────────────────────
  playlists: def('ph:playlists', 'data', 'Playlists'),
  smartPlaylists: def('ph:playlists.smart', 'data', 'Smart playlists'),
  bookmarks: def('ph:bookmarks', 'data', 'Bookmarks'),
  hiddenMarks: def('ph:bookmarks.hiddenMarks', 'data', 'Finishes and edges taken off the Bookmarks panel\'s lists'),
  clips: def('ph:clips', 'data', 'Clips (saved A–B loops) and clip lists'),
  esSaved: def('ph:eroscripts.saved', 'data', 'Saved EroScripts posts'),
  esWishlist: def('ph:eroscripts.wishlist', 'data', 'Wishlist changes waiting for the forum'),
  esHideRules: def('ph:eroscripts.hideRules', 'data', 'EroScripts "always hide" rules'),
  esFilters: def('ph:eroscripts.filters', 'ui', 'EroScripts filter panel selection'),
  esOpenedLeave: def('ph:eroscripts.openedLeave', 'setting', 'EroScripts: opened topics leave New, Unseen and Updated'),
  esFavoriteTags: def('ph:eroscripts.favorite-tags', 'data', 'Favorite EroScripts tags'),
  esCategories: def('ph:eroscripts.categories', 'setting', 'EroScripts categories listed (free, paid)'),
  esViews: def('ph:eroscripts.views', 'data', 'EroScripts saved views (filters and list mode)'),
  esDownloaded: def('ph:eroscripts.downloaded', 'data', 'EroScripts posts you have downloaded'),
  esPerRow: def('ph:eroscripts.perRow', 'ui', 'EroScripts: posts per row in the grid (0: as many as fit)'),
  esCrawl: def('ph:eroscripts.indexPage', 'ui', 'EroScripts: the list page "Load older topics" continues from'),
  esReadGate: def('ph:eroscripts.readGate', 'ui', 'EroScripts: rate-limit pause'),
  esAvatars: def('ph:eroscripts.avatars', 'ui', 'EroScripts author profile pictures, as the forum lists gave them'),
  thanksNudges: def('ph:thanks.nudges', 'ui', 'Say thanks suggestions put away, and when the last ones showed'),
  playLinkRecent: def('ph:streams.recentLinks', 'data', 'Play a link: the last links you played'),
  starred: def('ph:library.starred', 'data', 'Starred videos'),
  stats: def('ph:stats', 'data', 'Watch stats'),
  statsDaily: def('ph:stats.daily', 'data', 'Watch time per day'),
  statsSessions: def('ph:stats.sessions', 'data', 'Sessions: when each ran, its edges and finishes'),
  statsTracePending: def('ph:stats.trace-pending', 'data', 'The running session\'s graph, kept here while the app closes'),
  achievements: def('ph:achievements', 'data', 'Achievements earned, by playhound and by plugins'),
  achievementCounts: def('ph:achievements.counts', 'data', 'What achievements count: edits saved, devices connected…'),
  rules: def('ph:rules', 'data', 'Rules'),
  wallItems: def('ph:wall.items', 'data', 'Media wall tiles from YouTube and the library'),
  wallSetups: def('ph:wall.setups', 'data', 'Saved media walls'),
  slideshowItems: def('ph:slideshow.items', 'data', 'Slideshow slides from YouTube and the library'),
  slideshowSetups: def('ph:slideshow.setups', 'data', 'Saved slideshows'),
  programmes: def('ph:programmes', 'data', 'Session programmes'),
  programmeBans: def('ph:programmes.banned', 'data', 'Videos and parts of videos a programme never uses'),
  scriptPatterns: def('ph:editor.patterns', 'data', 'Script editor patterns'),
  motionMoods: def('ph:motion.moods', 'data', 'Moods you made for "Let playhound move it"'),

  // ── Settings ───────────────────────────────────────────────────────────
  theme: def('ph:theme', 'setting', 'Theme'),
  appearance: def('ph:ui.appearance', 'setting', 'Accent colour, corners, animation and frosted glass'),
  playerBehaviour: def('ph:ui.player.behaviour', 'setting', 'Player: when the controls hide, seek steps and the clock'),
  libraryAllAudio: def('ph:library.allAudio', 'setting', 'List audio files without a script'),
  deleteForGood: def('ph:library.deleteForGood', 'setting', 'Delete files for good, without the Recycle Bin'),
  libraryMetadataFolder: def('ph:library.metadataFolder', 'setting', 'Keep previews and video info in a _metadata folder in the library'),
  librarySnapshot: def('ph:library.snapshot', 'setting', 'Android: open with the last library listing'),
  logo: def('ph:ui.logo', 'setting', 'Logo'),
  logoTongue: def('ph:ui.logoTongue', 'setting', 'Logo with the tongue out'),
  playerPrefs: def('ph:player.prefs', 'setting', 'Volume, mute, speed and the VR view'),
  vrByVideo: def('ph:player.vrByVideo', 'setting', 'The VR view, eye and format you set for each video'),
  boostByVideo: def('ph:player.boostByVideo', 'setting', 'The volume boost (over 100%) you set for each video'),
  soundNormalise: def('ph:player.normalise', 'setting', 'Even out loudness: loud videos down, quiet ones up'),
  queuePrefs: def('ph:queue.prefs', 'setting', 'Shuffle and repeat'),
  deviceConfig: def('ph:device.config', 'setting', 'Device axes and presets'),
  deviceTransport: def('ph:device.transport', 'setting', 'Device connection type'),
  deviceLatency: def('ph:device.latency', 'setting', 'Device latency compensation'),
  headphoneDelay: def('ph:device.headphoneDelay', 'setting', 'Headphone delay: how long the devices wait for sound that reaches wireless headphones late'),
  tcodeNet: def('ph:device.tcodeNet', 'setting', 'TCode over USB or the network, and the network address'),
  deviceMemory: def('ph:device.memory', 'setting', 'The device links used last, to reconnect at startup'),
  deviceAutoConnect: def('ph:device.autoConnect', 'setting', 'Reconnect the devices used last when playhound starts'),
  ofsServer: def('ph:device.ofsServer', 'setting', 'OFS WebSocket server for device players: on or off, extended or plain'),
  estim: def('ph:estim.settings', 'setting', 'E-stim audio output, volume, limit, carrier and left/right swap (never whether it is on)'),
  estimTracks: def('ph:estim.tracks', 'setting', 'E-stim: which audio file next to each video plays as its stim track'),
  coyote: def('ph:coyote.settings', 'setting', 'DG-LAB Coyote: max strength per channel, what the stroke does and A/B swap (never whether it is on)'),
  autoblow: def('ph:autoblow.settings', 'setting', 'Autoblow VacuGlide and VacuPump: max speed and max vacuum (never whether it is on)'),
  autoblowToken: def('ph:autoblow.token', 'setting', 'Autoblow device token'),
  ossm: def('ph:ossm.settings', 'setting', 'OSSM: max speed, depth, stroke length and its knob as a limit (never whether it is on)'),
  edgeSettings: def('ph:session.edge', 'setting', 'Edges: on or off, how fast, far and long they go, and what vibration does meanwhile'),
  intensityScale: def('ph:session.intensity', 'setting', 'Intensity knob'),
  finishBack: def('ph:session.finishBack', 'setting', 'Finishes: how many seconds earlier than the key or button a finish is marked'),
  discord: def('ph:discord', 'setting', 'Discord Rich Presence'),
  upNextDelay: def('ph:player.upNextDelay', 'setting', 'Countdown before the next video'),
  libraryPlay: def('ph:library.play', 'setting', 'Whether a video played from the library lines up the rest'),
  audioVisual: def('ph:player.audioVisual', 'setting', 'What the stage shows with an audio file'),
  pictureByVideo: def('ph:player.pictureByVideo', 'setting', 'What shows for each video: the video itself, or a slideshow, the media wall, hypno or its cover'),
  subtitles: def('ph:player.subtitles', 'setting', 'Subtitles on/off, language and style'),
  motionConfig: def('ph:motion.config', 'setting', 'Motion source and limits'),
  motionMood: def('ph:motion.mood', 'setting', 'The mood playhound moves the device in, with no script'),
  buttplugUrl: def('ph:buttplug.url', 'setting', 'Intiface address'),
  buttplugEnabled: def('ph:buttplug.enabled', 'setting', 'Intiface on/off'),
  buttplugVibe: def('ph:buttplug.vibe', 'setting', 'Vibration source per toy'),
  buttplugEngine: def('ph:buttplug.engine', 'setting', 'Intiface: playhound\'s own engine or Intiface Central, and what the engine looks for'),
  handyKey: def('ph:handy.key', 'setting', 'Handy connection key'),
  handyAppId: def('ph:handy.appId', 'setting', 'Handy application ID'),
  handyEnabled: def('ph:handy.enabled', 'setting', 'Handy on/off'),
  handyOffset: def('ph:handy.offset', 'setting', 'Handy sync offset'),
  handyProtocol: def('ph:handy.protocol', 'setting', 'Handy streaming or whole-script mode'),
  handyLink: def('ph:handy.link', 'setting', 'Handy over WiFi, Bluetooth or the local network'),
  handyLan: def('ph:handy.lan', 'setting', 'Handy paired with this computer on the local network'),
  heartDevice: def('ph:heart.device', 'setting', 'Heart-rate monitor'),
  heartAutoReconnect: def('ph:heart.autoReconnect', 'setting', 'Heart-rate monitor: reconnect on its own, at startup and after it drops out'),
  heartGuard: def('ph:heart.guard', 'setting', 'Heart-rate guard'),
  heartRest: def('ph:heart.rest', 'setting', 'Resting heart rate: measured, or set by hand'),
  heartSteer: def('ph:heart.steer', 'setting', 'Heart rate steers intensity: the mode and its ranges'),
  eroscriptsCookie: def('ph:eroscripts.cookie', 'setting', 'EroScripts session'),
  thanksNudgesOn: def('ph:thanks.nudgesOn', 'setting', 'Say thanks suggestions on Stats and after a video'),
  remoteRoom: def('ph:remote.room', 'setting', 'Phone remote pairing'),
  remoteEnabled: def('ph:remote.enabled', 'setting', 'Phone remote on/off'),
  remotePad: def('ph:remote.pad', 'setting', 'The phone may drive the stroke with its stroke pad'),
  faceLink: def('ph:face.link', 'setting', 'CYD face link'),
  faceScreen: def('ph:face.screen', 'setting', 'Screen face'),
  popoutOpacity: def('ph:popout.opacity', 'setting', 'Pop-out player opacity'),
  netProxy: def('ph:net.proxy', 'setting', 'Network proxy'),
  netRoutes: def('ph:net.routes', 'setting', 'Network routes: Direct, proxy profiles and DNS'),
  downloadPrefs: def('ph:downloads.prefs', 'setting', 'Downloads: connections per download, how many at once, the speed limit and the route'),
  downloadsSettings: def('ph:downloads.settings', 'ui', 'Downloads: the settings sidebar shown or hidden'),
  downloadsFolded: def('ph:downloads.folded', 'ui', 'Downloads: which lists are folded'),
  downloadJobs: def('ph:downloads.jobs', 'data', 'Downloads the app saves itself (Android, a folder outside the library): kept across restarts to resume them'),
  directorEnabled: def('ph:director.enabled', 'setting', 'Director on/off'),
  directorPrefer: def('ph:director.prefer', 'setting', 'Director leans towards videos you finish to'),
  directorUnscripted: def('ph:director.unscripted', 'setting', 'Director picks videos without a script too'),
  panicOnBlur: def('ph:safety.panicOnBlur', 'setting', 'Panic when the window loses focus'),
  idleStopMinutes: def('ph:safety.idleStopMinutes', 'setting', 'Idle device stop'),
  privacyPin: def('ph:privacy.pin', 'setting', 'The app lock\'s PIN, as a salted hash (never in a backup)'),
  privacyAttempts: def('ph:privacy.attempts', 'setting', 'Wrong PINs in a row, and how long the lock screen waits (never in a backup)'),
  privacyRelock: def('ph:privacy.relockAfter', 'setting', 'How long away before the app locks again'),
  privacyBiometric: def('ph:privacy.biometric', 'setting', 'Android app: unlock with a fingerprint or face'),
  privacyBlankRecents: def('ph:privacy.blankRecents', 'setting', 'Android app: blank in recent apps (no screenshots either)'),
  splash: def('ph:ui.splash', 'setting', 'Splash screen'),
  resumeOnStart: def('ph:ui.resumeOnStart', 'setting', 'Resume the last video at startup'),
  uiScale: def('ph:ui.scale', 'setting', 'Interface size'),
  uiScaleAuto: def('ph:ui.scaleAuto', 'ui', 'Interface size: the old default of 100% was taken as Auto'),
  hotkeys: def('ph:keyboard.shortcuts', 'setting', 'Keyboard shortcuts you changed, for playhound and for plugins\' commands'),
  hideSystemBars: def('ph:ui.hideSystemBars', 'setting', 'Android app: hide the status and navigation bars'),
  autoTags: def('ph:library.autoTags', 'setting', 'Show automatic tags'),
  libraryWatch: def('ph:library.watch', 'setting', 'Watch the library folders for new videos'),
  thumbsHot: def('ph:library.thumbsHot', 'setting', 'Thumbnails from the hottest part of the script'),
  pluginsEnabled: def('ph:plugins.enabled', 'setting', 'Switched-on plugins'),
  pluginSources: def('ph:plugins.sources', 'setting', 'Plugin sources (GitHub repositories)'),
  pluginsChecked: def('ph:plugins.checked', 'ui', 'When plugin sources were last checked for updates'),
  pluginDefaultsSeen: def('ph:plugins.defaultsSeen', 'setting', 'Official and community plugin sources already offered'),
  pluginCommunity: def('ph:plugins.community', 'ui', 'The community plugin list as last read'),
  pluginOfficialListed: def('ph:plugins.officialListed', 'ui', 'Official plugins the store list names, as last read'),
  pluginTrusted: def('ph:plugins.trusted', 'ui', 'Trusted plugin authors, as last read'),
  pluginIntensityMax: def('ph:plugins.intensityMax', 'setting', 'Highest intensity a plugin may set'),
  slideshow: def('ph:slideshow.settings', 'setting', 'Slideshow'),
  wallSnap: def('ph:wall.snap', 'setting', 'Media wall snapping'),
  wallGrid: def('ph:wall.grid', 'setting', 'Media wall grid'),
  wallGap: def('ph:wall.gap', 'setting', 'Media wall: space between tiles when arranged'),
  emulator: def('ph:emulator', 'setting', 'Emulator window'),

  audioBaseFreq: def('ph:audio.baseFreq', 'setting', 'Carrier frequency'),
  audioBeatDelta: def('ph:audio.beatDelta', 'setting', 'Beat frequency'),
  audioBeatMode: def('ph:audio.beatMode', 'setting', 'Beat mode'),
  audioVolume: def('ph:audio.volume', 'setting', 'Tone volume'),
  audioWaveType: def('ph:audio.waveType', 'setting', 'Wave shape'),
  audioPulseEnabled: def('ph:audio.pulseEnabled', 'setting', 'Pulse on/off'),
  audioPulseCpm: def('ph:audio.pulseCpm', 'setting', 'Pulse rate'),
  audioPulseDepth: def('ph:audio.pulseDepth', 'setting', 'Pulse depth'),
  audioPulseFollow: def('ph:audio.pulseFollow', 'setting', 'Pulse follows session'),
  audioBreathEnabled: def('ph:audio.breathEnabled', 'setting', 'Breath pacing on/off'),
  audioBreathPeriod: def('ph:audio.breathPeriod', 'setting', 'Breath period'),
  audioBreathInhale: def('ph:audio.breathInhale', 'setting', 'Breath inhale ratio'),
  audioSessionArc: def('ph:audio.sessionArc', 'setting', 'Session shape'),
  audioEdgeCycles: def('ph:audio.edgeCycles', 'setting', 'Edge cycles'),
  audioScriptDrive: def('ph:audio.scriptDrive', 'setting', 'Audio follows script'),
  audioScriptDriveIntensity: def('ph:audio.scriptDriveIntensity', 'setting', 'Script drive amount'),
  audioMusicDrive: def('ph:audio.musicDrive', 'setting', 'Audio follows music'),

  hypnoEnabled: def('ph:hypno.enabled', 'setting', 'Hypno overlay on/off'),
  hypnoSpiral: def('ph:hypno.spiral', 'setting', 'Spiral on/off'),
  hypnoSpiralArms: def('ph:hypno.spiralArms', 'setting', 'Spiral arms'),
  hypnoSpiralColor: def('ph:hypno.spiralColor', 'setting', 'Spiral colour'),
  hypnoSpiralColor2: def('ph:hypno.spiralColor2', 'setting', 'Spiral second colour'),
  hypnoSpiralOpacity: def('ph:hypno.spiralOpacity', 'setting', 'Spiral opacity'),
  hypnoSpiralRate: def('ph:hypno.spiralRate', 'setting', 'Spiral speed'),
  hypnoSpiralReverse: def('ph:hypno.spiralReverse', 'setting', 'Spiral direction'),
  hypnoSpiralTwoTone: def('ph:hypno.spiralTwoTone', 'setting', 'Two-tone spiral'),
  hypnoText: def('ph:hypno.text', 'setting', 'Words on/off'),
  hypnoTextColor: def('ph:hypno.textColor', 'setting', 'Word colour'),
  hypnoTextOpacity: def('ph:hypno.textOpacity', 'setting', 'Word opacity'),
  hypnoTextSize: def('ph:hypno.textSize', 'setting', 'Word size'),
  hypnoWords: def('ph:hypno.words', 'setting', 'Word list'),
  hypnoWordEvery: def('ph:hypno.wordEvery', 'setting', 'Word interval'),
  hypnoRing: def('ph:hypno.ring', 'setting', 'Breathing ring on/off'),
  hypnoRingColor: def('ph:hypno.ringColor', 'setting', 'Ring colour'),
  hypnoRingOpacity: def('ph:hypno.ringOpacity', 'setting', 'Ring opacity'),
  hypnoVignette: def('ph:hypno.vignette', 'setting', 'Vignette'),
  hypnoFlash: def('ph:hypno.flash', 'setting', 'Flashes on/off'),
  hypnoFlashWhat: def('ph:hypno.flashWhat', 'setting', 'Flash words, pictures or both'),
  hypnoFlashWords: def('ph:hypno.flashWords', 'setting', 'Flash word list'),
  hypnoFlashEvery: def('ph:hypno.flashEvery', 'setting', 'Strokes between flashes'),
  hypnoFlashMs: def('ph:hypno.flashMs', 'setting', 'Flash length'),
  hypnoFlashOpacity: def('ph:hypno.flashOpacity', 'setting', 'Flash strength'),

  // ── Layout and leftovers ───────────────────────────────────────────────
  setup: def('ph:setup', 'ui', 'First-run setup: still to come, or done'),
  shell: def('ph:ui.shell', 'ui', 'Open views and panels'),
  queueSession: def('ph:queue.session', 'ui', 'Queue to resume'),
  unreadableScripts: def('ph:library.unreadableScripts', 'ui', 'Scripts that could not be analysed, so they are not offered again'),
  librarySort: def('ph:library.sort', 'ui', 'Library sort'),
  libraryView: def('ph:library.view', 'ui', 'Library grid or list'),
  libraryCard: def('ph:library.cardSize', 'ui', 'Library card size'),
  libraryCardShow: def('ph:library.cardShow', 'ui', 'What a library card shows'),
  sectionsOpen: def('ph:ui.sections', 'ui', 'Which panel sections are folded'),
  playlistsSelected: def('ph:ui.playlists.selected', 'ui', 'Selected playlist'),
  clipsView: def('ph:ui.clips', 'ui', 'Clips: the list picked, and shuffle and repeat for playing them'),
  bookmarksPanel: def('ph:ui.bookmarks', 'ui', 'Bookmarks panel: the list shown, and how far before a finish or edge playing starts'),
  paletteRecent: def('ph:ui.palette.recent', 'ui', 'Recent commands'),
  timelineHeatmap: def('ph:ui.timeline.heatmap', 'ui', 'Timeline heatmap'),
  playerControls: def('ph:ui.player.controls', 'setting', 'Player controls: the dock\'s, and the phone\'s bar and strip'),
  fsUpNext: def('ph:ui.player.fsUpNext', 'ui', 'Fullscreen up-next sheet'),
  scriptEditor: def('ph:ui.scriptEditor', 'ui', 'Script editor snapping, speed warning and height'),
  shareCard: def('ph:ui.shareCard', 'ui', 'Share card look, size, colours, rows, numbers, logo, frame and pictures'),
  eroscriptsView: def('ph:ui.eroscripts.view', 'ui', 'EroScripts grid or list'),
  eroscriptsLastVisit: def('ph:ui.eroscripts.lastVisit', 'ui', 'When EroScripts was last opened, for its New badges'),
  organizerPairName: def('ph:ui.organizer.pairName', 'ui', 'Organizer: whose name a paired video and script take'),
  organizerSort: def('ph:ui.organizer.sort', 'ui', 'Organizer sort'),
  queueHistoryOpen: def('ph:ui.queue.historyOpen', 'ui', 'Queue history section'),
  binOpenTone: def('ph:ui.binaural.toneOpen', 'ui', 'Binaural sections'),
  binOpenScript: def('ph:ui.binaural.scriptOpen', 'ui', 'Binaural sections'),
  binOpenLayers: def('ph:ui.binaural.layersOpen', 'ui', 'Binaural sections'),
  binOpenPulse: def('ph:ui.binaural.pulseOpen', 'ui', 'Binaural sections'),
  binOpenSession: def('ph:ui.binaural.sessionOpen', 'ui', 'Binaural sections'),
  binOpenBreath: def('ph:ui.binaural.breathOpen', 'ui', 'Binaural sections'),
  hypnoOpenSpiral: def('ph:ui.hypno.spiralOpen', 'ui', 'Hypno sections'),
  hypnoOpenWords: def('ph:ui.hypno.wordsOpen', 'ui', 'Hypno sections'),
  hypnoOpenRing: def('ph:ui.hypno.ringOpen', 'ui', 'Hypno sections'),
  hypnoOpenFrame: def('ph:ui.hypno.frameOpen', 'ui', 'Hypno sections'),
  hypnoOpenFlash: def('ph:ui.hypno.flashOpen', 'ui', 'Hypno sections'),
  directorOpenHow: def('ph:ui.director.howOpen', 'ui', 'Director sections'),
  directorOpenCoverage: def('ph:ui.director.coverageOpen', 'ui', 'Director sections'),
  programmeOpenReel: def('ph:ui.programme.reelOpen', 'ui', 'Programme sections'),
  programmeOpenPlan: def('ph:ui.programme.planOpen', 'ui', 'Programme sections'),
  androidErrors: def('ph:android.errors', 'ui', 'Android app: recent errors in the page, for a crash report'),
  androidBleDevices: def('ph:android.bleDevices', 'setting', 'Android app: Bluetooth devices picked before, to reconnect without asking'),
  androidNotifyAsked: def('ph:android.notifyAsked', 'ui', 'Android app: notification permission asked once'),
  androidUpdates: def('ph:android.updates', 'setting', 'Android app: check for updates on its own, and when it last did'),
  emulatorPhone: def('ph:ui.emulator.phone', 'ui', 'Emulator on a phone: docked or floating, and where'),
  floatingWindows: def('ph:ui.floating', 'ui', 'Floating windows (Kerfus, plugins\' own): where each was left, its size and look'),
} as const satisfies Record<string, KeyDef>

export const ALL_KEYS: KeyDef[] = Object.values(KEYS)

/**
 * Left out of backups and never written back from one. A backup is how you
 * get going again after erasing playhound for a forgotten PIN, so it must not
 * bring that PIN back with it; nor should importing one lock you out of the
 * copy it goes into. The forum's rate-limit pause belongs to this machine
 * too: a restore must not lift or replace it.
 */
export const NOT_BACKED_UP: ReadonlySet<string> = new Set([KEYS.privacyPin.key, KEYS.privacyAttempts.key, KEYS.esReadGate.key])

const KNOWN = new Set(ALL_KEYS.map(k => k.key))

/** True for keys this app owns, including the legacy names old backups carry. */
export function isOwnKey(key: string): boolean {
  return KNOWN.has(key) || key.startsWith('ph:') || isLegacyKey(key)
}

// ─── Migrations ───────────────────────────────────────────────────────────────

export const SCHEMA_VERSION = 5

/** Old name → new name, for the move to the `ph:` namespace (schema 1 → 2). */
export const LEGACY_RENAMES: Record<string, string> = {
  'theme': KEYS.theme.key,
  'deviceConfig': KEYS.deviceConfig.key,
  'motion': KEYS.motionConfig.key,
  'bp:url': KEYS.buttplugUrl.key,
  'bp:enabled': KEYS.buttplugEnabled.key,
  'es:cookie': KEYS.eroscriptsCookie.key,
  'es:view': KEYS.eroscriptsView.key,
  'mwhoplayer:playlists': KEYS.playlists.key,
  'mwhoplayer:smartplaylists': KEYS.smartPlaylists.key,
  'mwhoplayer:bookmarks': KEYS.bookmarks.key,
  'mwhoplayer:starred': KEYS.starred.key,
  'mwhoplayer:stats': KEYS.stats.key,
  'mwhoplayer:stats-daily': KEYS.statsDaily.key,
  'mwhoplayer:player': KEYS.playerPrefs.key,
  'mwhoplayer:queue': KEYS.queuePrefs.key,
  'mwhoplayer:librarySort': KEYS.librarySort.key,
  'ph-ui-v2': KEYS.shell.key,
  'ph-queue-session': KEYS.queueSession.key,
  'ph-library-view': KEYS.libraryView.key,
  'ph-library-card': KEYS.libraryCard.key,
  'ph-playlists-selected': KEYS.playlistsSelected.key,
  'ph-palette-recent': KEYS.paletteRecent.key,
  'ph-timeline-heatmap': KEYS.timelineHeatmap.key,
  'ph-fs-upnext': KEYS.fsUpNext.key,
  'ph-queue-history-open': KEYS.queueHistoryOpen.key,
  'ph-splash': KEYS.splash.key,
  'ph-device-transport': KEYS.deviceTransport.key,
  'ph-director-enabled': KEYS.directorEnabled.key,
  'ph-remote-room': KEYS.remoteRoom.key,
  'ph-remote-enabled': KEYS.remoteEnabled.key,
  'ph-panic-on-blur': KEYS.panicOnBlur.key,
  'ph-idle-stop-min': KEYS.idleStopMinutes.key,
  'ph-ss-settings': KEYS.slideshow.key,
  'ph-wall-items': KEYS.wallItems.key,
  'ph-wall-snap': KEYS.wallSnap.key,
  'ph-wall-grid': KEYS.wallGrid.key,
  'ph-emulator': KEYS.emulator.key,
  'ph-base-freq': KEYS.audioBaseFreq.key,
  'ph-beat-delta': KEYS.audioBeatDelta.key,
  'ph-beat-mode': KEYS.audioBeatMode.key,
  'ph-volume': KEYS.audioVolume.key,
  'ph-wave-type': KEYS.audioWaveType.key,
  'ph-pulse-enabled': KEYS.audioPulseEnabled.key,
  'ph-pulse-cpm': KEYS.audioPulseCpm.key,
  'ph-pulse-depth': KEYS.audioPulseDepth.key,
  'ph-pulse-follow': KEYS.audioPulseFollow.key,
  'ph-breath-enabled': KEYS.audioBreathEnabled.key,
  'ph-breath-period': KEYS.audioBreathPeriod.key,
  'ph-breath-inhale': KEYS.audioBreathInhale.key,
  'ph-session-arc': KEYS.audioSessionArc.key,
  'ph-edge-cycles': KEYS.audioEdgeCycles.key,
  'ph-script-drive': KEYS.audioScriptDrive.key,
  'ph-script-drive-intensity': KEYS.audioScriptDriveIntensity.key,
  'ph-music-drive': KEYS.audioMusicDrive.key,
  'ph-hypno-enabled': KEYS.hypnoEnabled.key,
  'ph-hypno-spiral': KEYS.hypnoSpiral.key,
  'ph-hypno-spiral-arms': KEYS.hypnoSpiralArms.key,
  'ph-hypno-spiral-color': KEYS.hypnoSpiralColor.key,
  'ph-hypno-spiral-color2': KEYS.hypnoSpiralColor2.key,
  'ph-hypno-spiral-opacity': KEYS.hypnoSpiralOpacity.key,
  'ph-hypno-spiral-rate': KEYS.hypnoSpiralRate.key,
  'ph-hypno-spiral-reverse': KEYS.hypnoSpiralReverse.key,
  'ph-hypno-spiral-twotone': KEYS.hypnoSpiralTwoTone.key,
  'ph-hypno-text': KEYS.hypnoText.key,
  'ph-hypno-text-color': KEYS.hypnoTextColor.key,
  'ph-hypno-text-opacity': KEYS.hypnoTextOpacity.key,
  'ph-hypno-text-size': KEYS.hypnoTextSize.key,
  'ph-hypno-words': KEYS.hypnoWords.key,
  'ph-hypno-word-every': KEYS.hypnoWordEvery.key,
  'ph-hypno-ring': KEYS.hypnoRing.key,
  'ph-hypno-ring-color': KEYS.hypnoRingColor.key,
  'ph-hypno-ring-opacity': KEYS.hypnoRingOpacity.key,
  'ph-hypno-vignette': KEYS.hypnoVignette.key,
  'ph-bin-open-tone': KEYS.binOpenTone.key,
  'ph-bin-open-script': KEYS.binOpenScript.key,
  'ph-bin-open-layers': KEYS.binOpenLayers.key,
  'ph-bin-open-pulse': KEYS.binOpenPulse.key,
  'ph-bin-open-session': KEYS.binOpenSession.key,
  'ph-bin-open-breath': KEYS.binOpenBreath.key,
  'ph-hypno-open-spiral': KEYS.hypnoOpenSpiral.key,
  'ph-hypno-open-words': KEYS.hypnoOpenWords.key,
  'ph-hypno-open-ring': KEYS.hypnoOpenRing.key,
  'ph-hypno-open-frame': KEYS.hypnoOpenFrame.key,
  'ph-director-open-how': KEYS.directorOpenHow.key,
  'ph-director-open-coverage': KEYS.directorOpenCoverage.key,
}

/** Keys that are simply gone: replaced by something else, or never worth keeping. */
const LEGACY_DROPPED = ['uiState', 'ph-favorites-into-stars']

/**
 * Keys from features that no longer exist (an LLM helper and a VRM viewer
 * from before the merge, sections and strips of the old UI). Found in real
 * storage after the 1 → 2 step, which only knew the keys code still used.
 */
const ORPHANED = [
  'mwhoplayer:llm',
  'vrmViewer:poseId',
  'ph-sec-beat',
  'ph-sec-layers',
  'ph-sec-session',
  'ph-upnext-open',
]

function isLegacyKey(key: string): boolean {
  return key in LEGACY_RENAMES || LEGACY_DROPPED.includes(key) || ORPHANED.includes(key)
}

/** Minimal storage surface, so migrations run against a fake in tests. */
export interface KV {
  getItem: (k: string) => string | null
  setItem: (k: string, v: string) => void
  removeItem: (k: string) => void
}

function readJson<T>(kv: KV, key: string): T | null {
  try {
    const raw = kv.getItem(key)
    return raw === null ? null : JSON.parse(raw) as T
  }
  catch {
    return null
  }
}

/**
 * One step per version. `from` is the version the step upgrades *from*.
 * Steps must be safe to run on partially migrated storage: a crash between
 * two writes should not lose anything on the next attempt.
 */
const MIGRATIONS: { from: number, run: (kv: KV) => void }[] = [
  {
    // 1 → 2: one namespace for everything.
    from: 1,
    run(kv) {
      // `theme` is a bare string rather than JSON, so the pre-paint script in
      // index.html can read it without parsing; keep it that way.
      const theme = kv.getItem('theme')
      if (theme !== null && kv.getItem(KEYS.theme.key) === null)
        kv.setItem(KEYS.theme.key, theme.replace(/^"|"$/g, ''))

      // Motion lived inside the old shell's `uiState` blob before it had a key of its own.
      const ui = readJson<{ motion?: unknown }>(kv, 'uiState')
      if (ui?.motion && kv.getItem('motion') === null && kv.getItem(KEYS.motionConfig.key) === null)
        kv.setItem(KEYS.motionConfig.key, JSON.stringify(ui.motion))

      // Stars used to be split between the library's set and the Favorites
      // playlist; the star is the library's set now, so fold Favorites in.
      if (kv.getItem('ph-favorites-into-stars') === null) {
        const lists = readJson<{ id: string, entries?: { videoName: string }[] }[]>(kv, 'mwhoplayer:playlists') ?? []
        const fav = lists.find(l => l.id === 'favorites')?.entries ?? []
        if (fav.length) {
          const stars = new Set(readJson<string[]>(kv, 'mwhoplayer:starred') ?? [])
          for (const e of fav)
            stars.add(e.videoName)
          kv.setItem('mwhoplayer:starred', JSON.stringify([...stars]))
        }
      }

      for (const [from, to] of Object.entries(LEGACY_RENAMES)) {
        if (from === 'theme')
          continue
        const v = kv.getItem(from)
        if (v === null)
          continue
        // Never clobber a value already written under the new name.
        if (kv.getItem(to) === null)
          kv.setItem(to, v)
      }
      for (const from of [...Object.keys(LEGACY_RENAMES), ...LEGACY_DROPPED])
        kv.removeItem(from)
    },
  },
  {
    // 2 → 3: drop what no feature reads any more.
    from: 2,
    run(kv) {
      for (const k of ORPHANED)
        kv.removeItem(k)
    },
  },
  {
    // 3 → 4: a log of sessions (start and end, edges, finishes, heart rate
    // and pace at a finish) starts here. Older stats only have per-video
    // totals, so stamp when logging began: Stats can then say which findings
    // cover everything and which only the sessions since.
    from: 3,
    run(kv) {
      if (kv.getItem(KEYS.statsSessions.key) === null)
        kv.setItem(KEYS.statsSessions.key, JSON.stringify({ since: Date.now(), sessions: [] }))
    },
  },
  {
    // 4 → 5: a saved post can be mirrored as a forum bookmark. Every star so
    // far lives only here, so mark it `local`; nothing else about it changes.
    from: 4,
    run(kv) {
      const saved = readJson<Record<string, unknown>[]>(kv, KEYS.esSaved.key)
      if (!Array.isArray(saved))
        return
      kv.setItem(KEYS.esSaved.key, JSON.stringify(saved.map(p => (p && typeof p === 'object' && !('syncState' in p) ? { ...p, bookmarkId: null, syncState: 'local' } : p))))
    },
  },
]

/** Version of what is in storage now. Fresh storage counts as current. */
export function storedSchema(kv: KV): number {
  const v = Number(kv.getItem(KEYS.schema.key))
  if (Number.isFinite(v) && v > 0)
    return v
  // No version yet: anything of ours lying around means the original layout.
  for (const k of [...Object.keys(LEGACY_RENAMES), ...LEGACY_DROPPED]) {
    if (kv.getItem(k) !== null)
      return 1
  }
  return SCHEMA_VERSION
}

/**
 * Bring storage up to SCHEMA_VERSION. Runs before the app is imported (see
 * main.ts), because several stores read their keys at module load.
 * Returns the steps that ran, for logging.
 */
export function runMigrations(kv: KV = localStorage, from = storedSchema(kv)): number[] {
  const ran: number[] = []
  let v = from
  for (const step of MIGRATIONS) {
    if (step.from < v)
      continue
    if (step.from !== v)
      break
    try {
      step.run(kv)
    }
    catch (err) {
      // Leave the version where it was so the step is retried next start.
      console.error(`[persist] migration from v${v} failed`, err)
      return ran
    }
    ran.push(v)
    v = step.from + 1
    kv.setItem(KEYS.schema.key, String(v))
  }
  if (v === from && kv.getItem(KEYS.schema.key) === null)
    kv.setItem(KEYS.schema.key, String(SCHEMA_VERSION))
  return ran
}

/** Remove keys of one kind (e.g. reset layout without touching playlists). */
export function clearKind(kind: KeyKind, kv: KV = localStorage) {
  for (const k of ALL_KEYS) {
    if (k.kind === kind && k.key !== KEYS.schema.key)
      kv.removeItem(k.key)
  }
}
