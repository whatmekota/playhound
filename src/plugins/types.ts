/**
 * The plugin API, as a plugin sees it.
 *
 * A plugin is a zip with a `manifest.json` and one ES module (`main`, default
 * `index.js`) whose default export is `activate(ctx)`. It may return a
 * function (or `{ deactivate }`) that undoes what it set up; it runs when the
 * plugin is switched off or removed.
 *
 * Plugins run inside playhound with the same access as playhound itself.
 * There is no sandbox: install only plugins you trust. From API 2 a plugin
 * lists the permissions it needs, and ctx refuses the rest (see
 * src/plugins/manifest.ts). API 3 added playback.external, net.socket,
 * http, library.provide / mediaUrl / scriptUrl and session; API 4 added
 * player.video / effects, library.scripts / open, music and files; API 5
 * the song's sections, music.plan and library.strokes.
 * docs/plugins.md has the guide.
 */

/** What a plugin can ask to do; see PERMISSIONS in src/plugins/manifest.ts. */
export type PluginPermission
  = | 'device' | 'scripts' | 'player' | 'playback' | 'library' | 'library-edit' | 'network' | 'stage' | 'web'
  // API 3
    | 'external' | 'session' | 'library-source' | 'socket' | 'serve'
  // API 6
    | 'heart'
  // API 20
    | 'filesystem' | 'process-exec'

export interface PluginManifest {
  /** Lower-case letters, digits and dashes; the plugin's identity. */
  id: string
  name: string
  version: string
  description?: string
  author?: string
  /** The module to load, relative to the zip root. Default `index.js`. */
  main?: string
  /** The plugin API it is written for. 1 when absent; newer than playhound's refuses to install. */
  api?: number
  /**
   * What it needs (API 2). Without this list an API 1 plugin has full access;
   * an API 2 plugin has only what needs no permission.
   */
  permissions?: PluginPermission[]
  // What the plugin store shows; see src/plugins/storeMeta.ts.
  /** Square PNG (256 px) or SVG, in the zip and/or attached to the release. */
  icon?: string
  /** Markdown, for the store's detail view. Without it the repository's README shows. */
  longDescription?: string
  /** Images attached to the release (PNG, JPEG, WebP), up to 6. */
  screenshots?: { file: string, caption?: string }[]
  homepage?: string
  category?: 'partner' | 'sync' | 'library' | 'visuals' | 'devices' | 'tools' | 'fun'
  keywords?: string[]
  /** The oldest playhound it runs on, like "2.2.0". An older one won't install it. */
  minPlayhound?: string
}

export type SettingField
  = | (FieldBase & { type: 'text' | 'password', placeholder?: string, default?: string })
    | (FieldBase & { type: 'textarea', placeholder?: string, rows?: number, default?: string })
    | (FieldBase & { type: 'number', min?: number, max?: number, step?: number, default?: number })
    | (FieldBase & { type: 'slider', min: number, max: number, step?: number, unit?: string, default?: number })
    | (FieldBase & { type: 'switch', default?: boolean })
    /**
     * A colour (API 18): a row of swatches and the system's colour picker. The
     * value is `#rrggbb` in lower case. `swatches` are the colours offered
     * (`#rrggbb`); with `custom: false` only those can be picked. An older
     * playhound draws a text box holding the same hex, so it still works.
     */
    | (FieldBase & { type: 'color', swatches?: string[], custom?: boolean, default?: string })
    | (FieldBase & {
      type: 'select'
      /** A fixed list, or a function that fetches one (refreshed on demand). */
      options: SelectOption[] | (() => Promise<SelectOption[]>)
      default?: string
      /** Also accept a value that is not in the list (typed in). */
      free?: boolean
    })
    | { type: 'heading', label: string, hint?: string, key?: undefined, when?: FieldBase['when'] }
    /**
     * A button (API 6): "Test connection", "Sign in", "Clear the cache".
     * `run` gets the current values; what it returns (or resolves to) is
     * shown under the button, and what it throws is shown as an error. The
     * button waits while a promise runs. `key` only names it; nothing is saved.
     */
    | (FieldBase & {
      type: 'button'
      /** The button's own text; `label` when absent. */
      text?: string
      tone?: 'primary' | 'secondary' | 'danger'
      /**
       * Ask before it runs (API 18): the first click turns the button into
       * this text ("Remove all sounds?"), and only a second click within a few
       * seconds calls `run`. An older playhound runs it on the first click.
       */
      confirm?: string
      run: (values: Record<string, unknown>) => void | string | Promise<void | string>
      default?: undefined
    })
    /**
     * A button that picks files (API 7): "Add sounds…", "Import a list".
     * It opens the file dialog, and `run` gets the files picked (never an
     * empty list: cancelling doesn't call it) and the current values. What it
     * returns or throws shows under it, as for a button. Nothing is saved
     * under `key`: keep what you need with `storage`.
     */
    | (FieldBase & {
      type: 'file'
      /** The button's own text; `label` when absent. */
      text?: string
      tone?: 'primary' | 'secondary' | 'danger'
      /** What the dialog offers, as for an <input accept>: "audio/*", ".funscript,.json". Any file when absent. */
      accept?: string
      /** Let several be picked at once. */
      multiple?: boolean
      run: (files: File[], values: Record<string, unknown>) => void | string | Promise<void | string>
      default?: undefined
    })

interface FieldBase {
  key: string
  label: string
  hint?: string
  /** Show the field only when this returns true (given the current values). */
  when?: (values: Record<string, unknown>) => boolean
}

export interface SelectOption { value: string, label: string }

/**
 * What a plugin says about itself (API 6), shown on its rail button and in
 * Settings → Plugins: "Connected", "Signed out", "Syncing 40 videos".
 */
export interface PluginStatus {
  /** A few words. */
  text: string
  /** ok green, warn amber, error red, busy pulsing; neutral (the default) is grey. */
  tone?: 'ok' | 'warn' | 'error' | 'busy' | 'neutral'
  /** A line more, for the tooltip and Settings. */
  detail?: string
}

/** A heart-rate reading (API 6). */
export interface HeartReading {
  /** Smoothed beats a minute. */
  bpm: number
  /** Resting rate: the one set by hand (Device → Heart rate), else learned over the session; null until there is enough to tell. */
  baseline: number | null
  /** 0–1, how far above resting. */
  arousal: number
  /** Beats gained over the last 15 s or so. */
  rise: number
  /** Where it comes from: the monitor's name, or the plugin that supplies it. */
  source: string | null
}

/**
 * An achievement of a plugin's own (API 7), shown in Stats → Achievements
 * beside playhound's, under the plugin's name.
 */
export interface PluginAchievement {
  /** Its own id, unique within the plugin: lower-case letters, digits and dashes. */
  id: string
  /** A few words: "Big spender". */
  title: string
  /** What earns it, one sentence: "Pull 100 times". */
  description: string
  /** An emoji (or two) for its badge. A trophy without one. */
  icon?: string
  /** For one earned by counting: unlocks when progress() reaches this. */
  target?: number
  /** Shown as "???" until it is earned. */
  hidden?: boolean
  /** How hard: 1 bronze, 2 silver, 3 gold, 4 platinum. 1 without one. */
  tier?: 1 | 2 | 3 | 4
}

/** Heart rate a plugin supplies (API 6), from another app or device. */
export interface HeartSource {
  /**
   * A reading, in beats a minute; send one a second or so. False (and
   * ignored) while a Bluetooth monitor is connected in playhound, which
   * always wins.
   */
  push: (bpm: number) => boolean
  /** Stop supplying it; done for you when the plugin is switched off. */
  close: () => void
}

export interface PanelDef {
  /** Shown as the drawer's title and the rail button's tooltip; the plugin's name if absent. */
  title?: string
  /**
   * The rail button's icon: an inline SVG drawn in currentColor, about 16×16
   * (stroke or fill). A generic icon stands in without one.
   */
  icon?: string
  /** Build the panel's DOM into `el`; return a cleanup. Called each time the panel opens. */
  mount: (el: HTMLElement) => void | (() => void)
}

/**
 * A page on the main stage, where the player, the library and the media wall
 * show. Same shape as a panel: `mount` gets a plain element filling the stage.
 */
export type PageDef = PanelDef & { hideIdleDock?: boolean }

/**
 * The plugin's own floating window (API 15), like the emulator: over every
 * view, dragged by its title bar, resized from its corner, and remembered
 * where the user left it. On a phone it sits in a corner of the stage.
 */
export interface FloatingDef {
  /** The title bar's text and its entry next to the emulator; the plugin's name if absent. */
  title?: string
  /** An inline SVG in currentColor, about 16×16, as a panel's. A generic icon stands in without one. */
  icon?: string
  /**
   * Build the window's DOM into `el` (it fills the window under the title
   * bar); return a cleanup. Called each time the window opens, and its
   * cleanup each time it closes.
   */
  mount: (el: HTMLElement) => void | (() => void)
  /** What `el` measures when the window first opens, CSS px. 280×200 if absent; the user resizes it after. */
  size?: { w: number, h: number }
  /** Width ÷ height of `el`, kept while the user resizes (16 / 9, 1…). Free without. */
  aspect?: number
}

/**
 * What the main stage shows: one of playhound's own views, or a plugin's page
 * as `plugin:<id>`.
 */
export type StageView
  = | 'player' | 'library' | 'playlists' | 'clips'
    | 'wall' | 'slideshow'
    | 'eroscripts' | 'downloads' | 'organizer' | 'stats'
    | `plugin:${string}`

export interface PlayerSnapshot {
  playing: boolean
  /**
   * File name of what's loaded, or null. For a video a plugin provides
   * (library.provide) it is `<plugin id>:<its id>`, the same as that video's
   * id in library.list().
   */
  title: string | null
  time: number
  duration: number
  hasScript: boolean
  /** The playback speed, 1 is normal (the one player.setRate sets). */
  rate: number
  /** The picture's own size in pixels (API 3): 0 until the video has loaded, and for sound alone or a video playing elsewhere. Portrait when height > width. */
  width: number
  height: number
  /** The player's sound (API 7): muted, and its volume 0–1. */
  muted: boolean
  volume: number
  /** It plays in another app, a VR headset (API 7): its sound, if any, is there. */
  external: boolean
  /**
   * Sound is coming out of playhound's player now (API 7): playing, not
   * muted, the volume up, and what plays has a sound track. False for a
   * video playing elsewhere (its sound is in the headset). Null while that
   * can't be told yet: the first moments of a video, before the browser has
   * decoded any of its sound.
   */
  audible: boolean | null
}

/** Where the picture is drawn in the player (player.picture), in CSS px from the player's top-left. */
export interface PictureRect {
  x: number
  y: number
  width: number
  height: number
  /** The player's own size: the picture is centred in it, letterboxed or pillarboxed. */
  areaWidth: number
  areaHeight: number
}

/** A video in the library, with what playhound knows about it. */
export interface LibraryVideo {
  /** Its file name: the key to pass back to playback.play(). */
  id: string
  /** The name without the extension. */
  title: string
  /** From its library folder down, e.g. "Videos/sub/clip.mp4". */
  path: string
  durationS: number | null
  /** The picture's size in pixels (API 3), once playhound has read it from the file; null before (see library.media) and for sound alone. */
  width: number | null
  height: number | null
  /** The file's size in bytes (API 3); null for a video another app provides. */
  sizeBytes: number | null
  hasScript: boolean
  starred: boolean
  /** How hard its script goes, once analysed; null before (see library.analyse). */
  intensity: { band: 'gentle' | 'medium' | 'intense', meanSpm: number, meanSpeed: number, peakSpeed: number } | null
  /** Names of the (hand-made) playlists it is in. */
  playlists: string[]
  plays: number
  /** Times the user marked "I came" during it. */
  finishes: number
  watchedMin: number
  /** ms since epoch, or null if never played. */
  lastPlayedAt: number | null
  /** The tags given to it (by hand, a download, or a plugin), lower case. */
  tags: string[]
  /** Where it came from, when known: its saved source link, or its script's (a forum thread). */
  sourceUrl: string | null
}

/** What a video's saved info and its script's own metadata say (library.info). */
export interface LibraryVideoInfo {
  tags: string[]
  sourceUrl: string | null
  /** As set in its info (by hand, a download or library.setCreator), else from the script's metadata. */
  creator: string | null
  /** Who made the video itself (artist, studio, channel), as typed in its info; null when nobody says. Not there in playhound 2.4.0 and before. */
  artist?: string | null
  /** The script files paired with it, by name. */
  scriptFiles: string[]
}

/** What the loaded script is doing around the playhead, and what comes next. */
export interface ScriptNow {
  /** Strokes per minute right now. */
  spm: number
  /** 0-1: how hard this part goes against the rest of this script. */
  level: number
  /** The next stretch that goes clearly harder (or, if already hard, eases off), within a minute. */
  next: { inS: number, kind: 'harder' | 'easier', spm: number, level: number } | null
  /** Seconds to the end of the script. */
  endsInS: number
}

export interface MotionTarget {
  /** Strokes per minute; capped by the app's own speed ceiling. 0 stops the stroke. */
  spm?: number
  /** Stroke length, 0–1 of the axis range. */
  depth?: number
  /** Middle of the stroke, 0 (bottom) – 1 (top). */
  center?: number
  shape?: 'sine' | 'ease' | 'pulse' | 'saw' | 'sharp'
}

/** What a plugin asks of one extra axis (API 13). Every field is optional; an omitted field keeps its last value. */
export interface AxisTarget {
  /** Cycles per minute (one full there and back), absolute; ignored while `ratio` is set; capped by the speed ceiling. */
  spm?: number
  /** Times the stroke generator's current speed, 0–4; wins over `spm`. Speeds up no faster than the user's speed ramp. Stands still while the generator is off. */
  ratio?: number
  /** Swing, 0–1 of the axis range. */
  depth?: number
  /** Middle of the swing, 0 (bottom) – 1 (top). */
  center?: number
  shape?: 'sine' | 'ease' | 'pulse' | 'saw' | 'sharp'
  /** 0–1 of a cycle the axis lags behind its own count of cycles, which starts at 0 when the axis starts from still. */
  phase?: number
}

/**
 * The extra axes, while a plugin holds them (API 13). playhound moves the axis,
 * the plugin only sets parameters, under the user's range, invert and speed
 * ceiling; the intensity knob and an edge's hold-back scale depth and speed.
 * Panic, a Stop, and losing the TCode link, end this control. These limits guard
 * against a plugin with a bug, not a hostile one (see docs/plugins.md).
 */
export interface AxisControl {
  /** The channels a plugin may drive here, e.g. ['R0', 'R1', 'R2', 'L1', 'L2']. */
  readonly channels: readonly string[]
  /**
   * Drive one channel. Unknown channels, non-numbers and out-of-range values are
   * ignored or clamped, never thrown; a target with nothing valid does nothing.
   * Ignored while a script plays, and once this control has ended: after panic,
   * after a Stop, or after this plugin released the stroke. After a Stop a new
   * take() returns null until the user starts again.
   */
  set: (channel: string, target: AxisTarget) => void
  /** The swing stops and the axis eases to its home in about 600 ms, then stays there until the next `set`. */
  still: (channel: string) => void
  /** `still` for every channel the plugin holds; harmless when repeated or while panic is on. */
  stopAll: () => void
  /** Ease home, then give the channel back (to a link, the secondary axes, or nothing); no argument gives back all and ends this control. */
  release: (channel?: string) => void
}

export interface MotionReadout {
  /** The channels a plugin may drive now (API 13); absent or empty: no per-axis output. */
  axes?: string[]
  spm: number
  depth: number
  /** Where the stroke axis is now, 0-1: the generator's output, or a script's while one plays; before range and invert, as motion.axes has it. */
  pos: number
  /** The app's speed ceiling, strokes per minute. */
  maxSpm: number
  /** Something is connected that takes the motion. */
  device: boolean
  /** The generator's stroke phase, 0–1 with 0 at the bottom; null while it isn't stroking (a script plays, or it is off). */
  phase: number | null
  /** Milliseconds until the generator's stroke is next at the bottom (where a beat lands); null while it isn't stroking. A stroke the music source doubles counts as two. */
  nextStrokeInMs: number | null
  /** The generator's stroke shape (API 7): how `phase` maps to a position. */
  shape: 'sine' | 'ease' | 'pulse' | 'saw' | 'sharp'
  /**
   * The user's device latency (API 7), ms: scripts are sent to the device
   * this much ahead of the picture, so the device moves with it. Something
   * that should land with the picture (a sound) follows the video's clock,
   * not motion.axes, which runs this much early while a script plays.
   * Less the headphone delay (2.4.6), which holds the device back for
   * wireless headphones, so it can be negative: motion.axes then runs late.
   */
  latencyMs: number
  /**
   * A script is playing and drives the stroke: the generator (motion.take)
   * waits until it stops, since the two never fight over the same axis.
   * What a plugin sets meanwhile applies when the script stops.
   */
  scriptDriving: boolean
}

/**
 * The stroke generator, while a plugin holds it. A Stop by the user, or one
 * made for them, releases it (`active` false).
 */
export interface MotionControl {
  set: (target: MotionTarget) => void
  /** Stop stroking but keep control. */
  hold: () => void
  /**
   * Hand the generator back: its settings as they were before `take()`, and
   * stopped. Every extra axis the plugin drives stops too (API 13).
   */
  release: () => void
  readonly active: boolean
  /** The extra axes (API 13); absent on a playhound without them. One per plugin: every take() hands out the same control until it ends. */
  axes?: AxisControl
}

/** Options of `motion.take` (API 13). */
export interface MotionTakeOptions {
  /** `false`: drive axes only. The user's stroke generator, source and settings are left alone, and no session is needed. Default true. */
  stroke?: boolean
}

/** How a move or a pattern ended (API 12). */
export type DirectEnd = 'done' | 'replaced' | 'stopped' | 'released'

/**
 * The stroke axis, moved point by point (API 12, motion.direct): to a
 * position, or along funscript-like points, once or looped. It goes through
 * the same safety as everything else: the speed ceiling (a path faster than
 * it is followed as fast as it allows), the intensity knob, the user's range
 * and invert, edges. A playing script outranks it: it waits meanwhile, its
 * clock running on. Panic and a Stop let go of it (`released`).
 */
export interface DirectControl {
  /**
   * Go to `pos`, 0 (bottom) – 1 (top), in `inMs` milliseconds (0, the
   * default: as fast as the ceiling allows), from wherever the stroke is.
   * Replaces what was playing. Resolves when it gets there, or with what
   * ended it.
   */
  move: (pos: number, inMs?: number) => Promise<DirectEnd>
  /**
   * Play these points: `at` ms from now, `pos` 0–100, as in a .funscript.
   * The stroke travels from where it is to the first point by that point's
   * time. With `loop`, they repeat every `at`-of-the-last-point ms until
   * something else plays, each round leading in from the last point (so
   * make the last point lead into the first); a loop never resolves 'done'.
   * Replaces what was playing. At most 100,000 points; throws with none usable.
   */
  play: (actions: { at: number, pos: number }[], opts?: { loop?: boolean }) => Promise<DirectEnd>
  /** Stay where it is now (what was playing resolves 'stopped'). */
  stop: () => void
  /** Where it's told to be now, 0–1, before the knob, range and invert. */
  position: () => number
  /**
   * Hand the stroke back: the Manual source's settings as they were before,
   * and stopped. Every extra axis the plugin drives stops too (API 13).
   */
  release: () => void
  readonly active: boolean
}

/**
 * An item in a library video's menu (library.menu, API 19): right-click, a
 * long press or its "…" button, wherever library videos are listed.
 */
export interface LibraryMenuItemDef {
  /** Unique within the plugin. */
  id: string
  /** What the row says, 60 characters at most (a longer one is cut). */
  label: string
  /** An inline SVG in currentColor, about 16×16. A generic icon stands in without one. */
  icon?: string
  /**
   * Show it for a selection of several videos too. Without it (the default)
   * the item is there only when the menu is opened on one video.
   */
  multiple?: boolean
  /**
   * The user picked it: the videos the menu was opened on, as library.list()
   * gives them. Always a list, of one unless `multiple`.
   */
  run: (videos: LibraryVideo[]) => void | Promise<void>
}

/** A file or folder (ctx.fs). */
export interface PluginFile {
  /** Its full path. */
  path: string
  name: string
  kind: 'file' | 'folder'
  /** In bytes; 0 for a folder. */
  size: number
  /** ms since 1970. */
  modifiedAt: number
}

/**
 * Files, in the desktop app (ctx.fs, API 20). Paths are full ones, as
 * library.pathOf() and folders() give. Only the library's folders and the
 * plugin's own can be reached; anything else rejects. Rejections carry the
 * system's `code` where there is one ('ENOENT', 'EEXIST', 'EBUSY').
 */
export interface PluginFs {
  /** False outside the desktop app: there, every call rejects. */
  readonly available: boolean
  /** The library's folders, and a folder of the plugin's own in the app's data, made when asked for. */
  folders: () => Promise<{ library: string[], own: string }>
  /** Null when there is nothing there. */
  stat: (path: string) => Promise<PluginFile | null>
  /** What is in a folder (not in the folders inside it). */
  list: (path: string) => Promise<PluginFile[]>
  /** A file's bytes, or `length` of them from `offset`; 256 MB at a time at most. */
  read: (path: string, opts?: { offset?: number, length?: number }) => Promise<Uint8Array>
  readText: (path: string) => Promise<string>
  /** Write a file whole. Rejects ('EEXIST') when it is there already, unless `overwrite`. */
  write: (path: string, data: string | Uint8Array, opts?: { overwrite?: boolean }) => Promise<void>
  /** Make a folder, and those above it. Fine when it is there already. */
  mkdir: (path: string) => Promise<void>
  /** Copy a file. */
  copy: (from: string, to: string, opts?: { overwrite?: boolean }) => Promise<void>
  /** Rename or move a file or folder; a file can go to another drive. */
  move: (from: string, to: string, opts?: { overwrite?: boolean }) => Promise<void>
  /** To the Recycle Bin (Trash). `permanent`: off the disk at once; a folder then has to be empty. */
  remove: (path: string, opts?: { permanent?: boolean }) => Promise<void>
}

/** A program that runs (process.run). */
export interface ProgramRun {
  /**
   * When it ends: its exit code (null when it was killed), whether stop() or
   * switching the plugin off ended it, and the end of what it printed.
   */
  done: Promise<{ code: number | null, stopped: boolean, output: string }>
  stop: () => void
}

/**
 * Programs, in the desktop app (ctx.process, API 20). The plugin names what
 * it needs ('ffmpeg'), the user picks the program in a file dialog, and only
 * what was picked can be run.
 */
export interface PluginProcess {
  /** False outside the desktop app: there, every call rejects. */
  readonly available: boolean
  /** Where the program picked under this name is, or null when none was. */
  program: (name: string) => Promise<string | null>
  /** Ask the user to pick it (again). Resolves its path, or the one from before (or null) when they cancel. */
  pick: (name: string) => Promise<string | null>
  /** Forget the pick. */
  forget: (name: string) => Promise<void>
  /**
   * Start it with these arguments, each passed as it is: there is no shell,
   * so nothing needs quoting. Resolves once it runs; rejects when it won't
   * start (`code` 'not-picked' when the user picked none). `cwd` is a folder
   * ctx.fs could reach, the plugin's own without it. Four at once at most;
   * they stop when the plugin is switched off or playhound closes.
   */
  run: (name: string, args?: string[], opts?: { cwd?: string, onOutput?: (text: string, stream: 'stdout' | 'stderr') => void }) => Promise<ProgramRun>
}

/** A command in the palette (Ctrl K), listed under the plugin's name. */
export interface CommandDef {
  /** Unique within the plugin; registering the same id again replaces it. */
  id: string
  title: string
  /** A second line, shown while the command is highlighted. */
  hint?: string
  /** An inline SVG in currentColor, about 16×16. A generic icon stands in without one. */
  icon?: string
  /**
   * A keyboard shortcut: a letter, digit or F1–F12, with any of Ctrl, Alt
   * and Shift, e.g. "Shift+K", "Alt+2", "Ctrl+Shift+Y". Refused (logged, and
   * register() returns false) when playhound or another plugin already uses it.
   * A list (API 3) is tried in order and the first free one is taken; only
   * when none is free is that logged.
   */
  kbd?: string | string[]
  /**
   * For an on/off command (API 11): whether it is on now. The user can put a
   * command on the player as a button (Settings → Player controls), and this
   * lights it up. Register the command again with the new value when it
   * changes. Leave it out for a command that just does something.
   */
  pressed?: boolean
  run: () => void | Promise<void>
}

/** A layer over the player's video. */
export interface OverlayDef {
  /**
   * Build the layer into `el` (it fills the picture); return a cleanup.
   * Called whenever the full-size player shows a video, and its cleanup when
   * it stops (the video closes, the mini player or the pop-out takes over).
   */
  mount: (el: HTMLElement) => void | (() => void)
  /** Take clicks. By default the layer lets them through to the player. */
  interactive?: boolean
}

/** One axis of the loaded script, as a copy. */
export interface ScriptAxisSnapshot {
  /** The TCode channel it drives: L0 (stroke), R0 (twist), V0 (vibrate)… */
  axis: string
  /** Its name in playhound ("Stroke", "Twist"…). */
  label: string
  /** The file (or name) it came from. */
  name: string
  /** Funscript actions: `at` in ms, `pos` 0–100, as in a .funscript file. */
  actions: { at: number, pos: number }[]
  /** The user's offset for it, ms. */
  offsetMs: number
}

export interface ScriptSnapshot {
  /** File name of the video they are loaded for, or null with none. */
  video: string | null
  /** The axes that play (an alternate take that is switched off isn't here). */
  axes: ScriptAxisSnapshot[]
}

/**
 * Transforms a script's position on its way to the device, every frame and
 * per axis: keep it quick and free of side effects. `pos` and the result are
 * 0–1 (bottom to top, or off to full for vibration); `t` is the time in the
 * script, ms.
 */
export type MotionFilter = (pos: number, info: { axis: string, t: number }) => number

/** What a web view shows, as of its last change. */
export interface WebViewState {
  /** Version of the active uBlock Origin extension, null for the built-in fallback. */
  ublock?: string | null
  /** The page's address; '' before anything has loaded. */
  url: string
  title: string
  /** Something is loading (the page, or a navigation inside it). */
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Why the last page didn't load (no network, a bad address, a crash), or null. */
  error: { code: number, description: string, url: string } | null
  /** Video or audio is playing in it. */
  media: boolean
  /** It makes sound right now. */
  audible: boolean
  /** A video in it has taken the whole window. */
  fullscreen: boolean
  /** The keyboard is in the page. */
  focused: boolean
  /** It is on screen: attached to an element that shows, and nothing of playhound's is over it. */
  shown: boolean
}

export interface WebViewOptions {
  /** Forward standard browser chords to the attached element as keydown events. */
  browserShortcuts?: boolean
  /** Load this page at once (http or https). */
  url?: string
  /** The page's zoom, 1 = 100% (0.25–5). */
  zoom?: number
}

/**
 * A real web page inside playhound (desktop app only). It is drawn by the
 * desktop app on top of playhound's own page, so it can't sit under your DOM:
 * it goes where the element you attach it to is, and playhound hides it
 * while one of its dialogs, menus or toasts would be under it, and on panic.
 */
export interface WebViewHandle {
  /**
   * Keep the view on `el`'s box, following it as it moves and resizes (and
   * when the interface size changes). It shows only while `el` is in the
   * document and visible. Attaching elsewhere moves it; null hides it.
   */
  attach: (el: HTMLElement | null) => void
  /** Load a page: http or https. Anything else throws. */
  navigate: (url: string) => void
  back: () => void
  forward: () => void
  reload: () => void
  stop: () => void
  /** The page's zoom, 1 = 100% (0.25–5). */
  setZoom: (factor: number) => void
  state: () => WebViewState
  /** Called with the whole state whenever any of it changes; returns an unsubscribe. */
  onState: (fn: (s: WebViewState) => void) => () => void
  /** Close the page. Done for you when the plugin is switched off. */
  destroy: () => void
  readonly destroyed: boolean
}

// ─── API 3 ───────────────────────────────────────────────────────────────────

/** Native player dock for a plugin viewer. Refresh after changing its state. */
export interface StageTransport {
  item?: string
  title: string
  playing: boolean
  previous: () => void
  next: () => void
  toggle: () => void
  fullscreen: () => void
  volume: (level: number) => void
  /** Record a finish on the current item and return an undo for that item. */
  mark: (undoStats: () => void) => (() => void) | null
}

/** What playhound's own controls ask of a video playing in another app. */
export type ExternalCommand = { type: 'play' } | { type: 'pause' } | { type: 'seek', time: number } | { type: 'rate', rate: number }

export interface ExternalPlaybackOptions {
  /** Where it plays, as the player says it: "Playing in HereSphere". */
  label: string
  /** The library video it is (an id from library.list). */
  video?: string
  /** Or the library video with this fingerprint (library.fingerprint). */
  fingerprint?: string
  /** Its name, for a video that isn't in the library. */
  title?: string
  /**
   * Scripts to play: for a video that isn't in the library, or in place of a
   * library video's own. As in scripts.load: `axis` a TCode channel or a
   * funscript suffix, `actions` with `at` ms and `pos` 0–100.
   */
  scripts?: { actions: { at: number, pos: number }[], axis?: string, name?: string }[]
  /** Its length, seconds, when known (update() can say it later). */
  duration?: number
  /**
   * playhound's play, pause, seek and speed controls, passed on, while it
   * follows this video. Without it they do nothing (the user uses the
   * other app's).
   */
  onCommand?: (cmd: ExternalCommand) => void
}

/** A video playing in another app that playhound follows. */
export interface ExternalPlayback {
  /**
   * Where the other app is: `time` in seconds, whether it plays, its speed.
   * Send it whenever the other app says, a few times a second; late and
   * uneven is fine, playhound steadies it. If nothing comes for a few
   * seconds while playing, the device stops until something does.
   */
  update: (s: { time: number, playing: boolean, rate?: number, duration?: number }) => void
  /** Stop following it. The device stops; the other app plays on. */
  end: () => void
  /**
   * It ended: 'stopped' by the user, 'replaced' by the user (or anything)
   * playing another video here, 'restarted' by a new playback.external()
   * call (yours or another plugin's), or 'ended' by end(). Returns an unsubscribe.
   */
  onEnd: (fn: (reason: 'stopped' | 'replaced' | 'restarted' | 'ended') => void) => () => void
  readonly active: boolean
}

/** A TCP connection to an app or device on the local network (desktop app only). */
export interface NetSocket {
  /** Send bytes, or a string as UTF-8. Throws once closed. */
  send: (data: string | Uint8Array) => void
  /** Bytes as they arrive (not split into messages: that's the protocol's job). Returns an unsubscribe. */
  onData: (fn: (data: Uint8Array) => void) => () => void
  /** It closed: `error` says why, or null when it simply ended. Returns an unsubscribe. */
  onClose: (fn: (error: string | null) => void) => () => void
  close: () => void
  readonly closed: boolean
  /** Where it is connected to: the address the name led to, and the port. */
  readonly remote: { address: string, port: number }
}

/** A request to the plugin's address on the LAN server. */
export interface HttpRequest {
  method: string
  /**
   * After the plugin's own prefix: "/" for /plugins/<id>/, "/library.json" for
   * /plugins/<id>/library.json. As sent, still percent-encoded ("/My%20Video.mp4"):
   * decodeURIComponent each part you match against names.
   */
  path: string
  query: Record<string, string>
  /** Lower-case names. */
  headers: Record<string, string>
  body: Uint8Array | null
  /** The address it came from. */
  remote: string
  text: () => string
  json: () => unknown
}

/** An answer: `json` (sent as JSON), or a `body`. Returning nothing answers 404. */
export interface HttpResponse {
  status?: number
  headers?: Record<string, string>
  body?: string | Uint8Array | Blob
  json?: unknown
}

export type HttpHandler = (req: HttpRequest) => HttpResponse | null | undefined | Promise<HttpResponse | null | undefined>

/** A video a plugin adds to the library from another app. */
export interface ProvidedVideo {
  /** Its id at the source; stable, so stars and stats stay with it. */
  id: string | number
  title: string
  /** Where to stream it from (http or https): a file a <video> plays, or an HLS playlist. */
  url: string
  /** 'hls' for a playlist; guessed from the URL (.m3u8) when absent. */
  kind?: 'file' | 'hls'
  /** Headers the source wants (an API key): the stream then goes through playhound's local proxy, and script requests carry them. */
  headers?: Record<string, string>
  /** Its scripts, one per axis: `axis` a TCode channel or funscript suffix (stroke when absent), `url` a funscript. */
  scripts?: { axis?: string, url: string }[]
  /** It has scripts that the source's scripts() loader gives (instead of URLs). */
  hasScript?: boolean
  tags?: string[]
  /** Chapters or markers, seconds. They show as the script's chapters. */
  chapters?: { name: string, start: number, end?: number }[]
  /** A picture for its card: http(s), or a data: image. */
  thumbnail?: string
  /** Length, seconds. */
  duration?: number
  /** Its page at the source, shown in its info. */
  sourceUrl?: string
}

export interface LibrarySourceDef {
  /** The source's name, as its badge and the library's folder picker show it ("Stash"). */
  label: string
  /** Everything it has. Called at once, and again on refresh(). */
  videos: () => ProvidedVideo[] | Promise<ProvidedVideo[]>
  /**
   * A video's scripts, for videos with `hasScript` and no script URLs: per
   * axis, actions as in a .funscript. Called when the video first plays.
   */
  scripts?: (id: string) => Promise<{ axis?: string, actions: { at: number, pos: number }[] }[]>
}

export interface LibrarySourceHandle {
  /** Ask videos() again and put what it returns in place of the last list. Resolves the number added; rejects saying why not. */
  refresh: () => Promise<number>
  /** Take its videos out of the library. Done for you when the plugin is switched off. */
  remove: () => void
  /** Why videos in the last list were left out (a missing title, a bad URL…), for the plugin's own log. */
  readonly problems: string[]
}

/** Where an edge is now. */
export interface EdgeState {
  phase: 'idle' | 'falling' | 'holding' | 'rebuilding'
  /** Seconds left of the hold and the rebuild. */
  remainingSec: number
  /** How far everything is backed off, 0–1. */
  holdBack: number
  /** What actually reaches the device and the senses: the knob × (1 − holdBack), 0–1. */
  effective: number
  /**
   * (API 10) Edges are on (Settings → Edges). Off, `edge()` does nothing and
   * playhound shows no edge buttons: a plugin should leave edges out too, and
   * not mention them. Absent before API 10.
   */
  enabled: boolean
}

// ─── API 4 ───────────────────────────────────────────────────────────────────

/**
 * What a plugin does to the picture itself (player.effects): CSS, applied to
 * the video (or the VR view) around the picture's centre. Several plugins'
 * effects stack: transforms one after another, filters one after another,
 * opacities multiplied.
 */
export interface PictureEffects {
  /** A CSS transform, e.g. "scale(1.04) translate(3px, 0) rotate(0.5deg)". */
  transform?: string
  /** A CSS filter, e.g. "brightness(1.15) saturate(1.3) blur(1px)". */
  filter?: string
  /** 0–1. */
  opacity?: number
}

/**
 * A saved clip (library.clips, API 9): a stretch of one library video, as
 * the Clips view keeps it.
 */
export interface LibraryClip {
  id: string
  /**
   * The library video it is a stretch of: its id in library.list(), to pass
   * to library.scripts, open, strokes… A clip can outlive its video (moved
   * out of the library folder); then no video in the list has this id.
   */
  videoId: string
  /** What the user called it (the script's chapter, or its range, by default). */
  label: string
  /** Video seconds; end after start. */
  start: number
  end: number
  /** ms since epoch. */
  createdAt: number
}

/** A list of clips (library.clipLists, API 9). */
export interface LibraryClipList {
  id: string
  name: string
  /** Its clips' ids (LibraryClip.id), in play order. */
  clipIds: string[]
  /** ms since epoch. */
  createdAt: number
}

/** One axis of a library video's scripts (library.scripts). */
export interface LibraryScript {
  /** The TCode channel it drives: L0 (stroke), R0 (twist), V0 (vibrate)… */
  axis: string
  /** Its name in playhound ("Stroke", "Twist"…). */
  label: string
  /** The file it came from. */
  name: string
  /** Funscript actions: `at` in ms, `pos` 0–100. */
  actions: { at: number, pos: number }[]
  /** An alternate take of an axis another file also has ("clip (bounce).funscript"). */
  alt: boolean
}

/** A library video opened for the plugin's own <video> or <audio> (library.open). */
export interface MediaHandle {
  /** Set it as a media element's src: it plays inside playhound only. */
  url: string
  /** 'hls' for a playlist (a provided video's), which needs hls.js; else a file. */
  kind: 'file' | 'hls'
  /** Let it go. Done for you when the plugin is switched off. */
  close: () => void
}

/**
 * The beats of a piece of music (music.analyse): what playhound's own "Make
 * a script from the music" works from. Per-beat arrays line up with `beats`.
 */
export interface MusicAnalysis {
  /** Seconds analysed. */
  duration: number
  /** The prevailing tempo. */
  bpm: number
  /** Beat times, seconds, ascending. */
  beats: number[]
  /** Loudness of each beat (to the next), dBFS. */
  energy: number[]
  /** Brightness of each beat: spectral centroid, log2 Hz. */
  centroid: number[]
  /** Onset strength at each beat; 1 is the track's median beat. */
  strength: number[]
  /** Where each beat sits in its bar, 0–3; 0 is the downbeat. */
  barPos: number[]
  /** How clearly the beats stand out, 0–1. */
  confidence: number
  /** Stretches with no rhythm worth following, seconds. */
  gaps: { start: number, end: number }[]
  /** How sure `barPos` is at each beat, 0–1: how clearly the kick marks the downbeat there (API 5). */
  barConfidence: number[]
  /** The song's shape: intro, builds, drops, breakdowns, outro, in order, covering all of it (API 5). */
  sections: MusicSection[]
}

/** A stretch of a song (API 5). Made of four-bar phrases rated by loudness against the rest of the song. */
export interface MusicSection {
  /** Seconds. A section starts on its first beat; the first starts at 0, the last ends at `duration`. */
  start: number
  end: number
  /**
   * `drop`: the loud part. `build`: rising into a drop. `breakdown`: quiet,
   * or no beat (a gap). `intro` / `outro`: before the first drop and after
   * the last. `verse`: in between, or everything in a song too even to tell.
   */
  kind: 'intro' | 'verse' | 'build' | 'drop' | 'breakdown' | 'outro'
  /** How loud it is against the rest of the song, 0–1. */
  level: number
  /** Index of its first beat in `beats`; -1 when it has none. */
  beat: number
}

/** The strokes behind music.plan's script (API 5). Rests (gaps) are left out. */
export interface MusicStroke {
  /** ms: the bottom it starts from. */
  at: number
  /** ms: its top. */
  top: number
  /** ms: where the next stroke (or rest) starts. */
  end: number
  /** Index in `beats` of the beat its bottom is on; -1 for one between beats (strokes faster than the beat). */
  beat: number
  /** How deep it was planned, 0–1, before the speed ceiling. */
  depth: number
}

/** A library video's strokes (library.strokes, API 5), from its stroke script. */
export interface StrokeProfile {
  /** ms: the script's last action. */
  duration: number
  /** The typical stroke rate, strokes/min (the median over strokes); 0 with none. */
  spm: number
  /** Every stroke, bottom → top → next bottom. Wobble under 8 positions isn't a stroke; nor is a "stroke" over 4 s. */
  strokes: { at: number, top: number, end: number, depth: number }[]
  /** Stroke rate through the video, one value per `tempoStep` ms: strokes/min, 0 where it holds still. */
  tempo: number[]
  tempoStep: number
}

/** How music.script strokes; anything left out is the user's own music motion setting. */
export interface MusicScriptOptions {
  /** The band the stroke rate should sit in, strokes/min. */
  bandLo?: number
  bandHi?: number
  /** Stroke depth for the quietest and loudest passages, 0–1. */
  minDepth?: number
  maxDepth?: number
  /** Depth follows the loudness; false: every stroke maxDepth deep. */
  depthFollows?: boolean
  /** 'centre': strokes around the centre; 'bottom': each from the bottom up. */
  anchor?: 'centre' | 'bottom'
}

export interface PluginContext {
  readonly manifest: PluginManifest
  /**
   * The plugin API this playhound speaks (API 18): 18 or more. Absent before
   * that, so `(ctx.api ?? 0) >= 18` says whether something newer is there
   * without raising the manifest's own `api`.
   */
  readonly api: number
  settings: {
    get: <T = unknown>(key: string) => T
    all: () => Record<string, unknown>
    set: (key: string, value: unknown) => void
    /** Called after any setting changes; returns an unsubscribe. */
    onChange: (fn: (values: Record<string, unknown>) => void) => () => void
  }
  /**
   * A persistent key/value store for the plugin's own data, in playhound's
   * IndexedDB: values are copied as structured clones, so objects, arrays,
   * ArrayBuffers, Blobs and Files all keep. No fixed limit beyond the
   * browser's own quota (a share of the free disk); it goes when the plugin
   * is removed.
   */
  storage: {
    get: <T = unknown>(key: string) => Promise<T | undefined>
    set: (key: string, value: unknown) => Promise<void>
    del: (key: string) => Promise<void>
  }
  ui: {
    /** The form shown for this plugin in Settings → Plugins. */
    settings: (fields: SettingField[]) => void
    /** The plugin's panel in the Plugins drawer. */
    panel: (def: PanelDef) => void
    openPanel: () => void
    /**
     * The plugin's page on the main stage, with its own button in the left
     * nav. `mount` is called each time the page is shown, and its cleanup when
     * the stage moves on.
     */
    page: (def: PageDef) => void
    /** Put the plugin's own page on the stage. */
    openPage: () => void
    /** What the stage shows now. */
    stage: () => StageView
    /** Switch the stage: one of playhound's views, or a plugin's page (`plugin:<id>`). False if there is no such view. */
    showStage: (view: StageView) => boolean
    /** When the stage switches; returns an unsubscribe. */
    onStageChange: (fn: (view: StageView) => void) => () => void
    openSettings: () => void
    /**
     * A layer over the player's video, click-through unless `interactive`.
     * One per plugin; calling it again replaces it. Returns a remover.
     */
    overlay: (def: OverlayDef) => () => void
    /**
     * The plugin's own floating window (API 15), listed next to the emulator
     * under its title, where the user opens and closes it. One per plugin;
     * calling it again replaces it (an open window shows the new one).
     * Registering doesn't open it. Returns a remover, which also closes it.
     * Absent before API 15: check `ctx.ui.floating` first.
     */
    floating: (def: FloatingDef) => () => void
    /** Open the floating window (API 15). Does nothing until `floating` has registered one. */
    openFloating: () => void
    /** Close the floating window (API 15). */
    closeFloating: () => void
    /** Whether the floating window is open now (API 15). */
    floatingOpen: () => boolean
    /** When the user (or the plugin) opens or closes the floating window (API 15); returns an unsubscribe. */
    onFloatingChange: (fn: (open: boolean) => void) => () => void
    /** CSS for the plugin's own DOM; removed when it is switched off. */
    style: (css: string) => void
    /**
     * The theme ('dark', 'light', 'catppuccin', 'dracula'…), also on <html>
     * as `data-theme`. Its colours are the CSS variables (`--text`,
     * `--accent`…); read them with getComputedStyle to draw on a canvas.
     */
    theme: () => string
    /**
     * The theme changed (its CSS variables already have the new colours):
     * repaint. From API 18 also when the user picks another accent colour,
     * with the theme's name as before. Returns an unsubscribe.
     */
    onThemeChange: (fn: (theme: string) => void) => () => void
    /**
     * A short message. `action` puts a button on it (API 20), which also
     * closes it; `duration` is how long it stays, in ms (0: until closed).
     */
    toast: (text: string, opts?: { tone?: 'info' | 'success' | 'error', detail?: string, action?: { label: string, run: () => void | Promise<void> }, duration?: number }) => void
    /**
     * Say how the plugin is doing (API 6): a dot on its rail button and a
     * line in Settings → Plugins. Null clears it; cleared when the plugin is
     * switched off.
     */
    status: (s: PluginStatus | null) => void
  }
  player: {
    state: () => PlayerSnapshot
    /** The loaded script around the playhead; null without a script. */
    script: () => ScriptNow | null
    /** The video's current picture as a JPEG data URL (default 512 px wide); null without one. */
    frame: (opts?: { maxWidth?: number, quality?: number }) => string | null
    /** When what plays, whether it plays, or its speed changes (not on every clock tick). */
    onChange: (fn: (s: PlayerSnapshot) => void) => () => void
    /**
     * Where playback is now, in seconds: read off the video at the moment of
     * the call and steadied, finer than state().time (which moves a few times
     * a second). For keeping something in step with the picture.
     */
    clock: () => number
    /**
     * Where the picture is drawn in the player right now (API 3), in CSS px
     * from the player's top-left, with the player's size: a portrait video is
     * pillarboxed, a wide one letterboxed. Null with no picture (sound alone,
     * a video playing elsewhere, nothing loaded). An overlay can also use the
     * CSS variables --ph-picture-left / -top / -width / -height.
     */
    picture: () => PictureRect | null
    /** The picture moved or changed size (a new video, a resize, fullscreen, the pop-out). Returns an unsubscribe. */
    onPicture: (fn: (r: PictureRect | null) => void) => () => void
    /** Jump to `t` seconds. False with nothing loaded. */
    seek: (t: number) => boolean
    /** Set the playback speed (0.1–10, 1 is normal). It is the user's speed: the player shows it and keeps it. */
    setRate: (rate: number) => void
    /** The video fills the screen (API 20). */
    isFullscreen: () => boolean
    /**
     * Put the video in fullscreen, or back (API 20), to return to how the user
     * was watching after a page of your own. Resolves whether it is so: in a
     * browser, fullscreen needs a click or key press a few seconds before.
     * Popped out, the pop-out window keeps its own.
     */
    setFullscreen: (on: boolean) => Promise<boolean>
    /**
     * The player's <video> element itself (API 4), to draw from: a canvas's
     * drawImage, a WebGL texture. Null with nothing loaded, for sound alone
     * and while a video plays in another app. It is replaced on every new
     * video: ask again after onChange. Read it only; play, pause and seek
     * through playback and player.seek, or playhound loses track.
     */
    video: () => HTMLVideoElement | null
    /**
     * Change the picture itself (API 4, permission `stage`): scale, move,
     * tilt, colour, blur. Cheap enough to call every frame. One set per
     * plugin (calling again replaces it), null clears it; cleared when the
     * plugin is switched off.
     */
    effects: (fx: PictureEffects | null) => void
  }
  /** The user's library. Read-only; empty until a folder is open. */
  library: {
    list: () => Promise<LibraryVideo[]>
    /** Analyse the scripts of these videos (those not done yet), so their intensity is known. */
    analyse: (ids: string[]) => Promise<void>
    /** When the library is (re)loaded. */
    onChange: (fn: () => void) => () => void
    /**
     * A stable id for a video's file: the same file gives the same id on any
     * machine, whatever it is called. Made from its size and a hash of three
     * 64 KB pieces (start, middle, end), and kept, so asking again is free.
     * Null if the video isn't in the library or can't be read.
     */
    fingerprint: (videoId: string) => Promise<string | null>
    /**
     * Its saved info and what its script's own metadata says (the thread a
     * script came from, its creator), read from the file when asked. Null if
     * the video isn't in the library.
     */
    info: (videoId: string) => Promise<LibraryVideoInfo | null>
    /**
     * Its length, picture size and file size, reading the file for what
     * isn't known yet (kept, so asking again is free) (API 3). Null if the
     * video isn't in the library.
     */
    media: (videoId: string) => Promise<{ durationS: number | null, width: number | null, height: number | null, sizeBytes: number | null } | null>
    /**
     * Its library thumbnail as a JPEG data URL (320×180, the one the library
     * shows), made from a frame of the video if there isn't one yet. For a
     * provided video it is the picture its source gave, which may be an
     * http(s) link instead (API 3). Null if there is none.
     */
    thumbnail: (videoId: string) => Promise<string | null>
    /** Add and remove tags on a video (permission `library-edit`). Returns its tags after, or null if it isn't in the library. */
    tag: (videoId: string, change: { add?: string[], remove?: string[] }) => Promise<string[] | null>
    /** Set (or clear, with null) the link a video came from, an http(s) URL (permission `library-edit`). False if it isn't in the library. */
    setSource: (videoId: string, url: string | null) => Promise<boolean>
    /**
     * Set (or clear, with null) who made a video's script, as its info shows
     * it and library search finds it (permission `library-edit`; API 8). It
     * stands in for what the script's own metadata says. False if the video
     * isn't in the library.
     */
    setCreator: (videoId: string, name: string | null) => Promise<boolean>
    /**
     * Add videos from another app (permission `library-source`). They show
     * in the library with the source's name, play like any video (streamed),
     * work in the queue and playlists, and go when the plugin is switched
     * off. One source per plugin: calling it again replaces it. Resolves
     * once the first list is in.
     */
    provide: (def: LibrarySourceDef) => Promise<LibrarySourceHandle>
    /**
     * How many videos one source can hold (API 19): library.provide keeps
     * the first this many and says so in `problems`. 100000 from playhound
     * 2.5.1; absent before, where the limit was 20000.
     */
    readonly maxProvided: number
    /**
     * This plugin's items in a library video's menu (permission `library`;
     * API 19). Each call replaces the ones before; an empty list or null
     * takes them away, as switching the plugin off does. Eight items at
     * most. See LibraryMenuItemDef.
     */
    menu: (items: LibraryMenuItemDef[] | null) => void
    /**
     * Read the library's folders again, as Rescan folder does, whether or
     * not they are watched (API 20): after changing files in them. Resolves
     * once the library has what is there now. Calls made while one is
     * waiting share it.
     */
    rescan: () => Promise<void>
    /**
     * Where a library video is on this computer, a full path (permission
     * `filesystem` or `process-exec`; API 20). Null if it isn't in the
     * library or has no file here (a stream, the browser, Android).
     */
    pathOf: (videoId: string) => Promise<string | null>
    /**
     * A link that streams this library video to devices on the network
     * (with seeking), for as long as the plugin is on; null if there is no
     * such video or nothing to reach it on. Desktop app only (permissions
     * `serve` and `library`).
     */
    mediaUrl: (videoId: string) => Promise<string | null>
    /** The same for one of its scripts: the .funscript for `axis` (stroke when absent); null if it has none for that axis. */
    scriptUrl: (videoId: string, axis?: string) => Promise<string | null>
    /**
     * Its scripts, every axis and alternate take, read from the files (API
     * 4). An empty list for a video without scripts; null if it isn't in
     * the library.
     */
    scripts: (videoId: string) => Promise<LibraryScript[] | null>
    /**
     * A link that plays this library video in the plugin's own <video> or
     * <audio>, inside playhound, on any platform (API 4). Close it when done.
     * Null if it isn't in the library.
     */
    open: (videoId: string) => Promise<MediaHandle | null>
    /**
     * Its stroke script's strokes and stroke rate (API 5), worked out once
     * and kept until the script changes, so going over a whole library is
     * quick after the first time. Null if it isn't in the library or has no
     * stroke script.
     */
    strokes: (videoId: string) => Promise<StrokeProfile | null>
    /**
     * The user's clips, newest first (API 9): stretches of library videos
     * saved from the player's A–B loop, as the Clips view lists them. Copies:
     * read again after onClipsChange.
     */
    clips: () => Promise<LibraryClip[]>
    /** The user's clip lists, in the Clips view's order, each its clips' ids in play order (API 9). */
    clipLists: () => Promise<LibraryClipList[]>
    /** When a clip or a clip list is added, changed or deleted (API 9). */
    onClipsChange: (fn: () => void) => () => void
  }
  /** What plays. */
  playback: {
    /** Bind only while the viewer is open. Requires external and session. */
    stage?: (controls: StageTransport) => { refresh: () => void, release: () => void }
    /** Play a library video on its own (nothing queued after it). False if it isn't in the library. */
    play: (id: string) => Promise<boolean>
    pause: () => void
    resume: () => void
    /** When the video playing reaches its end. */
    onEnded: (fn: (id: string | null) => void) => () => void
    /** Play the library video with this fingerprint (see library.fingerprint). False if there is none. */
    playFingerprint: (fp: string) => Promise<boolean>
    /** What the Next key does: the next in the queue (or the auto-director's pick). False if there is nothing next. */
    next: () => Promise<boolean>
    /** What the Previous key does. False if there is nothing before. */
    previous: () => Promise<boolean>
    /**
     * Follow a video that plays in another app, a VR headset (permission
     * `external`): its scripts play on every device to the clock you feed
     * with update(), with the user's latency, offset, tweaks, intensity,
     * edges and panic, as for a video playing here. Null if there is no such
     * library video (and no scripts were given), or the user kept unsaved
     * script edits.
     */
    external: (opts: ExternalPlaybackOptions) => Promise<ExternalPlayback | null>
  }
  /** The loaded scripts. */
  scripts: {
    /** A copy of what is loaded for the current video. */
    current: () => ScriptSnapshot
    /**
     * Load a script for the current video as if it came from a file: it
     * replaces whatever plays on that axis (the others stay) and lives in
     * memory only. `axis` is a TCode channel or a funscript suffix ("L0",
     * "twist", "vib"…), the stroke when absent. `actions` as in a .funscript:
     * `at` ms, `pos` 0–100. False with no video, or no usable actions.
     */
    load: (script: { actions: { at: number, pos: number }[], axis?: string, name?: string }) => boolean
    /** When the loaded scripts change (another video, a file loaded, an axis switched). */
    onChange: (fn: (s: ScriptSnapshot) => void) => () => void
  }
  motion: {
    /**
     * Take the stroke generator (the Manual source). Null while panic is on,
     * after a Stop until the user starts again, and once the plugin is
     * switched off.
     */
    take: (opts?: MotionTakeOptions) => MotionControl | null
    /**
     * Take the stroke axis to move it yourself, point by point (API 12):
     * see DirectControl. It holds the Manual source as take() does (one
     * plugin at a time; taking either again hands the other back). Null when
     * take() would be.
     */
    direct: () => DirectControl | null
    readout: () => MotionReadout
    /**
     * Reshape script playback on its way to the device. One filter per
     * plugin (setting another replaces it); several plugins' filters chain in
     * the order the plugins are listed. The intensity knob, edges and the
     * user's range still apply after it, and it can't make the device move
     * faster than the script does or the speed ceiling allows. Returns a remover.
     *
     * Streamed devices (serial, Intiface) run it every frame. The Handy plays
     * the script's points itself, so for it the filter runs over every point
     * when it is set: set it again to apply a change there.
     */
    filter: (fn: MotionFilter) => () => void
    /**
     * Where every axis was last sent (API 6, permission `player` or
     * `device`), 0–1 by TCode channel ("L0" the stroke, "R2" pitch…),
     * before the user's range and invert: 0 is the bottom of the stroke
     * whatever the device is set to. Read it each frame to draw your own.
     */
    axes: () => Record<string, number>
    /**
     * The same after the user's range and invert (API 7): where the device
     * itself is told to be, what the Motion panel's traces draw.
     */
    output: () => Record<string, number>
    /**
     * Every position as it is sent (API 7, permission `player` or `device`),
     * before range and invert, as motion.axes has it: the axis, the
     * position 0–1, and in how many ms it should be there (0: it is there
     * now). Many times a second for each axis that moves, so keep it light.
     * Returns an unsubscribe; it also ends when the plugin stops.
     */
    onAxis: (fn: (axis: string, pos: number, inMs: number) => void) => () => void
    /**
     * The user's rest position on every axis switched on in the device
     * settings (API 14, permission `player` or `device`): where Home and
     * Stop leave it, 0–1 by TCode channel, before range and invert as
     * motion.axes has it. Park there on a stop or a pause rather than at a
     * place of your own. Read it when you need it: the user can change it.
     */
    rest: () => Record<string, number>
  }
  /**
   * Heart rate (API 6, permission `heart`): playhound's own Bluetooth
   * monitor, or one a plugin supplies.
   */
  heart: {
    /** The latest reading; null with no heart rate coming in. */
    reading: () => HeartReading | null
    /** Each new reading, about once a second. Returns an unsubscribe. */
    onReading: (fn: (r: HeartReading) => void) => () => void
    /**
     * Supply the heart rate from somewhere else: a watch app, a web service.
     * It then works like a Bluetooth monitor (the Device panel, stats, the
     * heart-rate guard). One source at a time: a second call, from any
     * plugin, takes over.
     */
    provide: (name: string) => HeartSource
  }
  /**
   * Achievements of the plugin's own (API 7, no permission needed). The user
   * gets a notice when one is earned, and sees them all in Stats.
   */
  achievements: {
    /** Declare them, once at start (calling again replaces the list). Ones earned before stay earned. */
    define: (list: PluginAchievement[]) => void
    /** Earn one. True the first time, false after (or for an id not declared). */
    unlock: (id: string) => boolean
    /** Progress toward a counted one (`target`): the count so far. It is earned on reaching the target. */
    progress: (id: string, value: number) => void
    /** The plugin's own that are earned, by id, with when (ms). */
    unlocked: () => Record<string, number>
  }
  safety: {
    panicked: () => boolean
    /** Panic (Esc) fired: stop talking, stop moving. Control was already released. */
    onPanic: (fn: () => void) => () => void
    /** Panic was lifted (the user pressed it again). Nothing restarts by itself: take control again if you need it. */
    onResume: (fn: () => void) => () => void
  }
  net: {
    /**
     * fetch(), but in the desktop app it goes out from the app itself, so a
     * local server without CORS headers answers. Streams like fetch does.
     */
    fetch: (url: string, init?: RequestInit) => Promise<Response>
    /** Whether socket() works: the desktop app. */
    readonly socketAvailable: boolean
    /**
     * A TCP connection to an app or device on your network (permission
     * `socket`, desktop app only): `host` is localhost, a private address
     * (192.168.x.x, 10.x.x.x, 172.16–31.x.x, link-local) or a `.local` name
     * that leads to one. Resolves once connected; rejects saying why not.
     * Closed for you when the plugin is switched off.
     */
    socket: (opts: { host: string, port: number }) => Promise<NetSocket>
  }
  /** Files in the library's folders (permission `filesystem`; API 20). */
  fs: PluginFs
  /** Programs on this computer that the user picked (permission `process-exec`; API 20). */
  process: PluginProcess
  /** Answering devices on the network from the desktop app's LAN server (permission `serve`). */
  http: {
    /** False outside the desktop app: there, serve() throws. */
    readonly available: boolean
    /**
     * Answer requests to `http://<this computer>:<port>/plugins/<id>/…` with
     * `handler`, until stop() or the plugin is switched off. Calling it again
     * replaces the handler. Resolves that address (null when the LAN server
     * isn't running).
     */
    serve: (handler: HttpHandler, opts?: {
      /**
       * Also answer the short root paths headsets ask for on their own,
       * `deovr` and/or `heresphere`: a request to `/deovr…` reaches your
       * handler as `/deovr…` under your own path. The first plugin to claim
       * one keeps it while it serves; see rootAliases() for what you got.
       */
      rootAliases?: ('deovr' | 'heresphere')[]
    }) => Promise<string | null>
    /** The address serve() answers on, or null when it isn't serving. */
    url: () => string | null
    /**
     * The same on every address this computer has, one per network adapter
     * (Wi-Fi, Ethernet, a VPN, a virtual machine's): url() is only the
     * first. Show them all, or build links from a request's Host header.
     */
    urls: () => string[]
    /** The root paths this plugin holds (see serve's rootAliases). */
    rootAliases: () => ('deovr' | 'heresphere')[]
    stop: () => void
  }
  /**
   * The session: edges, the intensity knob, finishes. Calling an edge,
   * setting the intensity and hearing finishes need `session`; reading the
   * edge and the knob (edgeState, onEdge, intensity.get / max / onChange)
   * need `player` or `session`.
   */
  session: {
    /** Call an edge: everything backs off for the user's hold time and eases back. */
    edge: () => void
    /** End the hold early ("I'm OK"): it starts easing back now. Not while panic is on. */
    endEdge: () => void
    edgeState: () => EdgeState
    /** An edge was called, by anyone (`byPlugin` when by a plugin). Returns an unsubscribe. */
    onEdge: (fn: (e: { at: number, videoTime: number | null, byPlugin: boolean }) => void) => () => void
    /** The user marked "I came". Returns an unsubscribe. */
    onFinish: (fn: (e: { at: number, videoTime: number | null }) => void) => () => void
    intensity: {
      /** The knob, 0.1–1; from API 11 up to 2 (past 1 it stretches the strokes). */
      get: () => number
      /**
       * Move the knob toward `level` (0.1–1, from API 11 up to 2), a little at a time (about 10%
       * a second up), never past the limit the user set for plugins.
       * Returns where it will stop. The user turning the knob, or panic,
       * stops the move. The user sees a notice saying which plugin did it.
       * During a panic it may only lower the knob (at once, nothing moves
       * then anyway).
       */
      set: (level: number) => number
      /**
       * Put the knob back where it was before this plugin first moved it
       * (since its last restore), even above the plugin limit, since that
       * was the user's own level. Ramps like set(); after a panic it only
       * goes down. Returns where it will stop, or null when this plugin
       * hasn't moved it (or the user has turned it since).
       */
      restore: () => number | null
      /** The most a plugin may set, as the user chose in Settings → Plugins. */
      max: () => number
      /** The knob moved, by anyone. Returns an unsubscribe. */
      onChange: (fn: (level: number) => void) => () => void
    }
  }
  /** Music: its beats, and a script that follows them (API 4). */
  music: {
    /** Live Music grid of an audible browser page. Requires session. No audio or page identity. */
    browserBeat?: () => { state: 'select-music' | 'quiet' | 'listening' | 'locked', beats: number, bpm: number, energy?: number, confidence?: number }
    /**
     * Hits in the sound of the plugin's own web pages (its `webview.create`
     * views), as they are heard: a metronome's clicks, a drum (API 17). `at`
     * is on performance.now()'s clock, ms; `strength` how far the hit stood
     * out over the running threshold (1 is just over it). While a listener is
     * on, playhound listens to the plugin's audible page whenever no video
     * plays, whatever the Motion source; the page still plays on the
     * speakers. Onsets closer than 120 ms are one. Nothing comes during
     * panic. Requires web. Returns an unsubscribe.
     */
    pageHits?: (fn: (hit: { at: number, strength: number }) => void) => () => void
    /**
     * Whether one of the plugin's pages is being listened to (API 17):
     * 'hearing', 'quiet' (none of its pages makes sound), 'video' (a video is
     * playing, which takes the listening), 'panic'. Requires web.
     */
    pageState?: () => 'hearing' | 'quiet' | 'video' | 'panic'
    /**
     * Find the beats in a song, or in a library video's soundtrack (`video`:
     * its id, permission `library`). Slow the first time (a few seconds a
     * minute of music), kept after. `onProgress` gets 0–1. Null when there
     * is no sound to read or it can't be decoded.
     */
    analyse: (source: Blob | { video: string }, opts?: { onProgress?: (f: number) => void }) => Promise<MusicAnalysis | null>
    /**
     * A script for the music, as playhound's own "Make a script from the
     * music" makes it: `at` ms, `pos` 0–100, within the user's speed ceiling.
     */
    script: (analysis: MusicAnalysis, opts?: MusicScriptOptions) => { at: number, pos: number }[]
    /**
     * The same script, with the strokes it is made of: each bottom, top and
     * the beat it is on (API 5), so cuts can land exactly on them.
     */
    plan: (analysis: MusicAnalysis, opts?: MusicScriptOptions) => { actions: { at: number, pos: number }[], strokes: MusicStroke[] }
  }
  /** Getting files out (API 4). */
  files: {
    /**
     * Save a file where the user picks: the save dialog, a download in a
     * browser without one, Android's Save as screen in the Android app.
     * Call it from a click.
     * Resolves false if the user cancelled.
     */
    save: (name: string, data: Blob | string | Uint8Array, opts?: { mime?: string }) => Promise<boolean>
  }
  /** Commands in the palette, with optional shortcuts. */
  commands: {
    /** Add (or replace, by id) a command. False if its shortcut is taken: the command is then added without one. */
    register: (def: CommandDef) => boolean
    unregister: (id: string) => void
    /**
     * Whether a shortcut could be had: a key a plugin may use that neither
     * playhound nor another plugin has. One of this plugin's own commands
     * holding it counts as free.
     */
    keyFree: (kbd: string) => boolean
  }
  /** Real web pages inside playhound. */
  webview: {
    /** False outside the desktop app: there, create() throws. */
    readonly available: boolean
    /**
     * A new web view, hidden until attached. Pages run in a browsing session
     * of their own (cookies and logins kept, apart from playhound's) and can't
     * reach playhound. At most 4 are open at once, across all plugins; past
     * that, and outside the desktop app, this throws.
     */
    create: (opts?: WebViewOptions) => WebViewHandle
  }
  /** A blob: URL for a file from the plugin's zip, or null. */
  asset: (path: string) => string | null
  log: (...args: unknown[]) => void
}

export type Activate = (ctx: PluginContext) => void | (() => void) | { deactivate: () => void } | Promise<void | (() => void) | { deactivate: () => void }>
