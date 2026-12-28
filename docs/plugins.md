# Writing a playhound plugin

A plugin is a `.zip` with a `manifest.json` and one ES module. Users install
it from **Settings → Plugins**: from a GitHub repository they follow (the
plugin store), or from a file. Once it's switched on, playhound imports the
module and calls its default export with a context object, the plugin API.

**There is no sandbox.** A plugin runs inside playhound with the same access
playhound has, including the device. The install screen says so, and users
are told to install only plugins they trust. Write accordingly: never move the
device unless the user asked for it, and stop when they panic.

A plugin lists the [permissions](#permissions) it needs, and the install
screen shows them in plain words. The API holds the plugin to its list: a
call outside it throws. That is about being upfront with the user, not a
sandbox.

For complete, real plugins, see the official ones:
[playmate](https://github.com/whatmekota/playmate) (panels, settings, motion,
the network), [ph2gether](https://github.com/whatmekota/ph2gether) (sync,
fingerprints, commands, WebRTC) and
[phbrowser](https://github.com/whatmekota/phbrowser) (a stage page with a web
view). All three are TypeScript bundled with esbuild into one module.

## The zip

```text
manifest.json
index.js        (the module named by "main")
…               (anything else: images, sounds; reach them with ctx.asset)
```

A single folder wrapping all of this is fine; it's taken off.

```json
{
  "id": "my-plugin",
  "name": "My plugin",
  "version": "1.0.0",
  "description": "One line about what it does.",
  "author": "you",
  "main": "index.js",
  "api": 3,
  "permissions": ["player", "device"]
}
```

- `id`: lower-case letters, digits and dashes. It's the plugin's identity:
  installing a zip with the same id updates the installed plugin and keeps its
  settings.
- `main` must be **one self-contained ES module**. It's imported from a
  `blob:` URL, so relative imports don't resolve. Bundle everything into it
  (esbuild, rollup, vite in library mode).
- `api`: the plugin API the plugin is written for, a whole number. Without it,
  1. This playhound speaks 18 (`ctx.api`); a plugin that needs a newer one is refused, with
     a message saying to update playhound. Plugins written for older ones run
     as they did. API 3 added [playing in another app](#playing-in-another-app),
     [sockets](#sockets), [serving on the network](#serving-on-the-network),
     [library sources](#library-sources) and [session control](#session-control),
     plus a few smaller things marked _(3)_ below. API 4 added
     [the picture, media and music](#the-picture-media-and-music), marked _(4)_,
     and API 5 [a song's shape and a video's strokes](#a-songs-shape-and-a-videos-strokes),
     marked _(5)_. The extra axes are [API 13](#api-13), marked _(13)_.
- `permissions`: what the plugin needs (below). Unknown names are refused.
- The store's own fields (an icon, screenshots, a category and so on) are
  optional; see [The store listing](#the-store-listing).

## Permissions

Without a `permissions` list, an API 1 plugin keeps full access to what
there was before permissions existed (the first nine below), and Settings →
Plugins labels it **Full access (older plugin)**. With a list (or with
`"api": 2` or more, which means "I list what I need"), the plugin gets only
what it lists; asking for nothing is fine. The API 3 permissions always have
to be listed, by older plugins too, and so do the later ones (`heart`, `filesystem`, `process-exec`).

| Permission       | Shown to the user as                                                                      | Opens                                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `device`         | Move your device, and reshape scripts on their way to it                                  | `motion.take` (the stroke and, _(13)_, the extra axes), `motion.direct`, `motion.filter`                                                                                                |
| `scripts`        | Read the loaded scripts and load its own                                                  | `scripts.*`                                                                                                                                                                             |
| `player`         | See what is playing, where, the picture, and your edges and intensity                     | `player.state / onChange / script / frame / clock / picture / onPicture / video`, `playback.onEnded`, `session.edgeState / onEdge / onFinish`, `session.intensity.get / max / onChange` |
| `playback`       | Play, pause, seek and change the speed of videos                                          | `playback.play / pause / resume / playFingerprint / next / previous`, `player.seek / setRate`                                                                                           |
| `library`        | Read your library: videos, their scripts, stats, playlists and clips                      | `library.list / analyse / onChange / fingerprint / info / media / thumbnail / scripts / open / strokes / clips / clipLists / onClipsChange / menu / rescan`, `music.analyse({ video })` |
| `library-edit`   | Change your videos' tags, source links and creators                                       | `library.tag`, `library.setSource`, `library.setCreator`                                                                                                                                |
| `network`        | Connect to servers through playhound                                                      | `net.fetch`                                                                                                                                                                             |
| `stage`          | Show its own page, draw over the video and change how the picture looks                   | `ui.page / openPage / showStage / overlay`, `player.effects`                                                                                                                            |
| `web`            | Open web pages inside playhound                                                           | `webview.create`, _(17)_ `music.pageHits / pageState`                                                                                                                                   |
| `external`       | Follow a video playing in another app, such as a VR headset, and move your device with it | `playback.external`                                                                                                                                                                     |
| `session`        | Call edges, change the intensity and know when you finish                                 | `session.edge / endEdge / intensity.set / restore`, and what `player` reads of the session                                                                                              |
| `library-source` | Add videos to your library from another app                                               | `library.provide`                                                                                                                                                                       |
| `socket`         | Connect to apps and devices on your network                                               | `net.socket`                                                                                                                                                                            |
| `serve`          | Share your library with devices on your network                                           | `http.serve / url / urls / rootAliases / stop`, `library.mediaUrl / scriptUrl` (these two need `library` as well)                                                                       |
| `heart`          | Read your heart rate, and supply it from another app or device                            | _(6)_ `heart.reading / onReading / provide`                                                                                                                                             |
| `filesystem`     | Read, change, move and delete files in your library folders                               | _(20)_ `fs.*`, `library.pathOf`                                                                                                                                                         |
| `process-exec`   | Run programs you pick on this computer, which can do anything you can                     | _(20)_ `process.*`, `library.pathOf`                                                                                                                                                    |

Everything else needs none: settings, storage, the panel, commands, styles,
toasts, `ui.stage / onStageChange / theme / onThemeChange`, `motion.readout`,
`safety.*`, `webview.available`, `net.socketAvailable`, `http.available /
url`, _(4)_ `music.analyse` of a file the plugin has, `music.script`, _(5)_ `music.plan`,
`files.save`, `asset`, `log`, _(6)_ `ui.status`, and `motion.axes` with `player` or `device`, _(7)_ `achievements.*`, and `motion.output / onAxis` with `player` or `device`, _(14)_ `motion.rest` with `player` or `device`, _(15)_ `ui.floating / openFloating / closeFloating / floatingOpen / onFloatingChange`. A call outside the list throws an `Error` naming the
permission to add.

A first install always shows the list and waits for the user to agree. An
update shows it again only if it asks for something the installed version
didn't have, with the new ones marked.

## The module

```js
export default function activate(ctx) {
  ctx.ui.settings([
    { type: 'heading', label: 'Basics' },
    { key: 'greeting', type: 'text', label: 'Greeting', default: 'hi' },
  ])
  ctx.ui.panel({
    title: 'My plugin',
    mount(el) {
      el.textContent = ctx.settings.get('greeting')
      return () => {} // cleanup when the panel closes
    },
  })
  // A whole page on the main stage, if a drawer panel is too small
  ctx.ui.page({
    title: 'My plugin',
    mount(el) {
      el.textContent = 'Hello from the stage'
    },
  })
  return () => {
    // undo anything not created through ctx (ctx's own listeners, styles and
    // the motion generator are cleaned up for you)
  }
}
```

`activate` may be async. It may return a function, or `{ deactivate }`, that
runs when the plugin is switched off, updated or removed.

The full contract, with comments, is in
[`src/plugins/types.ts`](../src/plugins/types.ts). In short:

| `ctx.…`                                                                            | What it gives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api` _(18)_                                                                       | the plugin API the app speaks, a number; absent before API 18. See [API 18](#api-18)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `manifest`                                                                         | the plugin's own manifest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `settings.get / all / set / onChange`                                              | its settings, as the user set them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `storage.get / set / del`                                                          | a persistent key/value store for its own data (structured clones: objects, ArrayBuffers, Blobs, Files; see [Also in API 7](#also-in-api-7))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ui.settings(fields)`                                                              | the form shown under the plugin in Settings → Plugins. Field types: `text`, `password`, `textarea`, `number`, `slider`, `switch`, `select` (fixed or fetched options, optionally free text), _(6)_ `button` (_(18)_ with `confirm`, it asks before it runs), _(7)_ `file`, _(18)_ `color`, and `heading`, which starts a section that folds away. Any field can have `when(values)` to show it only sometimes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ui.panel({ title, icon, mount })`                                                 | its panel: its own button on the right-hand rail and a drawer titled with its name. `icon` is an inline SVG in `currentColor` (about 16×16); without one a generic icon is used. `mount` gets a plain element; you build its DOM yourself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ui.page({ title, icon, mount })`                                                  | its page on the main stage, where the player, the library and the media wall show, with its own button in the left nav. Same shape as a panel; `mount` gets an element filling the stage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ui.openPage / stage / showStage`                                                  | put its page on the stage; what the stage shows (`'player'`, `'library'`, `'wall'`, `'eroscripts'`…, or `'plugin:<id>'`); switch the stage to any of those                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ui.onStageChange(fn)`                                                             | know when the stage switches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ui.style(css)`                                                                    | CSS for that DOM, removed when the plugin is switched off. Each call adds a stylesheet (it doesn't replace the one before). playhound's own utility classes aren't for plugins; its CSS variables and, _(18)_, the `ph-` class kit are: see [Looking like playhound](#looking-like-playhound).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ui.toast / openPanel / openSettings`                                              | small notices, and links into playhound's own UI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ui.overlay({ mount, interactive })`                                               | a layer over the video, on the full-size player and in fullscreen. Click-through unless `interactive`; to take clicks on a button only, leave it off and give the button `pointer-events: auto`. Not on the mini player (too small, and its controls are there) nor in the pop-out (another window your styles don't reach): `mount` runs again when the full player comes back. _(3)_ The player's bars cover `var(--ph-controls-top)` and `var(--ph-controls-bottom)` of the picture right now (0px when hidden); `bottom: calc(var(--ph-controls-bottom) + 12px)` keeps clear. The player's root (`el.closest('[data-ph-controls]')`) says `shown` or `hidden`. To sit over the picture itself rather than the whole player (a portrait video is pillarboxed), use `var(--ph-picture-left)`, `-top`, `-width` and `-height`, or `player.picture()` / `player.onPicture(fn)`, which give the same rectangle in px with the player's size. |
| `ui.floating({ title, icon, size, aspect, mount })` _(15)_                         | its own floating window, like the emulator: over every view, moved and resized by the user, remembered. Opened and closed by the user from its button after Kerfus (or with `ui.openFloating / closeFloating`); `mount` runs each time it opens. See [API 15](#api-15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ui.page({ …, hideIdleDock })` _(16)_                                              | with `hideIdleDock: true`, the player dock stays out of the way on the page while nothing plays there. See [API 16](#api-16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `commands.register({ id, title, hint, icon, kbd, pressed, run }) / unregister(id)` | a command in the palette (Ctrl K), under the plugin's name, and in the shortcuts sheet if it has a key. `kbd` is a letter, digit or F1–F12 with any of Ctrl, Alt, Shift (`"Shift+K"`, `"Alt+2"`). A key playhound (on the keys the user set), the browser or another plugin uses is refused: `register` returns false, logs why, and adds the command without one. The user can give a command another key (any key, not only these), or none, in Settings → Keyboard: that beats `kbd`, and a command they took the key from is registered without one (`register` returns false). If the user later puts one of playhound's actions on a command's key, the command loses it. The user can also put it on the player as a button; `pressed` _(11)_ lights an on/off one.                                                                                                                                                                  |
| `player.state / onChange / script / frame`                                         | what's playing (with its speed, `rate`, and _(3)_ the picture's own `width` and `height` in pixels, so a portrait video is `height > width`; 0 before it loads and for sound alone); what the loaded script is doing now and next; the current picture as a small JPEG                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `player.clock / seek / setRate`                                                    | the playback position in seconds, read off the video when called and steadied (finer than `state().time`, which moves a few times a second); jump; set the speed (the user's own speed setting). What a "watch together" plugin needs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `scripts.current / load / onChange`                                                | copies of the loaded scripts (per axis: `axis` like `L0`, its actions as in a .funscript, `at` ms and `pos` 0–100, and the video they're for); load one for the current video as if from a file (in memory only; it replaces that axis, others stay); know when they change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `motion.filter((pos, { axis, t }) => pos)`                                         | reshape script playback on its way to the device; see [Motion filters](#motion-filters)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `library.list / analyse / onChange / info / media / thumbnail`                     | the user's library: videos with their length, script intensity, stars, playlists, play/finish counts, tags and source link, and _(3)_ `width`, `height` (once read) and `sizeBytes`; `info(id)` also reads its script's own metadata (the thread it came from, its creator), and gives `artist`, who made the video itself, when its info names one (playhound 2.4.1 and newer; absent before, so check); _(3)_ `media(id)` reads the length and picture size from the file when they aren't known yet, and `thumbnail(id)` gives the library's 320×180 JPEG (made from a frame if needed)                                                                                                                                                                                                                                                                                                                                                  |
| `library.tag(id, { add, remove }) / setSource(id, url) / setCreator(id, name)`     | add and remove a video's tags; set the link it came from (a forum thread), which then shows in its info; set who made its script (API 8). Needs `library-edit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `library.fingerprint(id)`                                                          | a stable id for a video's file, the same on any machine whatever it's called: `v1:<size>:<sha-256>` over its size and three 64 KB pieces (start, middle, end). Worked out once and kept.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `playback.play / pause / resume / onEnded`                                         | put on a library video on its own, and know when it ends; _(3)_ `next() / previous()` do what the Next and Previous keys do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `playback.playFingerprint(fp)`                                                     | play the library video with that fingerprint; false if there is none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `motion.take() → { set, hold, release }`                                           | the stroke generator (the Manual source), within the user's speed ceiling. Panic takes it back. `null` during a panic, after a Stop until the user starts again (see [Stop holds](#stop-holds)), and once the plugin is switched off. Letting go restores the user's settings and leaves the generator stopped. _(13)_ `motion.take().axes` drives the extra axes too, and `motion.take({ stroke: false })` drives only them; see [API 13](#api-13).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `motion.readout`                                                                   | what the device is doing: the generator's rate and depth, and the stroke position (a script's, while one plays). _(3)_ `phase`, the generator's stroke phase 0–1 with 0 at the bottom, and `nextStrokeInMs`, until it is next at the bottom (where a beat lands); both null while it isn't stroking. `scriptDriving`: a script plays and drives the stroke, so `motion.take` waits until it stops (the two never fight over one axis). _(7)_ `shape`, the generator's stroke shape, and `latencyMs`, the user's device latency _(13)_ `axes`, the channels a plugin may drive now; see [API 13](#api-13).                                                                                                                                                                                                                                                                                                                                   |
| `safety.panicked / onPanic / onResume`                                             | panic (Esc). Stop everything you're doing; `onResume` when the user lifts it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `net.fetch(url, init)`                                                             | `fetch()`; in the desktop app it's made from the app itself, so local servers without CORS headers answer, and it streams                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `webview.create({ url, zoom })`                                                    | a real web page inside playhound (desktop app only); see [Web pages](#web-pages)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `playback.external({ label, video, … })` _(3)_                                     | follow a video playing in another app (a VR headset); see [Playing in another app](#playing-in-another-app)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `playback.stage(controls)` _(16)_                                                  | the dock's play, previous, next, fullscreen, volume and finish buttons drive the plugin's page while it shows (a slideshow, a viewer). Permissions `external` and `session`. See [API 16](#api-16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `net.socket({ host, port })` _(3)_                                                 | a TCP connection to an app on the local network (desktop app only); see [Sockets](#sockets)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `http.serve / url / stop`, `library.mediaUrl / scriptUrl` _(3)_                    | answer devices on the network from the desktop app's server, and links that stream library videos and scripts; see [Serving on the network](#serving-on-the-network)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `library.provide({ label, videos, scripts })` _(3)_                                | add videos from another app to the library; see [Library sources](#library-sources)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `library.menu(items)` _(19)_                                                       | items of the plugin's own in a library video's menu (right-click, long press, "…"), run with the videos it was opened on. Permission `library`. See [API 19](#api-19)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `library.maxProvided` _(19)_                                                       | how many videos one `library.provide` source can hold, a number (100000); absent before API 19, where it was 20000                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `library.rescan()` _(20)_                                                          | read the library's folders again, after changing files in them. Permission `library`. See [API 20](#api-20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `library.pathOf(id)` _(20)_                                                        | where a library video is on this computer. Permission `filesystem` or `process-exec`. See [API 20](#api-20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fs.*` _(20)_                                                                      | files in the library's folders and the plugin's own: read, write, copy, move, delete; see [API 20](#api-20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `process.*` _(20)_                                                                 | programs the user picked, such as ffmpeg; see [API 20](#api-20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `session.*` _(3)_                                                                  | edges, the intensity knob, finishes; see [Session control](#session-control)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ui.theme / onThemeChange` _(3)_                                                   | the theme's id (also `data-theme` on `<html>`), and a call when it changes, after its CSS variables have the new colours: read them with `getComputedStyle(document.documentElement)` to repaint a canvas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `commands.keyFree(kbd)` _(3)_                                                      | whether a shortcut could be had: not the browser's, not one of playhound's (as the user set them), not one the user gave another plugin's command, not another plugin's. `kbd` in `register` may also be a list (`['Shift+B', 'Alt+B']`): the first free one is taken, and only when none is free is that logged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `player.video()` _(4)_                                                             | the player's own `<video>` element, to draw from (a canvas, a WebGL texture); see [The picture, media and music](#the-picture-media-and-music)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `player.effects({ transform, filter, opacity })` _(4)_                             | change the picture itself: scale, shake, tilt, colour, blur. Needs `stage`; see [The picture, media and music](#the-picture-media-and-music)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `library.scripts(id) / open(id)` _(4)_                                             | a library video's scripts, every axis, as data; a link that plays it in the plugin's own `<video>` or `<audio>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `music.analyse / script` _(4)_                                                     | the beats of a song or a video's soundtrack, and a script that follows them, as playhound's own "Make a script from the music"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `music.plan` _(5)_                                                                 | music.script's script with the strokes it is made of: each bottom, top, and the beat it's on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `music.browserBeat()` _(16)_                                                       | the beat Music mode hears from a web page playing sound: whether it has locked on, the beats so far and the tempo. Permission `session`. See [API 16](#api-16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `music.pageHits(fn) / pageState()` _(17)_                                          | the hits (a metronome's clicks) in the sound of the plugin's own web pages, as they are heard, and whether one of its pages is being heard. Permission `web`. See [API 17](#api-17)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `library.strokes(id)` _(5)_                                                        | a library video's strokes and stroke rate through it, kept until its script changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `library.clips() / clipLists() / onClipsChange(fn)` _(9)_                          | the user's clips (stretches of library videos saved from the A–B loop) and clip lists; see [API 9](#api-9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `files.save(name, data, { mime })` _(4)_                                           | save a file where the user picks: the save dialog, Android's Save as screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `asset(path)`                                                                      | a `blob:` URL for a file from the plugin's zip                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `log(...)`                                                                         | `console.log` with the plugin's name in front                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## Looking like playhound

A plugin builds its own DOM, and playhound gives it three things to make that
DOM look like the rest of the app: the **CSS variables** of the theme, a
**class kit** (API 18), and a few **classes and attributes on `<html>`** that
say how the app is laid out and how much it may animate. Use them and a panel
follows the theme, the user's accent colour, their corners and their
animation setting with no code of your own.

### The variables

These are set on `:root`, so they work anywhere in your CSS. They are stable:
a name here keeps its meaning.

| Group      | Variables                                                                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Surfaces   | `--bg-base` (the window), `--bg-900`, `--bg-850`, `--bg-800`, `--bg-700`, `--bg-600`, darkest to lightest in the dark themes                                                                                       |
| Text       | `--text`, `--text-muted`, `--text-faint`                                                                                                                                                                           |
| Lines      | `--border`, `--border-strong`                                                                                                                                                                                      |
| Accent     | `--accent`, `--accent-strong`, `--accent-light` (accent-coloured text), `--accent-soft` (a tint to put behind it), `--accent-contrast` (text on the accent), `--accent-fill` _(18)_ (a filled button's background) |
| Status     | `--ok`, `--warn`, `--danger`, `--info`                                                                                                                                                                             |
| Corners    | `--radius-xs`, `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-xl`                                                                                                                                          |
| Motion     | `--dur-fast`, `--dur`, `--dur-slow`, `--dur-exit` _(18)_, `--ease-out`, `--ease-in` _(18)_, `--ease-in-out`, `--ease-spring`, and _(18)_ `--motion` and `--shift`                                                  |
| Shadows    | `--shadow-sm`, `--shadow-md`, `--shadow-lg`, `--shadow-pop`                                                                                                                                                        |
| Over video | _(18)_ `--on-video`, `--accent-on-video`: the same in every theme, for what is drawn over the picture                                                                                                              |

Write each with a fallback (`var(--radius-sm, 6px)`, `var(--dur-fast, 120ms)`,
`var(--accent-fill, var(--accent))`), so the plugin also looks right on a
playhound older than the variable.

The accent is the user's own colour when they picked one in Settings →
Appearance, so never assume it is the theme's pink, and put text on it in
`--accent-contrast`, not in white. To draw on a canvas, read the variables
with `getComputedStyle(document.documentElement)` and read them again in
`ctx.ui.onThemeChange(fn)`, which from API 18 also runs when the accent
changes.

### The class kit

From API 18 playhound carries a small stylesheet of classes for a plugin's
own elements. The same classes are what the official plugins use, so a
plugin built from them sits beside the others and beside playhound's own
panels without looking foreign. They are plain classes on plain elements;
there is no JavaScript behind them.

| Class                                         | What it is                                                                                                                                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.ph-btn`                                     | a button, 28 px high. With `.is-primary` (the accent), `.is-ghost` (no border or background until hovered), `.is-danger`; `.is-sm` (24 px); `.is-icon` (square, for one icon); `aria-pressed="true"` for a toggle that is on; `disabled` or `aria-disabled="true"` |
| `.ph-input`, `.ph-textarea`                   | a text field and a text area, full width                                                                                                                                                                                                                           |
| `.ph-switch`                                  | a switch: `<button class="ph-switch" role="switch" aria-checked="true">`, or `<input type="checkbox" class="ph-switch">`                                                                                                                                           |
| `.ph-seg`                                     | a segmented control: a `<div class="ph-seg">` of `<button>`s, the chosen one with `aria-pressed="true"` (or `aria-checked="true"`, or `.is-on`)                                                                                                                    |
| `.ph-card`, `.ph-well`                        | a bordered card, and a quieter filled block inside one. Neither has padding: add your own                                                                                                                                                                          |
| `.ph-pill`, `.ph-dot`, `.ph-note`             | a small label, a status dot and a note with a coloured edge, each coloured by `data-tone`: `ok`, `warn`, `danger`, `info`, `accent`, `busy` (a `busy` dot pulses). No tone is grey                                                                                 |
| `.ph-hint`, `.ph-label`, `.ph-eyebrow`        | small faint help text, a field's label, a small upper-case section title                                                                                                                                                                                           |
| `.ph-kbd`                                     | a key: `<span class="ph-kbd">Ctrl</span>`                                                                                                                                                                                                                          |
| `.ph-link`                                    | a link in the accent colour                                                                                                                                                                                                                                        |
| `.ph-empty`                                   | "nothing here yet": an icon, a line, a hint and a button, centred                                                                                                                                                                                                  |
| `.ph-progress`                                | a bar: `<div class="ph-progress"><i style="width: 40%"></i></div>`. With `.is-busy` and no width it runs by itself until there is a number                                                                                                                         |
| `.ph-spinner`                                 | a 14 px spinner in the text colour                                                                                                                                                                                                                                 |
| `.ph-page`, `.ph-page-head`, `.ph-page-title` | a page on the stage: the column that fills it, the header row (padded as playhound's own views are, less on a phone) and its title                                                                                                                                 |
| `.ph-panel`                                   | a panel in the drawer: a column with a 12 px gap. It has no padding: add your own (12 px sits right)                                                                                                                                                               |
| `.ph-pop-in`, `.ph-fade-in`                   | an entrance, played once when the element appears                                                                                                                                                                                                                  |

A panel made of them:

```js
export default function (ctx) {
  ctx.ui.style(`
    .demo { padding: 12px; }
    .demo-row { display: flex; align-items: center; gap: 8px; }
    .demo-card { padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
  `)
  ctx.ui.panel({
    title: 'Demo',
    mount(el) {
      el.innerHTML = `
        <div class="ph-panel demo">
          <div class="ph-card demo-card">
            <span class="ph-eyebrow">Connection</span>
            <div class="demo-row">
              <span class="ph-dot" data-tone="ok"></span>
              <span>Connected</span>
              <span class="ph-pill" data-tone="accent">beta</span>
            </div>
            <input class="ph-input" placeholder="Room code">
            <span class="ph-hint">Ask your partner for theirs.</span>
          </div>
          <div class="demo-row">
            <button class="ph-btn is-primary">Join</button>
            <button class="ph-btn is-ghost">Leave</button>
            <button class="ph-switch" role="switch" aria-checked="false" aria-label="Follow"></button>
          </div>
          <div class="ph-note" data-tone="warn">Your device moves when they press play.</div>
        </div>`
    },
  })
}
```

Rules that keep the kit safe to build on:

- It only grows. A class never changes what it means, and `--ph-kit` on
  `:root` says which kit the app has (`1` now); a later number has
  everything the earlier ones had.
- Keep your own classes under your own prefix (`demo-` above). Plugin styles
  are global, so a bare `.card` or `.row` will collide with another
  plugin's. Never define a class that starts with `ph-`: those are the
  kit's and playhound's (`ph-compact`, `ph-android`, `ph-video-solo`,
  `ph-solo-keep`, `ph-head-row`, `ph-playing`, `ph-mini`).
- To change how a kit element looks in your plugin, add your own class
  beside it (`class="ph-btn demo-big"`) and style that; don't restyle
  `.ph-btn` itself, which every other plugin shares.
- Range inputs need no class: `<input type="range">` is styled by playhound
  already. Set `--pct` on it (`style="--pct: 40%"`) to fill the track up to
  the thumb.

**On a playhound older than API 18** the classes don't exist. A plugin that
wants to keep its `minPlayhound` carries its own copy of the kit and adds it
only where the app has none:

```js
import { KIT_CSS, KIT_VERSION } from './kit' // the text of playhound's src/styles/plugin-kit.css, without its `:root { --ph-kit: 1 }` line

const host = Number(getComputedStyle(document.documentElement).getPropertyValue('--ph-kit'))
ctx.ui.style((host >= KIT_VERSION ? '' : KIT_CSS) + OWN_CSS)
```

Do it in one `ui.style` call, the kit first: each call adds a stylesheet
after the ones before it, so your own rules then win over the kit's where
they overlap. Every rule in the kit has a fallback for each variable, so the
copy also works on apps that lack some of them. Keep `"api"` and
`"minPlayhound"` in the manifest as they were; raising `api` to 18 would
stop older apps installing the plugin at all.

### What `<html>` tells you

| On `<html>`                                                     | Meaning                                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `data-theme="dark"` (`light`, `catppuccin`, `dracula`…)         | the theme; the same name `ctx.ui.theme()` gives. Style a theme apart with `[data-theme='light'] .demo-x { … }`, though the variables usually make that unnecessary |
| `class="ph-compact"`                                            | the phone layout (a narrow window, or the Android app): little width, and usually no hover. `.ph-compact .demo-row { flex-wrap: wrap }`                            |
| `class="ph-android"`                                            | the Android app                                                                                                                                                    |
| `data-accent` _(18)_                                            | the user picked an accent colour of their own (the variables already carry it)                                                                                     |
| `data-radius="sharp"` / `"round"` _(18)_                        | the user's corners (the `--radius-*` variables already carry it)                                                                                                   |
| `data-motion="system"` / `"full"` / `"subtle"` / `"off"` _(18)_ | how much may animate, from Settings → Appearance                                                                                                                   |

### Motion

- Animate `transform` and `opacity`, with the variables: `transition:
opacity var(--dur-fast, 120ms) var(--ease-out, ease-out)`. Then the
  animation setting reaches your plugin by itself: **Subtle** makes every
  `--dur*` shorter and sets `--shift` to 0, so write a distance as
  `calc(6px * var(--shift, 1))` and it becomes a plain fade.
- **Off**, and the system's "reduce motion" while the setting is System, cut
  every animation and transition on the page to nothing, yours included.
  You don't need a `prefers-reduced-motion` rule of your own. What still
  runs: `.ph-spinner`, the bar in `.ph-progress`, and anything inside an
  element with the class `keep-motion` (for something that only makes sense
  moving, like a spinner of your own).
- That covers CSS. Motion you drive from JavaScript (a canvas, the Web
  Animations API, a value you ease per frame) you have to stop yourself:
  check `document.documentElement.dataset.motion === 'off'`, or
  `matchMedia('(prefers-reduced-motion: reduce)').matches` when it is
  `system` or absent.
- playhound's keyframes are there to use by name: `ph-fade-in`, `ph-rise`,
  `ph-scale-in`, `ph-spin`, `ph-shimmer`, `ph-pulse-dot`, `ph-eq`; and the
  class `skeleton` is a shimmering placeholder block (give it a size and a
  radius).
- Nothing should keep animating while it can't be seen: stop loops in the
  function `mount` returns, and don't animate over a playing video unless
  the user just did something.

### Panels and pages

- A **panel** is a column as wide as the drawer. If what you build is taller
  than the drawer, the drawer scrolls it (from the release with API 18;
  before that it was cut off, so a plugin for older apps should scroll its
  own root: `flex: 1; min-height: 0; overflow-y: auto`, which stays right on
  the new ones too).
- A **page** fills the stage and does not scroll: give your root
  `class="ph-page"` and put `overflow-y: auto` on the part that should.
- If `mount` throws, the user sees what it said, with **Try again** (which
  calls `mount` again on an empty element) and a link to the plugin in
  Settings. Throw an `Error` with a sentence a user can read.

## Stop holds

When the user stops the motion, plugins stay stopped. That is the Stop button
(in the Motion panel, on a gamepad, on the phone remote or stopping a mood), a
rule's cool-down, sending the device to rest and the idle stop. From then on
`motion.take()` and `motion.direct()` return `null`, and a control you held is
released (`active` is false, a pending move resolves `'released'`). Asking
again doesn't change it. It lasts until the user presses Start (in the panel,
on the gamepad or the phone), starts a mood, or presses Allow in the Motion
panel.

Panic and the app lock refuse plugins the same way while they last. Resuming
from a panic puts the hold back as it was before it. Unlocking the app leaves
plugins held only if the lock cut one off (it had the stroke or an extra
axis), or if they were held already; otherwise they are free, as after a start
without a lock. The latency test holds plugins only while it runs: a control
you held is released, and afterwards the hold is as it was before the test.

When `motion.take()` or `motion.direct()` is refused while a click or key of
the user's is being handled, playhound asks them there and then: **Allow** or
**Not now**. So call it straight from your handler, not after an `await` or a
timer. Allow starts nothing: ask for the stroke again afterwards.

**Stop** and the plugin's name, in the Motion panel, stops one plugin: that plugin gets `null`
until the user presses Allow for it, or switches it on again in Plugins
(removing it forgets it too). A plugin that has been switched off gets `null`
too. Nothing tells you when a stop lifts, so call `take()` or `direct()` when
you have something to do and check what comes back.

The [extra axes](#api-13) are held the same way. This is about what a plugin
moves itself: a script on a playing video still moves the device, and panic is
what stops everything.

## Motion filters

`ctx.motion.filter(fn)` runs every script position through `fn` before it
goes to the device: `pos` and the result are 0–1, `axis` is the TCode channel
(`L0` stroke, `R0` twist, `V0` vibrate…) and `t` the time in the script, ms.

- One filter per plugin; setting another replaces it. Filters of several
  plugins chain in the order the plugins are listed. It's removed when the
  plugin is switched off, or by calling what `filter` returned.
- It runs every frame for every axis, so keep it quick and free of side
  effects. One that throws or returns something that isn't a number is
  taken out at once (the console says so).
- The user stays in charge: the intensity knob, edges and each axis's range
  apply after your filter, and it can't make the device move faster than the
  script itself does at that point or than the speed ceiling, whichever is
  more.
- Streamed devices (serial OSR/SR6, Intiface strokers, a toy following the
  script's position) get it every frame. **The Handy** plays the script's
  points itself (whichever of its modes), so for it the filter runs over every
  point of the stroke script when the filter is set, and again when the
  script changes. A filter whose output drifts over time reaches the Handy
  only when you set it again; under Whole script each set uploads the script
  again, so don't do that every second. An **Autoblow** VacuGlide or VacuPump
  follows the filtered stroke's pace, not its single strokes.

## Web pages

`ctx.webview.create()` puts a real web page inside playhound: any site,
including the many that refuse to be shown in an `<iframe>`. It needs the
`web` permission and the **desktop app**. In a browser `ctx.webview.available`
is `false` and `create()` throws `Web pages need the playhound desktop app`;
check `available` first and say so in your page.

```js
export default function activate(ctx) {
  ctx.ui.page({
    title: 'Web',
    mount(el) {
      if (!ctx.webview.available) {
        el.textContent = 'This needs the playhound desktop app.'
        return
      }
      const box = document.createElement('div')
      box.style.cssText = 'flex: 1; min-height: 0'
      el.append(box)
      const view = ctx.webview.create({ url: 'https://example.com' })
      view.attach(box)
      view.onState(s => ctx.log(s.loading ? 'loading…' : s.title, s.url))
      return () => view.destroy()
    },
  })
}
```

- The page isn't part of your DOM. The desktop app draws it over
  playhound's window, where the element you `attach()` it to is, and keeps it
  there as the element moves or resizes, and when the user changes the
  interface size. It shows only while that element is in the document and
  visible: when your stage page leaves the stage, it hides. Destroy the view
  in your cleanup, as above, unless you want the page kept loaded for next
  time (attach it again then). Views are destroyed for you when the plugin
  is switched off.
- Nothing can be drawn over it, not even by you. playhound hides it while
  any of its own layers would be under it (a dialog, the command palette, a
  menu, a toast, the drop cover), and always on panic, when its sound is
  also muted and its videos paused. Keep your own menus and popups beside
  it, or `attach(null)` while they're open.
- `navigate(url)` takes http and https addresses only; anything else throws.
  `back / forward / reload / stop / setZoom` do what they say.
  `onState(fn)` gets `{ url, title, loading, canGoBack, canGoForward, error,
media, audible, fullscreen, focused, shown }` whenever any of it changes.
- At most 4 views are open at once, across all plugins; `create()` throws
  past that.
- What pages may do: links meant for a new tab or window open in the same
  view (pop-unders are dropped; nothing goes to the system browser). Pages
  get no permissions except full screen and the clipboard: no camera,
  microphone, location, notifications or devices. A video in full screen
  takes the whole window until it leaves. Downloads ask where to save.
- Esc and \` pressed inside a page panic, as everywhere in playhound, and
  Ctrl K (⌘ K) opens the palette.
- Pages run in a browsing session of their own (`persist:browsing`): cookies
  and logins are kept between runs, shared by all plugins' views, and kept
  apart from playhound's own. Sites see a plain Chrome; requests go through
  the proxy set in Settings → Network, like the rest of the app.

**What the permission means for the user.** The pages themselves are
sandboxed: no Node, no preload, no way to send anything to playhound or read
its data. But which page shows is the plugin's choice, and it shows inside
playhound's window: a plugin could put up a site made to look like a login
page or like playhound itself. The install screen says it plainly ("Open web
pages inside playhound"). Show the address of whatever you load, as a
browser would, so the user always knows where they are.

## Playing in another app

`ctx.playback.external()` (permission `external`) is for a video that plays
somewhere else, a VR headset in HereSphere or DeoVR, while playhound drives
the device. You say which video it is and keep telling playhound where the
other app is; playhound plays that video's scripts to that clock on every
device, exactly as for a video playing here: latency calibration, the
per-video offset and tweaks, the intensity knob, edges, the Handy (resynced
to the other app's time), recording and stats. The player shows **Playing
in HereSphere** with the timeline following, and a **Stop following** button.

```js
const ext = await ctx.playback.external({
  label: 'HereSphere',
  video: id, // a library id, or fingerprint: '…', or title + scripts for one that isn't in the library
  onCommand: cmd => sendToHeadset(cmd), // optional: playhound's play / pause / seek / speed, passed on
})
if (ext) {
  onHeadsetTime(({ time, playing, rate }) => ext.update({ time, playing, rate }))
  ext.onEnd(reason => ctx.log('stopped following:', reason))
}
```

- Send `update()` whenever the other app reports, a few times a second.
  Late and uneven reports are fine: playhound runs its own clock between them
  and bends its speed (never more than 10%, never backwards) to stay with
  them. A report far off is taken as a seek.
- If nothing arrives for about 2.5 s while playing, the device stops until
  something does: a headset that sleeps or a dropped connection never leaves
  the device going.
- Panic stops the device at once, whatever the other app is doing, and it
  stays stopped until the user lifts the panic. `onCommand` gets a `pause`
  then, if you passed one, but don't count on the headset obeying.
- Without `onCommand`, playhound's play, pause and seek do nothing while it
  follows; the user uses the other app's.
- Playing anything else in playhound ends it (`onEnd('replaced')`), as does
  the user's **Stop following** (`'stopped'`), your `end()` (`'ended'`) and
  switching the plugin off.

## Sockets

`ctx.net.socket({ host, port })` (permission `socket`, desktop app only) opens
a TCP connection from the desktop app, the way HereSphere's and DeoVR's
timestamp servers (port 23554) are reached. It resolves once connected.

- Only this computer and the local network: `localhost`, a private address
  (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`, link-local, and the IPv6
  equivalents), or a `.local` name, which is looked up and refused if any
  address it gives is outside. Anything else rejects saying why.
- `send(string | Uint8Array)`, `onData(bytes => …)` (bytes as they arrive,
  not split into messages: framing is the protocol's job; data that came
  before you listened is kept for the first `onData`), `onClose(error => …)`,
  `close()`. At most 16 are open at once; they close when the plugin is
  switched off.
- In a browser `ctx.net.socketAvailable` is `false` and `socket()` rejects
  with `Network connections need the playhound desktop app`.

## Serving on the network

For a headset that browses the library (an XTP-style setup), a plugin can
answer requests on the desktop app's LAN server (permission `serve`, desktop
app only):

```js
const base = await ctx.http.serve(async (req) => {
  if (req.path === '/library.json') {
    const videos = await ctx.library.list()
    return { json: await Promise.all(videos.map(async v => ({
      title: v.title,
      video: await ctx.library.mediaUrl(v.id),
      script: await ctx.library.scriptUrl(v.id),
    }))) }
  }
  // Nothing returned: 404.
})
// base: http://192.168.1.10:6969/plugins/<id>/
```

- The handler gets `{ method, path, query, headers, body, remote, text(),
json() }`, `path` being what follows `/plugins/<id>`, still percent-encoded
  (decode each part before matching names). It answers `{ json }`
  or `{ status, headers, body }` (a string, `Uint8Array` or `Blob`).
- Only the plugin's own prefix reaches it, and only while it is switched on.
- `library.mediaUrl(id)` and `library.scriptUrl(id, axis)` (these need
  `library` too) are links that stream one library video (with Range, so
  seeking works) or one axis of its scripts as a `.funscript` of its own.
  Each is an unguessable address that stops working when the plugin is
  switched off. Nothing else from disk can be reached: the app streams the
  files it already has open, it doesn't serve paths.
- `serve(handler, { rootAliases: ['deovr', 'heresphere'] })` also takes the
  short root paths headsets ask for by themselves, so the user types only
  `http://<pc>:6969/deovr`; the request reaches the handler as `/deovr…`.
  The first plugin to claim one keeps it while it serves; `rootAliases()`
  says which you got.
- `url()` uses this computer's first LAN address; `urls()` lists every
  address it has (one per adapter, a VPN's or a virtual machine's too), and
  the request's `Host` header says which one a device actually used. In the packaged app the
  server is the one on port 6969 that the phone remote uses; running from
  source (`pnpm app`) it is port 6970.
- In a browser `ctx.http.available` is `false` and `serve()` rejects.

## Library sources

`ctx.library.provide()` (permission `library-source`) adds videos from
another app (Stash, a media server) to the library:

```js
const stash = await ctx.library.provide({
  label: 'Stash',
  async videos() {
    const scenes = await fetchScenes()
    return scenes.map(s => ({
      id: s.id,
      title: s.title,
      url: `${server}/scene/${s.id}/stream`,
      headers: { ApiKey: key }, // optional: the stream then goes through playhound's local proxy
      scripts: s.interactive ? [{ url: `${server}/scene/${s.id}/funscript` }] : [],
      tags: s.tags.map(t => t.name),
      chapters: s.scene_markers.map(m => ({ name: m.title, start: m.seconds })),
      thumbnail: s.paths.screenshot,
      duration: s.files[0]?.duration,
      sourceUrl: `${server}/scenes/${s.id}`,
    }))
  },
})
// later: await stash.refresh()
```

- They show in the library with the source's name as a badge, and under it
  in the folder picker, so the user can look at one source. They search,
  sort, star, queue and go in playlists like the rest, and play through the
  player like streams do (scripts are fetched when one first plays, with
  `headers` if given; chapters show as the script's chapters).
- `id` must stay the same for the same video: stars, stats and tweaks are
  kept by it.
- A video whose scripts aren't at a URL can say `hasScript: true`, and the
  source's `scripts(id)` gives them when it plays (`[{ axis, actions }]`).
- Videos that can't be used (no title, a `url` that isn't http(s)…) are left
  out; `problems` says why. `refresh()` replaces the list; `remove()` takes it
  out, as switching the plugin off does (and its videos leave the queue).
- `thumbnail` must load without headers (or be a `data:` image). No preview
  strips or fingerprints for these: there is no file.
- One source holds up to 100,000 videos (20,000 before playhound 2.5.1);
  the rest are left out, and `problems` says so. `ctx.library.maxProvided`
  is the limit of the app the plugin runs in ([API 19](#api-19)).

## Session control

`ctx.session` is for a partner's controls (permission `session`):

- `edge()` calls an edge, as E does; the user sees which plugin did.
  `endEdge()` ends the hold early ("I'm OK"), not while panic is on.
- `intensity.set(level)` moves the knob toward `level` (0.1–1, _(11)_ up to 2) a little at a
  time (10% a second up, quicker down), never past the limit the user set in
  **Settings → Plugins** ("Plugins may set intensity up to", 80% unless they
  change it), and returns where it will stop. The user is told, and turning
  the knob themselves, or panic, stops the move where it is. During a panic
  it can only lower the knob (at once: nothing moves then anyway).
- `intensity.restore()` puts the knob back where it was before this plugin
  first moved it, even above the plugin limit, since that was the user's own
  level; for handing control back. It returns null, and does nothing, if the
  user has turned the knob since.
- Heart-rate steering (Device → Heart rate → Steer intensity) gives way to a
  plugin: from your `set()` until your `restore()` (or the user turning the
  knob) it leaves the knob alone, then carries on from where you left it.
- Reading needs only `player` (or `session`): `edgeState()` gives `{ phase:
'idle' | 'falling' | 'holding' | 'rebuilding', remainingSec, holdBack,
effective, enabled }`, `effective` being what actually comes through, the knob
  times what the edge leaves, and _(10)_ `enabled` whether edges are on at all; `onEdge(fn)` hears every edge, `byPlugin`
  marking those a plugin called; `onFinish(fn)` hears the user mark "I
  came"; `intensity.get / max / onChange`.

Panic always wins and stays on this computer: no plugin can lift it.
`safety.onResume(fn)` says when the user lifted it; nothing restarts by
itself, so take control again if you need it.

## The picture, media and music

API 4 (playhound 2.2.3) lets a plugin work with the picture and with media
of its own. Write `"api": 4` and `"minPlayhound": "2.2.3"` in the manifest.

**Effects on the picture.** `player.effects({ transform, filter, opacity })`
(permission `stage`) puts CSS on whatever shows the picture: the video, the
pop-out's mirror and the VR view, around the picture's centre. It is cheap
enough to call every animation frame; `null` clears it. Each plugin has one
set; several plugins' effects stack (transforms and filters one after
another, opacities multiplied). They are cleared when the plugin is switched
off. For what CSS can't do, draw in an [overlay](#the-module) from
`player.video()`: the player's own `<video>` element (permission `player`),
as a canvas `drawImage` source or a WebGL texture. It is a new element for
every video, so ask again after `player.onChange`, and never play, pause or
seek it yourself: that goes through `playback` and `player.seek`. A
stream from a server that sends no CORS headers can be shown but not read:
drawing it taints a canvas, so catch that and skip the effect for that video.
Effects apply wherever the picture shows, the corner player and the pop-out
included; an overlay is mounted on the full-size player only.

```js
// A zoom punch on every stroke, easing out over 150 ms
const hitAt = -1
function frame(now) {
  const k = Math.max(0, 1 - (now - hitAt) / 150)
  ctx.player.effects(k > 0 ? { transform: `scale(${1 + 0.04 * k})` } : null)
  requestAnimationFrame(frame)
}
```

**A library video in your own player.** `library.open(id)` (permission
`library`) gives `{ url, kind, close }`: set `url` as the `src` of your own
`<video>` or `<audio>`, on any platform. `kind` is `'hls'` for a provided
video that streams as a playlist (play it with hls.js, or skip it). Close
what you no longer need; whatever is still open is closed when the plugin is
switched off. `library.scripts(id)` reads every script paired with the video,
every axis and alternate take, as `{ axis, label, name, actions, alt }` with
positions 0–100. To move the device while your own player plays, follow it
with [`playback.external`](#playing-in-another-app), handing over the
scripts and feeding it your player's clock.

**Music.** `music.analyse(file)` finds the beats in a song (a `File` or
`Blob`, say from an `<input type="file">`), and `music.analyse({ video: id })`
in a library video's soundtrack (permission `library`). It returns the tempo
(`bpm`), the beat times, and per beat its loudness (`energy`, dBFS),
brightness (`centroid`), onset `strength` and place in the bar (`barPos`, 0 is
the downbeat), with the stretches that have no rhythm (`gaps`). The first
time is slow, a few seconds a minute of music (`onProgress` gets 0–1); it is
kept after. `music.script(analysis, opts)` turns it into a script as
playhound's own **Make a script from the music** does, within the user's
speed ceiling; any option left out is the user's own music motion setting.

**Saving.** `files.save(name, data, { mime })` saves a `Blob`, a string or
bytes where the user picks: the save dialog in the desktop app, a download in
a browser without one, Android's Save as screen in the Android app (the share
sheet on a phone without one). Call it from a click, since the dialog needs
one; it resolves `false` if the user cancelled.

## A song's shape and a video's strokes

API 5 (playhound 2.2.4) tells a plugin more about the music and about
library videos' motion, for plugins that cut or change things with them.
Write `"api": 5` and `"minPlayhound": "2.2.4"`.

**Sections.** `music.analyse` also returns `sections`: the song as
`{ start, end, kind, level, beat }` in order, covering all of it. `kind` is
`intro`, `build`, `drop`, `breakdown`, `verse` or `outro`; `level` is how
loud it is against the rest of the song (0–1), and `beat` the index of its
first beat. Sections are made of four-bar phrases, so a drop starts on the
downbeat where it lands. A song too even to tell apart is one `verse`.
`barConfidence` says per beat how sure `barPos` is (0–1): where it is low,
don't lean on downbeats, cut on beats instead.

**The strokes behind a music script.** `music.plan(analysis, opts)` takes
the same options as `music.script` and returns `{ actions, strokes }`:
`actions` is the same script, and each stroke is `{ at, top, end, beat,
depth }`, its bottom, its top and the next stroke's start in ms, with the
index of the beat its bottom is on (`-1` for strokes between beats, when it
strokes faster than the beat). Line cuts up with `at` and they land exactly
where the device turns.

**A library video's strokes.** `library.strokes(id)` (permission `library`)
returns `{ duration, spm, strokes, tempo, tempoStep }` from the video's
stroke script: every stroke as `{ at, top, end, depth }` (bottom to top to
the next bottom, ms; wobble under 8 positions isn't a stroke, nor is a pause
over 4 s), the typical rate (`spm`, the median) and the rate through the
video, one value per `tempoStep` ms (0 where it holds still). It is worked
out once and kept until the script file changes, so going over a whole
library is quick after the first time. Null without a stroke script.

```js
// The drops of a song, and library videos that stroke at its tempo
const song = await ctx.music.analyse(file)
const drops = song.sections.filter(s => s.kind === 'drop')
const near = []
for (const v of await ctx.library.list()) {
  const p = await ctx.library.strokes(v.id)
  if (p && Math.abs(p.spm - song.bpm) < song.bpm * 0.08)
    near.push(v.id)
}
```

## Status, heart rate, buttons and axes

API 6 (playhound 2.2.6) is about plugins that talk to something else: a
server, a watch, a device. Write `"api": 6` and `"minPlayhound": "2.2.6"`.

**A status line.** `ui.status({ text, tone, detail })` says how the plugin is
doing: "Connected", "Signed out", "Syncing 40 videos". `tone` is `ok`,
`warn`, `error`, `busy` (pulses) or `neutral`. It shows as a dot on the
plugin's rail button (not for `neutral`), above its panel, and under its
name in Settings → Plugins, with `detail` as a second line or a tooltip.
`ui.status(null)` clears it, and it goes when the plugin is switched off. No
permission needed.

**Buttons in the settings.** A field `{ type: 'button', key, label, text?,
tone?, hint?, run(values) }` is a button: "Test connection", "Sign in",
"Clear the cache". `run` gets the current settings; a string it returns (or
resolves to) shows under the button, and what it throws shows as an error.
The button waits while a promise runs. Nothing is saved under `key`.

**Heart rate** (permission `heart`). `heart.reading()` is the latest
`{ bpm, baseline, arousal, rise, source }` (null when none comes in), and
`heart.onReading(fn)` calls you with each one, about once a second.
`heart.provide(name)` makes the plugin the heart-rate source, for a watch app
or a web service playhound can't reach on its own: `push(bpm)` about once a
second, and it works like a Bluetooth monitor everywhere (the Device panel,
stats, the heart-rate guard that calls an edge). A monitor connected in
playhound wins (`push` then returns `false`), the newest source replaces the
one before, and ten seconds without a reading counts as lost.

**Every axis.** `motion.axes()` (permission `player` or `device`) is where
each axis was last sent, 0–1 by TCode channel (`L0` the stroke, `R2` pitch…),
before the user's range and invert: 0 is the bottom of the stroke whatever
the device is set to. Read it each frame to draw your own. _(7)_ For where the
device itself is told to be, after range and invert (what the Motion panel's
traces draw), use `motion.output()`; to hear of every move, `motion.onAxis`
(below). _(14)_ Where the user wants each axis left when it stops, use
`motion.rest()` (see [API 14](#api-14)).

```js
ctx.ui.settings([
  { key: 'host', type: 'text', label: 'Server' },
  {
    key: 'test',
    type: 'button',
    label: 'Test connection',
    async run(v) {
      const r = await ctx.net.fetch(`http://${v.host}/status`)
      if (!r.ok)
        throw new Error(`It answered ${r.status}`)
      return 'Connected'
    },
  },
])
ctx.ui.status({ text: 'Connecting', tone: 'busy' })
const hr = ctx.heart.provide('My watch')
myWatch.onBeat(bpm => hr.push(bpm)) // your own connection to the watch
ctx.ui.status({ text: 'Connected', tone: 'ok', detail: 'Heart rate from My watch' })
```

## Achievements

API 7 (playhound 2.2.8) lets a plugin have achievements of its own. They
show in **Stats → Achievements** beside playhound's, under the plugin's
name, and the user gets the same notice when one is earned. No permission
needed. Write `"api": 7` and `"minPlayhound": "2.2.8"`.

`achievements.define(list)` declares them, once at start (calling it again
replaces the list; ones already earned stay earned). Each is `{ id, title,
description, icon?, target?, hidden?, tier? }`: `id` is lower-case letters,
digits and dashes; `icon` an emoji; `tier` 1 bronze to 4 platinum; `hidden`
shows it as a secret until earned. `achievements.unlock(id)` earns one (true
the first time). For one earned by counting, give it a `target` and report
the count with `achievements.progress(id, n)`: the gallery shows the bar, and
it is earned on reaching the target. `achievements.unlocked()` is the
plugin's own earned ones, by id, with when.

```js
ctx.achievements.define([
  { id: 'first-pull', title: 'Lucky start', description: 'Pull once', icon: '🎰' },
  { id: 'pulls-100', title: 'Big spender', description: 'Pull 100 times', icon: '💸', target: 100, tier: 2 },
])
ctx.achievements.unlock('first-pull')
ctx.achievements.progress('pulls-100', pulls.length)
```

Keep them fun and earnable; a list of a few dozen at most.

### Also in API 7

For plugins that follow the motion or add to what's heard (sounds in time
with the stroke, a light show):

- **Every move as it's sent.** `motion.onAxis((axis, pos, inMs) => …)`
  (permission `player` or `device`) calls you with each position sent to an
  axis, before range and invert as `motion.axes()` has it, and in how many ms
  it should be there (0: it is there now). It comes many times a second for
  each axis that moves, so keep it light. It returns an unsubscribe, and
  ends by itself when the plugin stops.
- **Device latency.** `motion.readout().latencyMs` is the user's device
  latency: while a script plays, the device is sent its moves this much
  before the picture, so it moves with it. `motion.axes()` and `onAxis` run
  that much early too. Something that should land with the picture, such as
  a sound, follows the video's clock (`player.clock()`) and the script
  instead.
- **The stroke's shape and rate.** `readout().shape` is the generator's
  stroke shape (`sine`, `ease`, `pulse`, `saw` or `sharp`), how `phase` maps
  to a position. `nextStrokeInMs` now counts a stroke the music source doubles
  as two.
- **What's heard.** `player.state()` has `muted`, `volume` (0–1), `external`
  (the video plays in another app, a VR headset, with its sound there) and
  `audible`: sound is coming out of playhound's player now (playing, not
  muted, the volume up, and what plays has a sound track). `audible` is null
  for the first moments of a video, before the browser has decoded any of
  its sound, and false for a video playing elsewhere. `player.onChange` fires
  when the sound is muted or the volume changes.
- **Picking files in the settings.** A field `{ type: 'file', key, label,
text?, accept?, multiple?, tone?, hint?, run(files, values) }` is a button
  that opens the file dialog: "Add sounds…", "Import a list". `run` gets the
  files picked (cancelling doesn't call it) and what it returns or throws
  shows under it, as for a button. Nothing is saved under `key`; keep what
  you need with `storage`.

```js
ctx.ui.settings([
  {
    key: 'add',
    type: 'file',
    label: 'Your own sounds',
    text: 'Add sounds…',
    accept: 'audio/*',
    multiple: true,
    async run(files) {
      for (const f of files)
        await ctx.storage.set(`sound:${f.name}`, await f.arrayBuffer())
      return `Added ${files.length}`
    },
  },
])
ctx.motion.onAxis((axis, pos) => {
  if (axis === 'L0' && pos < 0.05 && !ctx.player.state().audible)
    slap() // your own sound, at the bottom of the stroke
})
```

**Storage.** `storage.get / set / del` keep values in playhound's IndexedDB
as structured clones: objects, arrays, `ArrayBuffer`s, `Blob`s and `File`s
all keep. There's no fixed limit beyond the browser's own quota (a share of
the free disk), but keep it to what the plugin needs. It goes when the
plugin is removed.

**In a backup** _(playhound 2.4.6; a zip since 2.4.7)_. **Backup → Export**
takes every plugin's settings and storage along (Dates, Maps and Sets as what
they were; ArrayBuffers, typed arrays, Blobs and Files as files of their own in
the zip, byte for byte), and **Import** writes them back, merged key by key.
The plugin's code isn't in the file: after a restore its settings and data
wait until it's installed again. A value with no written form (a folder
handle, a crypto key) leaves that one key out. The user can also leave large
plugin files out: each value over 5 MB (the switch starts on when they add up
to more than 500 MB). So keep each big download or model under a key of its
own, not inside a bigger object, and don't count on a key your own index
lists being there after a restore: fetch it again or drop it from the list.
The file is the user's to keep, but nothing in it is encrypted: `password`
fields go in it like any other setting.

## API 8

API 8 (playhound 2.3.1) adds `library.setCreator(id, name)` (permission
`library-edit`): who made a video's script, as its info shows it and library
search finds it. It stands in for what the script's own metadata says; null
clears it. `library.info(id).creator` now gives the one set this way (or by
hand, or by a download from the EroScripts view) before the script's own.
Write `"api": 8` and `"minPlayhound": "2.3.1"`, or keep an older `api` and
call it only when it's there (`ctx.library.setCreator?.(…)`).

## API 9

API 9 (playhound 2.3.2) lets a plugin read the user's **clips**: the
stretches of videos saved from the player's A–B loop, which the Clips view
lists and gathers into clip lists. Permission `library`, as for the rest of
the library.

- `library.clips()` gives every clip, newest first, as
  `{ id, videoId, label, start, end, createdAt }`: `videoId` is the library
  video it is a stretch of (its id in `library.list()`, to pass to
  `library.scripts`, `open`, `strokes`…), `start` and `end` are seconds of
  that video. A clip can outlive its video (moved out of the library
  folder): then no video in the list has its `videoId`.
- `library.clipLists()` gives every clip list as
  `{ id, name, clipIds, createdAt }`, `clipIds` in play order.
- `library.onClipsChange(fn)` calls `fn` when a clip or a list is added,
  renamed, reordered or deleted.

They are copies: read them again after a change. Write `"api": 9` and
`"minPlayhound": "2.3.2"`, or keep an older `api` and look for them first
(`if (ctx.library.clips) …`).

```js
// The stretches of one clip list, with their videos' strokes
const lists = await ctx.library.clipLists()
const clips = new Map((await ctx.library.clips()).map(c => [c.id, c]))
for (const id of lists[0]?.clipIds ?? []) {
  const c = clips.get(id)
  const p = c && await ctx.library.strokes(c.videoId)
  const inside = p?.strokes.filter(s => s.at >= c.start * 1000 && s.end <= c.end * 1000) ?? []
  ctx.log(c?.label, inside.length, 'strokes')
}
```

## API 10

API 10 (playhound 2.3.3) tells a plugin whether the user has **edges** on:
`session.edgeState().enabled`, false when Settings → Edges is off. Then
`session.edge()` does nothing and playhound shows no edge buttons, so leave
edges out of your plugin too, and don't mention them: no edge tiles, rules or
counters. Read it when you build something that would use edges (it can
change while your plugin runs). Before API 10 the field is absent: treat that
as unknown and keep edges out unless the user picks them.

```js
const edgesOn = ctx.session.edgeState().enabled === true
```

## API 11

API 11 (playhound 2.3.4) gives a plugin the whole **intensity knob**, which
goes to 200% since playhound 2.2.12: past 100% it stretches the strokes
around their middles. `session.intensity.set(level)` takes up to 2, and
`get`, `max` and `onChange` give the knob as it is, up to 2. The user's limit
for plugins (Settings → Plugins) goes to 200% too, and is still 80% until
they change it, so read `max()` rather than assuming 2.

Plugins written for an older API see what they did before: the knob read as
at most 1, and nothing set past 1, so one that adds to `get()` never pulls a
knob at 150% down to 100%. Write `"api": 11` and `"minPlayhound": "2.3.4"`.

The user can also put any of a plugin's **commands on the player** as
buttons, on the bottom bar or the phone's strip over the video
(Settings → Player controls), so give each command an `icon`. An on/off
command can say whether it is on with `pressed`, which lights its button;
register it again with the new value when it changes:

```js
function toggle() {
  return ctx.commands.register({
    id: 'toggle',
    title: 'Sparkles on or off',
    icon: SPARKLE_SVG,
    pressed: on,
    run: () => { on = !on; toggle() },
  })
}
toggle()
```

Older playhound ignores `pressed`, so a plugin can send it without asking
for API 11.

## API 12

API 12 (playhound 2.4.0) lets a plugin **move the stroke itself**, point by
point: `motion.direct()` (permission `device`). Use it for patterns of your
own, for moves that react to something live, or for anything the built-in
generator's speed, depth and shape can't express.

- `move(pos, inMs)` goes to `pos`, 0 (bottom) to 1 (top), in `inMs`
  milliseconds, from wherever the stroke is.
- `play(actions, { loop })` plays funscript-like points: `at` is milliseconds
  **from now** and `pos` is 0 to 100, as in a .funscript. The stroke travels
  from where it is to the first point by that point's time. With `loop` the
  points repeat every `at`-of-the-last-point milliseconds, each round leading
  in from the last point, so end a pattern where it starts.
- Both replace whatever was playing and return a promise. It resolves with
  `'done'` when the move or pattern finishes (a loop never does),
  `'replaced'` when another `move`/`play` takes over, `'stopped'` by `stop()`,
  or `'released'` when the plugin lost the stroke.
- `stop()` holds where it is, `position()` says where it's told to be now,
  and `release()` hands it back.

It goes through the same safety as everything else. The speed ceiling
holds: a path faster than it is followed as fast as it allows, never
faster. The intensity knob, the user's range and invert, and edges all
apply. A playing script outranks it: the path waits meanwhile, and its clock
runs on. Panic, or the user picking another motion source, lets go of it
(`'released'`), and nothing starts moving again by itself afterwards. It
holds the Manual source as `motion.take()` does, so it's one plugin at a time,
and taking either again hands the other back. A [Stop](#stop-holds) lets go of
it too, and keeps it from being taken again.

```js
const d = ctx.motion.direct()
if (d) {
  // A slow tease, then a fast flutter, over and over.
  d.play([
    { at: 0, pos: 10 },
    { at: 1500, pos: 90 },
    { at: 3000, pos: 10 },
    { at: 3200, pos: 60 },
    { at: 3400, pos: 10 },
    { at: 3600, pos: 60 },
    { at: 3800, pos: 10 },
  ], { loop: true })
}
// Later, from your own logic:
d?.move(0.5, 400)
```

For a whole script that follows a clock, `scripts.load` (a video playing in
playhound) and [`playback.external`](#playing-in-another-app) (your own
clock, no video needed) still fit better: they get the device's latency
compensation. `motion.direct` plays over a video without a script, or with
none at all, and a playing script still wins. Since playhound 2.4.6 the
Handy buffers `play()` and `move()` like a script (its points go ahead to
the device, so they land on time even over WiFi). Before, the Handy took
them as live moves, at most ten a second, so quick patterns came out
smeared. Other devices follow the points frame by frame, as before. Write
`"api": 12` and `"minPlayhound": "2.4.0"`.

## API 13

API 13 lets a plugin drive the **extra axes** of a multi-axis TCode device
live, next to the stroke: twist `R0`, roll `R1`, pitch `R2`, surge `L1` and
sway `L2`. Other kinds of device have no extra axes here. The plugin
sends no positions. It sets parameters (how fast, how far, what shape) and
playhound runs a generator for each axis. Permission `device`, no new one: a
plugin that may move the stroke may now move these too. The axes come with the
control `motion.take()` returns. Write `"api": 13` and `"minPlayhound": "2.4.3"`,
or keep an older `api` and look for the axes first (below).

```js
// Absent on a playhound without API 13, so look before taking
if (ctx.motion.readout().axes?.includes('R0')) {
  const control = ctx.motion.take({ stroke: false }) // null while panic is on, and after a Stop
  control?.axes?.set('R0', { spm: 30, depth: 0.5, center: 0.5, shape: 'sine' })
}
```

**Is it there?** `ctx.motion.readout().axes` is the list of channels the
plugin may drive now, for example `['R0', 'R1', 'R2', 'L1', 'L2']`: the ones
switched on in the device settings, while a TCode device is connected and
device output is on. It is absent on an older playhound, and absent when
nothing can be driven. Reading it has no side effects, so use it to decide
whether to show a feature. It does not say whether `set` counts right now
(below). Check it before `take({ stroke: false })`: an older playhound ignores
the option and takes the stroke.

### What a plugin sets

`axes.set(channel, target)` takes an `AxisTarget`. Every field is optional,
and a field left out keeps its last value.

| Field    | Unit                  | Meaning                                                                                                                                                     |
| -------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spm`    | cycles per minute     | How fast one full there and back goes, absolute. Ignored while `ratio` is set. Never above the speed ceiling (`readout().maxSpm`)                           |
| `ratio`  | 0–4, times the stroke | Speed as a multiple of the stroke generator's current speed. Wins over `spm`                                                                                |
| `depth`  | 0–1 of the axis range | How far the axis swings                                                                                                                                     |
| `center` | 0–1                   | The middle of the swing: 0 is the bottom, 1 the top, before the user's range and invert, as `motion.axes()` has it                                          |
| `shape`  | a name                | `sine`, `ease`, `pulse`, `saw` or `sharp`: the stroke's shapes                                                                                              |
| `phase`  | 0–1 of a cycle        | How far the axis lags behind its own count of cycles, which starts at 0 when the axis starts from still. It is not aligned to where the stroke is just then |

Anything else is ignored: unknown fields, an unknown channel, `NaN` and
infinities. A `set` with nothing valid in it does nothing at all. Numbers are
clamped into their range and `phase` is wrapped into 0–1. A bad call never
throws into playhound.

With `ratio` the axis advances by the ratio times what the stroke advances. It
counts its own cycles, so a ratio that doesn't divide four, such as 0.3 or
1.7, doesn't jump at a wrap. It speeds up no faster than the user's speed
ramp, so after the ratio or the stroke's speed jumps it lags until it has
caught up, and its relation to the stroke shifts by what it missed. It slows
down at once. Axes started in the same call sequence with the same `ratio` stay
in step with each other (a circle: the same shape, a `phase` a quarter apart).
When the stroke stands still, a `ratio` axis does too. With only `spm` an axis
has its own clock and needs no stroke. A target that gives `spm` and no
`ratio` switches `ratio` off; one that gives `ratio` switches it on. A change of
`phase` slews to the new offset; it doesn't jump.

### What a plugin can do

`ctx.motion.take()` returns the usual control and, on a playhound that speaks
API 13, `axes`. A plugin has one `axes` control at a time: every `take()`
hands out the same one until it ends (below), and the next `take()` after that
gives a new one. Taking again also re-opens the channels it gave back.

- `axes.channels`: the channels the plugin may drive here.
- `axes.set(channel, target)`: start or change an axis. Starting from still
  grows the depth and the speed from 0, from where the axis is: where a link,
  the secondary axes or a script left it, so taking a channel over doesn't
  jump it.
- `axes.still(channel)`: the swing stops and the axis eases to the channel's
  home position in about 600 ms, then stays there until the next `set`. The
  plugin still holds the channel.
- `axes.stopAll()`: `still` for every channel the plugin holds. Safe to call
  again and again, and while panic is on.
- `axes.release(channel?)`: ease home, then give the channel back (to the
  user's links and secondary axes, or to nothing; they ease in from home
  rather than jump). Afterwards the control does nothing on that channel, and
  doesn't throw, until the next `take()`. With no argument it gives back every
  channel the plugin holds and ends the `axes` control, for every `take()`
  that handed it out.

`ctx.motion.take({ stroke: false })` drives **only the axes**. It needs no
session and no playing video. The user's stroke generator, its source and its
settings stay as they are, through the take and the release, the control's
stroke members (`set`, `hold`) do nothing, and its `release()` gives the axes
back. Use it for something that moves an axis and leaves the stroke alone,
such as a test button. A `ratio` axis follows the user's own stroke generator
here, and stands still while that is off.

**Releasing the stroke stops the axes too.** `release()` on a control from
plain `take()`, or on one from `direct()`, hands the stroke back and lets go of
every axis the plugin drives, also one set through another control: they ease
home and are given back. Another plugin taking the stroke from you is not your
release: your axes keep moving until you release them or something below stops
them.

### What stays the user's

An extra axis is held to the user's own settings. Plugins run inside the
app's page, so these limits guard against a plugin with a bug, not against one
written to get round them: only install plugins you trust.

- **Range and invert** of the device settings for that channel. A plugin
  sets 0–1 of the axis; where that lands on the device is the user's.
- **The speed ceiling.** An axis never makes more cycles a minute than
  `readout().maxSpm`, with `spm` or with `ratio`. How fast it travels within a
  cycle depends on the depth and the shape.
- **The intensity knob** and an edge's **hold-back** scale an axis's depth and
  speed. They don't move its centre.
- **Ramps.** Speed and depth ramp at the user's rates (a `ratio` axis slows
  down at once), the centre moves at most half the range a second, a change of
  `shape` cross-fades and a change of `phase` slews.
- **Panic** stops every channel a plugin holds by itself, without waiting for
  the plugin's `onPanic`: nothing more is sent on it, so panic's own move home
  is the last word, and the channel is given back. It also **ends the
  control's `axes`**, as it ends the stroke control. Resuming restarts nothing
  by itself: the plugin has to `take()` again and set its axes again.
- **A Stop** (see [Stop holds](#stop-holds)) stills every held axis, also
  while the stroke generator is off, **ends the control's `axes`**, and keeps
  `take()` returning `null` until the user starts again. The Motion panel's
  Start/Stop button, shown for a generated source, says Stop while a plugin
  moves axes.
- **Stop** and the plugin's name, in the Motion panel's notice that names who is moving which
  axes and who holds one at rest, does the same for that one plugin, until the
  user presses Allow for it, switches it on again or restarts playhound.
- **A playing script.** While a script plays, `set` is ignored. Channels the
  script writes (its own, linked ones and ones filled in from its stroke) get
  nothing from the plugin; the other held axes ease home and wait. When the
  script stops nothing restarts by itself.
- **A channel switched off** in the device settings, or device output switched
  off, stills it. Switching it back on restarts nothing by itself.
- **Switching the plugin off** (or updating or reloading it) gives its
  channels back, and the copy that was switched off can't `take()` any more. An
  error the plugin throws later does not switch it off.
- **Losing the TCode device**, even with another kind of device still
  connected, ends the control's `axes` and gives the channels back. So does the
  user picking another motion source, while a plain `take()` still holds the
  stroke.

There is **no watchdog** in this version: a plugin that hangs or stops calling
keeps its axes moving with the last settings it sent, until one of the things
above stops them. Call `stopAll()` when what drives the plugin stops.

### Who gets a channel

When several things want an axis, the order is: **panic**, then **a playing
script** (with its links and fill), then **the plugin's axis while it holds
it**, then the user's **axis links** and **secondary axes**, which resume on
`release()`. So a plugin that holds `R0`, still or moving, replaces a link or
the secondary depth on `R0` for as long as it holds it. A link whose source is
a channel a plugin drives follows it while the stroke generator runs. The
other way round, the user's link winning and the plugin's `set` being refused,
would be safer for someone with deliberate links, but a plugin that is
switched on would then do nothing without saying why. This version picks the
plugin; it is an open question and may change. If two plugins want the same
channel, the later `set` takes it over from where the axis is, without the
earlier plugin's speed and depth, and the earlier plugin's calls on that
channel do nothing.

```js
// Twist for five seconds, with nothing else touched
ctx.commands.register({
  id: 'twist',
  title: 'Twist for five seconds',
  run() {
    if (!ctx.motion.readout().axes?.includes('R0'))
      return ctx.ui.toast('No twist axis to drive')
    const control = ctx.motion.take({ stroke: false })
    if (!control?.axes)
      return ctx.ui.toast('Stopped, or panic is on')
    control.axes.set('R0', { spm: 30, depth: 0.5, center: 0.5, shape: 'sine' })
    setTimeout(() => control.release(), 5000) // eases home, then gives it back
  },
})
```

With the stroke taken as well (`ctx.motion.take()`), an axis can follow it:
`control?.axes?.set('R1', { ratio: 0.5, depth: 0.4, phase: 0.25 })` rolls once
for every two strokes.

## API 14

API 14 lets a plugin read the user's **rest position** on every axis: the
Device panel's _Rest position_ slider, where Home and Stop leave the device.
Park there when your plugin stops or pauses, instead of at a place of your
own (the middle, the top). Permission `player` or `device`, no new one.

```js
// Absent on a playhound without API 14: fall back to your own place
const rest = ctx.motion.rest?.() ?? {}
const home = rest.L0 ?? 0.5
control.set({ spm: 0, center: home })
```

`motion.rest()` returns `{ L0: 0.5, R0: 0.5, … }`: one entry for each axis
switched on in the device settings (the stroke `L0` always), 0–1 by TCode
channel, before the user's range and invert as `motion.axes()` has it and as
`center` takes it. It is the setting, not a position: it doesn't change while
the device moves, and it is there with no device connected. The user can
change it at any time, so read it when you need it rather than once at the
start. Write `"api": 14` and `"minPlayhound": "2.4.5"`, or keep an older
`api` and check that `ctx.motion.rest` is there.

## API 15

API 15 (playhound 2.4.6) gives a plugin a **floating window** of its own,
like the emulator. It floats over every view. The user drags it by its title
bar and resizes it from its corner, and it comes back where they left it, at
the size they left it. On a phone it sits in a corner of the screen and snaps
to the nearest one when let go. playhound draws the frame (the title bar, its
close button and the button that hides the bar); the plugin gets a plain
element filling the rest. **No permission**: it's the plugin's own window, as
its panel is, which the user opens and closes. (A page and an overlay need
`stage`; a floating window doesn't.)

- `ui.floating({ title, icon, size, aspect, mount })` registers it, and
  returns a remover that also closes it. One per plugin: calling it again
  replaces it, and an open window shows the new one.
  - `title`: the bar's text; the plugin's name if absent.
  - `icon`: an inline SVG in `currentColor`, about 16×16, as a panel's.
  - `size`: `{ w, h }`, what `el` measures when the window first opens, in
    CSS px (90 to 1600 each); 280×200 if absent. The user resizes it after.
  - `aspect`: width ÷ height of `el` (`16 / 9`, `1`…, from 0.2 to 5), kept
    while the user resizes; with it, the height follows `size.w`. Free without.
  - `mount(el)`: build the window's DOM; it runs each time the window opens,
    and the function it returns each time the window closes.
- **Registering doesn't open it.** The user opens and closes it with its
  button: in the right rail after Kerfus, under the plugin's name (on a phone,
  in **Tools**), and in Ctrl+K. `ui.openFloating()` and `ui.closeFloating()` do
  the same from the plugin. Open it when the user asks for it, not at startup.
  `openFloating` does nothing until `floating` has registered a window.
- `ui.floatingOpen()` says whether it's open now. `ui.onFloatingChange(fn)`
  calls `fn(open)` each time it opens or closes, by the user or the plugin,
  for a toggle of your own; it returns an unsubscribe.
- **Remembered.** Left open, it opens again after a restart, once the plugin
  has started and registered it. Switching the plugin off, or removing it,
  closes it and takes it away.

`el` fills the window under the title bar and changes size when the user
resizes it: lay it out with `position: absolute; inset: 0` or `height: 100%`,
and watch it with a `ResizeObserver` if you draw on a canvas. The user can
hide the title bar; then `el` keeps its size and the bar shows over its top
36 px while the pointer is over the window, so keep what matters clear of the
top edge. While the user drags or resizes the window, `el` gets no pointer
events.

```json
{ "id": "my-avatar", "name": "My avatar", "version": "1.0.0", "api": 15, "minPlayhound": "2.4.6" }
```

```js
export default function activate(ctx) {
  // Absent on a playhound without API 15: look before using it
  if (typeof ctx.ui.floating !== 'function')
    return
  ctx.ui.floating({
    title: 'Avatar',
    icon: AVATAR_SVG,
    size: { w: 240, h: 320 },
    mount(el) {
      const canvas = document.createElement('canvas')
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%'
      el.append(canvas)
      const ro = new ResizeObserver(() => draw(canvas))
      ro.observe(el)
      return () => ro.disconnect() // the window closed
    },
  })
  // A button of its own in its panel, that follows the window
  ctx.ui.panel({
    title: 'My avatar',
    mount(el) {
      const button = document.createElement('button')
      const show = open => (button.textContent = open ? 'Hide the avatar' : 'Show the avatar')
      button.onclick = () => (ctx.ui.floatingOpen() ? ctx.ui.closeFloating() : ctx.ui.openFloating())
      show(ctx.ui.floatingOpen())
      el.append(button)
      return ctx.ui.onFloatingChange(show) // unsubscribed when the panel closes
    },
  })
}
```

Write `"api": 15` and `"minPlayhound": "2.4.6"` for a plugin that needs the
window, or keep an older `api` and check that `ctx.ui.floating` is there, as
above.

## API 16

API 16 (playhound 2.4.8) is for plugins that show something on the stage
while music plays in a web page: a slideshow, an image wall, a browser of
their own. Thanks to FapLandPartyDev, who wrote it for Prism.

- **`playback.stage(controls)`** lets the plugin's page use the player dock's
  buttons, without playing a video. While the page is on the stage, the dock
  shows `controls.title` (and `controls.item` under it) with your play state,
  and its buttons call yours: `toggle()`, `previous()`, `next()`,
  `fullscreen()`, `volume(level)` (0–1, also called once at once with the
  dock's volume, 0 when muted), and the finish button `mark(undoStats)`: count
  a finish on what is showing, and return a function that undoes it (or null
  when there is nothing to mark). It returns `{ refresh, release }`: call
  `refresh()` after changing `controls` (a new title, playing or paused), and
  `release()` when your page closes. Bind it only while your page is open, as
  the dock goes back to playhound's own player when it is released or when
  another view takes the stage. Needs `external` and `session`.
- **`music.browserBeat()`** says what Music mode hears from a web page that
  is playing sound (a song in the Browser plugin), to follow it with pictures:
  `{ state, beats, bpm, energy?, confidence? }`. `state` is `select-music`
  when the generator isn't on Music, `quiet` when no page is making sound (or
  a video is playing, or after panic), `listening` while it finds the beat,
  and `locked` once it has: then `beats` counts up (the fraction is where in
  the beat it is) and `bpm` is the tempo. Nothing about the page or its sound
  comes with it. Read it on your own animation frame. Needs `session`.
- **`ui.page({ …, hideIdleDock: true })`** hides the player dock on your page
  while nothing plays (no video, and no `playback.stage` bound), for a page
  that wants the whole height. It comes back as soon as something plays.
- **`webview.create({ browserShortcuts: true })`**: the usual browser keys,
  pressed in the page, reach your element as `keydown` events instead of
  doing nothing, so a browser of your own can have tabs. They come with
  `code` set (no `key`) and `ctrlKey` / `shiftKey` / `altKey` as pressed:
  Ctrl+T, W, L, R, D, Tab, PageUp, PageDown, 1–9, −, = and +; Ctrl+Shift+Tab,
  T and =; Alt+Left, Right and Home; and F5. Not while panic is on.
- **`WebViewState.ublock`**: pages in the desktop app block ads with
  [uBlock Origin](https://github.com/gorhill/uBlock) (GPL-3.0, bundled with
  playhound), and this is its version; null when it couldn't load and the
  built-in list blocks them instead.

```js
export default function activate(ctx) {
  let release = null
  ctx.ui.page({
    title: 'Wall',
    hideIdleDock: true,
    mount(el) {
      const show = createSlideshow(el)
      // Absent on a playhound without API 16, or without the permissions
      const bound = ctx.playback.stage?.({
        title: 'Wall',
        playing: true,
        toggle: () => show.toggle(),
        previous: () => show.previous(),
        next: () => show.next(),
        fullscreen: () => el.requestFullscreen(),
        volume: () => {},
        mark: () => null,
      })
      release = bound?.release ?? null
      let raf = requestAnimationFrame(function frame() {
        const beat = ctx.music.browserBeat?.()
        if (beat?.state === 'locked')
          show.pulse(beat.beats % 1)
        raf = requestAnimationFrame(frame)
      })
      return () => {
        cancelAnimationFrame(raf)
        release?.()
      }
    },
  })
}
```

Write `"api": 16` and `"minPlayhound": "2.4.8"`, or keep an older `api` and
check that each call is there before using it, as above.

Also new in 2.4.8, nothing for plugins to do: **Stats → History**, a calendar
of the user's sessions, each one a graph of heart rate and intensity with its
edges and finishes. A heart rate a plugin supplies (`heart.provide`) shows on
it like a monitor's.

## API 17

API 17 (playhound 2.4.9) lets a plugin follow the sound of its **own web
page** beat by beat, for a page that keeps time with clicks: a tease with a
metronome, a drum track.

- **`music.pageHits(fn)`** calls `fn({ at, strength })` for each hit heard in
  the sound of a page the plugin made with `webview.create`: `at` on
  `performance.now()`'s clock (ms), `strength` how far it stood out over the
  running threshold (1 is just over it; louder, sharper hits more). Hits
  closer than 120 ms are one. It returns an unsubscribe.
- While a listener is on, playhound listens to the plugin's page whenever it
  makes sound and no video plays, whatever the Motion source is (Music mode
  isn't needed, and isn't changed). The page still plays on the speakers. A
  video playing takes the listening back, and nothing comes during panic.
- Only the plugin's own pages: another plugin's page is never heard for it.
  Hits are just times; nothing about the page or its sound comes with them.
- **`music.pageState()`** says whether one of the plugin's pages is being
  heard: `'hearing'`, `'quiet'` (none of them makes sound), `'video'` (a video
  is playing) or `'panic'`.
- Hearing lags the speakers by about a frame (16–30 ms), and hits can include
  whatever else the page plays (music under a metronome, a voice), so keep to
  hits near the beat you expect. Move the device with `motion.direct()`
  ([API 12](#api-12)), which keeps to the user's speed ceiling, range, knob
  and edges.

Write `"api": 17` and `"minPlayhound": "2.4.9"`. Both calls need `web`.

```js
const off = ctx.music.pageHits(({ at, strength }) => {
  tracker.hit(at, strength) // your own metronome: tempo, and when the next click comes
})
ctx.ui.status({ text: ctx.music.pageState() === 'hearing' ? 'Listening' : 'Waiting for the page' })
```

## API 18

API 18 (playhound 2.5.0) is about a plugin looking and
behaving like part of the app.

- **The class kit**: `.ph-btn`, `.ph-input`, `.ph-card`, `.ph-pill` and the
  rest, with `--ph-kit` on `:root` to say it is there. See
  [Looking like playhound](#looking-like-playhound), which also has the
  variables new with this release and how to carry the kit to older apps.
- **`ctx.api`** is the API number the app speaks (`18`). It is absent on
  older apps, so `(ctx.api ?? 0) >= 18` asks "is this there?" without
  raising the `api` in your manifest, which would shut older apps out.
- **A button field can ask first.** `confirm: 'Remove all sounds?'` on a
  `button` settings field turns the first click into that question; only a
  second click within a few seconds calls `run`. Moving away, Esc or
  waiting puts the button back. An older app ignores `confirm` and runs on
  the first click, so for something that can't be undone also check
  `ctx.api` and, without it, ask in your own way.
- **A colour field.** `{ type: 'color', key, label, swatches?, custom?,
default? }` shows a row of swatches (`#rrggbb` each) and, unless `custom:
false`, the system's colour picker. The value is `#rrggbb` in lower case.
  An older app draws a text box holding the same hex, so the setting keeps
  working there.
- **`ui.onThemeChange(fn)` also runs when the accent colour changes**
  (Settings → Appearance), still with the theme's name: repaint whatever you
  drew from the CSS variables. It runs once per change.
- **In the settings form**, for every plugin and with nothing to do: a
  slider with a `default` goes back to it on a double click; what is typed
  into a `number` field is kept inside its `min` and `max`, and an emptied
  field keeps its value (a stored value outside the range is left alone
  until the user types another); two headings with the same label fold
  separately; and a `select` with fetched options that appears in a later
  `ui.settings()` call is fetched then.
- **A panel taller than the drawer scrolls**, and one whose `mount` throws
  shows the error with Try again.

Nothing here needs a permission. A plugin that uses only the kit with its
own copy for older apps keeps its `api` and `minPlayhound`; write `"api":
18` only when it can't run without something above.

```js
ctx.ui.settings([
  { type: 'color', key: 'tint', label: 'Bar colour', swatches: ['#f43f5e', '#22c55e', '#3b82f6'], default: '#f43f5e' },
  { type: 'button', key: 'wipe', label: 'Remove all sounds', tone: 'danger', confirm: 'Remove them all?', run: () => wipe() },
])
ctx.ui.onThemeChange(() => repaint()) // a new theme, or a new accent
```

## API 19

API 19 (playhound 2.5.1) lets a plugin put **its own items in a library
video's menu**: the one a right-click, a long press or the "…" button opens,
in the library, the drawer's list and playlists.

- **`library.menu(items)`** (permission `library`) sets the plugin's items.
  Each is `{ id, label, icon?, multiple?, run(videos) }`: `icon` an inline
  SVG like a command's, `label` 60 characters at most (a longer one is cut).
  Every call replaces the items from the call before; `library.menu([])`
  (or `null`) takes them away, and so does switching the plugin off.
- **`run(videos)`** gets the videos the menu was opened on, as
  `library.list()` gives them (`id`, `title`, `path`, `tags`,
  `sourceUrl`…). It is always a list: of one video, unless the item says
  `multiple: true`, which shows it for a selection of several videos too.
  Without `multiple` the item is only there for one video.
- They come last in the menu, under the plugin's name. With three or more
  (for the videos in question) the plugin's name is a submenu instead. A
  plugin has eight items at most: the rest are left out, with a line in the
  console.
- Videos a plugin provides (`library.provide`) get the items like any other;
  their `id` is `<plugin id>:<its id>`.
- A `run` that throws or rejects shows as an error toast with the plugin's
  name; it can return a promise.
- **`library.maxProvided`** is how many videos one `library.provide` source
  can hold: 100000 now (it was 20000 up to playhound 2.5.0, where the
  property is absent). It needs no permission.

Write `"api": 19` and `"minPlayhound": "2.5.1"`, or keep the plugin open to
older apps and look first (`ctx.library.menu?.(…)`, or `(ctx.api ?? 0) >=
19`).

```js
ctx.library.menu([
  {
    id: 'open',
    label: 'Open in my app',
    async run([video]) {
      await ctx.net.fetch(`http://localhost:9000/open?path=${encodeURIComponent(video.path)}`)
    },
  },
  {
    id: 'send',
    label: 'Send to my app',
    multiple: true, // also for a selection of several videos
    run: videos => send(videos.map(v => v.id)),
  },
])
const max = ctx.library.maxProvided ?? 20000
```

## API 20

API 20 (playhound 2.6.0) lets a plugin **work with the user's files and run
their programs**, in the desktop app: convert a video with ffmpeg, put the
new one in place, have the library read again, and offer to delete the old
one.

- **`library.rescan()`** (permission `library`) reads the library's folders
  again, like Rescan folder, and resolves once the library has what is there.
  It always begins after your call, so what you just changed is in it.
- **`library.pathOf(id)`** (permission `filesystem` or `process-exec`) is
  where a library video is on this computer, a full path; null for one that
  has no file here.
- **`fs.*`** (permission `filesystem`): `folders()`, `stat(path)`,
  `list(path)`, `read(path, { offset, length }?)`, `readText(path)`,
  `write(path, data, { overwrite }?)`, `mkdir(path)`,
  `copy(from, to, { overwrite }?)`, `move(from, to, { overwrite }?)` (a
  rename too) and `remove(path, { permanent }?)`.
  - Paths are full ones. Only **the library's folders** and **a folder of
    the plugin's own** can be reached (`folders()` gives both: `{ library,
own }`); a link inside them that leads elsewhere doesn't count. Use
    `own` for what is still being made.
  - Nothing is replaced unless you pass `overwrite: true`.
  - `remove` goes to the Recycle Bin. `permanent: true` takes a file off the
    disk at once (a folder has to be empty).
  - `read` and `write` move 256 MB at a time at most; `copy` and `move` have
    no limit.
  - A call that fails rejects with an `Error` whose `code` is the system's
    where there is one: `'ENOENT'`, `'EEXIST'`, `'EBUSY'` (often: the video
    is playing).
- **`process.*`** (permission `process-exec`) runs programs **the user
  picked**. The plugin names what it needs (`'ffmpeg'`); `pick(name)` opens
  a file dialog that says which plugin asks, and the choice is kept.
  `program(name)` is the path picked, or null; `forget(name)` drops it.
  - `run(name, args, { cwd, onOutput }?)` starts it and resolves to
    `{ done, stop() }`. `done` resolves to `{ code, stopped, output }`,
    `output` being the end of what it printed; `onOutput(text, stream)` gets
    it as it comes, `stream` being `'stdout'` or `'stderr'`.
  - Arguments are passed as they are. There is no shell, so nothing needs
    quoting, and pipes, `&&` and `.bat` files don't work.
  - `cwd` is a folder `fs` could reach; without it, the plugin's own.
  - Four at once at most, at a lower priority than playback. They stop when
    the plugin is switched off, and when playhound reloads or closes.
- **`ui.toast(text, { action: { label, run }, duration })`** puts a button on
  a toast. It stays 12 seconds unless `duration` (in ms; 0: until closed)
  says otherwise. Needs no permission.

- **`player.setFullscreen(on)`** (permission `playback`) puts the video in
  fullscreen or back, and resolves whether it is so; `player.isFullscreen()`
  (permission `player`) says how it is. For a plugin that takes the user to
  its own page and back: leave fullscreen, open the page, and restore it with
  `ui.showStage('player')`. In a browser it needs a click a few seconds
  before; the desktop and Android apps don't.

`fs.available` and `process.available` are false in the browser and on
Android, where every call rejects. Write `"api": 20` and
`"minPlayhound": "2.6.0"`, or look first (`ctx.fs?.available`).

```js
// "permissions": ["library", "player", "filesystem", "process-exec"]
async function toAv1(ctx, video) {
  const { fs, process, library } = ctx
  const path = await library.pathOf(video.id)
  if (!path || (!await process.program('ffmpeg') && !await process.pick('ffmpeg')))
    return
  const { own } = await fs.folders()
  const made = `${own}/${Date.now()}.mp4`
  const run = await process.run('ffmpeg', ['-i', path, '-c:v', 'libsvtav1', '-c:a', 'copy', made])
  const { code, output } = await run.done
  if (code !== 0) {
    await fs.remove(made, { permanent: true }).catch(() => {})
    throw new Error(output.trim().split('\n').pop())
  }
  const old = path.replace(/(\.[^.]+)$/, '.old$1')
  await fs.move(path, old)
  await fs.move(made, path)
  await library.rescan()
  const name = path.split(/[\\/]/).pop()
  await ctx.storage.set(`old:${name}`, old)
}

// When the new one is opened: offer to delete the original.
let last = null
ctx.player.onChange(async ({ title }) => {
  if (!title || title === last)
    return
  last = title
  const old = await ctx.storage.get(`old:${title}`)
  if (!old)
    return
  ctx.ui.toast('Converted to AV1', {
    detail: 'The original is still there.',
    action: {
      label: 'Delete the original',
      async run() {
        await ctx.fs.remove(old)
        await ctx.storage.del(`old:${title}`)
        await ctx.library.rescan()
      },
    },
  })
})
```

## An example

A plugin that softens the stroke with a key, and says where the video is:

```json
{ "id": "softer", "name": "Softer", "version": "1.0.0", "api": 3, "permissions": ["device", "player", "stage"] }
```

```js
export default function activate(ctx) {
  let remove = null
  ctx.commands.register({
    id: 'toggle',
    title: 'Softer strokes',
    hint: 'Keep the stroke in the middle half of its range',
    kbd: 'Shift+H',
    run() {
      if (remove) {
        remove()
        remove = null
      }
      else {
        remove = ctx.motion.filter((pos, { axis }) => (axis === 'L0' ? 0.25 + pos * 0.5 : pos))
      }
      ctx.ui.toast(remove ? 'Softer strokes on' : 'Softer strokes off')
    },
  })
  ctx.ui.overlay({
    mount(el) {
      const tag = document.createElement('div')
      tag.style.cssText = 'position:absolute;right:12px;bottom:72px;color:#fff;font:12px sans-serif'
      el.append(tag)
      let raf = requestAnimationFrame(function tick() {
        tag.textContent = `${ctx.player.clock().toFixed(1)} s${remove ? ' · softer' : ''}`
        raf = requestAnimationFrame(tick)
      })
      return () => cancelAnimationFrame(raf)
    },
  })
}
```

## Developing one: load it from a folder

**Settings → Plugins → Load from folder…** runs a plugin straight from its
folder (with `manifest.json` at the top, and `main` pointing at the built
module, e.g. `dist/index.js`). It shows with a **dev** badge and a **Reload**
button, and isn't installed: nothing is copied into playhound, and
**Unload** leaves the folder, the plugin's settings and its data alone. A dev
plugin with the id of an installed one stands in for it until it's unloaded.

- Save a file and it reloads: switched off, read again, imported again and
  switched on, its page staying on the stage. If the folder doesn't make a
  plugin at that moment (a half-written build, a typo in the manifest), the
  version running stays and the card says why.
- `node_modules`, `.git` and other dot-folders are skipped; up to 2000 files
  and 64 MB.
- In the desktop app the folder is watched for changes and remembered: the
  plugin comes back at the next start.
- In a browser (Chrome, Edge) the folder is picked with the File System Access
  API and looked at once a second. It comes back after a reload when the
  browser still lets playhound read it; otherwise it's listed with **Load
  again**, which asks.
- No install screen: the permissions are shown on the card, and enforced as
  for an installed plugin.

## Publishing it in the store

The store follows GitHub repositories. Each one's **latest release** (not a
draft or pre-release) is the plugin. Attach to it:

- the plugin zip (any `*.zip` name)
- its `manifest.json`, the same one that's inside the zip. The store reads it
  to show the plugin before anything is downloaded.
- optionally its icon and screenshots (below).

Tag releases with the version (`v1.2.0`). The store offers an update when the
latest release's version is newer than the installed one. The release notes
show as "What's new". Users add a repository by `owner/repo` or its
github.com link with **Settings → Plugins → Discover → Add from GitHub**; a
repository that doesn't exist, has no release, or whose latest release has no
zip is refused with the reason. Nothing installs or updates without them
clicking.

Don't put API keys or other secrets in a published zip.

### The store listing

Everything here is optional, and a plugin without any of it still installs.
Each field goes in `manifest.json`:

```json
{
  "id": "my-plugin",
  "name": "My plugin",
  "version": "1.2.0",
  "description": "One line about what it does.",
  "author": "you",
  "api": 2,
  "permissions": ["player"],
  "icon": "icon.png",
  "longDescription": "What it does, **in Markdown**.\n\n- how to use it\n- what it needs",
  "screenshots": ["screenshot-1.png", { "file": "screenshot-2.png", "caption": "The panel" }],
  "category": "tools",
  "keywords": ["beats", "music"],
  "homepage": "https://example.com/my-plugin",
  "minPlayhound": "2.2.0"
}
```

| Field             | What the store does with it                                                                           | Rules                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `description`     | The line on the card                                                                                  | One sentence; cut after about 160 characters                                                                                          |
| `author`          | Under the name. Without it, the repository's owner                                                    | Text                                                                                                                                  |
| `icon`            | On the card, the details and the installed list                                                       | A file name: square PNG, 64 to 1024 px (**256 px** is best), under 256 KB; or an SVG under 64 KB                                      |
| `screenshots`     | A strip in the details; a click shows one large                                                       | Up to 6 file names (with an optional `caption`): PNG, JPEG or WebP, 320 to 3840 px a side, under 3 MB each. **1280 × 800** reads well |
| `longDescription` | "About" in the details. Without it, the repository's README shows                                     | Markdown, up to 10,000 characters                                                                                                     |
| `category`        | The category filter, and a label on the card                                                          | One of `partner`, `sync`, `library`, `visuals`, `devices`, `tools`, `fun`                                                             |
| `keywords`        | Search finds the plugin by them                                                                       | Up to 10 words of up to 32 characters                                                                                                 |
| `homepage`        | A "Website" link in the details (the repository is always linked)                                     | An `https://` address                                                                                                                 |
| `minPlayhound`    | An older playhound shows "Needs playhound 2.2 or newer" and won't install it, from the store or a zip | A version, like `"2.2.0"`                                                                                                             |

**Where the pictures come from.** The store looks for the files the manifest
names among the **release's assets**: attach `icon.png` and the screenshots
next to the zip and `manifest.json`. Without an `icon` field it still finds
an asset called `icon.png` or `icon.svg`; without `screenshots`, assets called
`screenshot*.png` / `.jpg` / `.webp`, in name order. Once a plugin is
installed, the icon comes from the **zip** if it's in there too, so put
`icon.png` in the zip as well. Nothing is ever loaded from an address in the
manifest: only the release's own files, or the zip's. Each picture is checked
(type, size, dimensions) before it shows, and kept, so the store doesn't
download it again. A plugin without an icon gets its initials on a colour
picked from its id (playhound's own plugins, from its own repositories, get
the icon playhound ships for them instead).

**Text.** The README and the long description are Markdown, shown as text:
HTML in them is dropped (its text kept), except `<img>`. Links open in the
browser. Images in a README show only from GitHub (relative paths load from
the repository, like on GitHub); badges from other sites show their alt text.

**Checking it.** Load the plugin from its folder (dev mode) with the icon and
screenshots next to `manifest.json`: its card shows the icon, and **Store
listing** lists anything the store would leave out, and why.

**Download count.** The store shows how often the zips of the repository's
releases were downloaded (from GitHub; the store's own reads of
`manifest.json` and the pictures don't count).

### Getting it listed under Community

Discover sorts plugins into **Official**, **Community** and **Added by you**.
Community plugins are made by other people and listed so they're easy to find,
without anyone having to paste a repository. The list is
[`store/community.json`](../store/community.json) in playhound's repository;
playhound reads it with each store check, so a new entry needs no new release
of playhound. To get yours listed, open a pull request adding it:

```json
{ "repo": "you/your-plugin", "name": "Your plugin", "author": "you", "added": "2026-12-07" }
```

Only `repo` is read; the rest is for people reading the list. Your
repository's latest release must already work in the store (zip plus
`manifest.json`, as above), and give your CSS classes a prefix of their own:
plugin styles are global. A listed plugin joins each user's store list once;
someone who removes it doesn't get it back. Being listed isn't a review: the
plugin's page says it's made by someone else and that its releases aren't
reviewed.

### Official and trusted plugins

Plugins from repositories owned by **whatmekota** are playhound's own: the
store and the installed list show a check mark next to them. Authors known to
the project can be added to a trusted list; their plugins get a heart. Both
lists live in the same `store/community.json`, kept by playhound's maintainer
(since playhound 2.4.3): `official` offers a new official plugin to everyone
without a new playhound (only whatmekota's repositories count there), and
`trusted` names the trusted authors (`{ "owner": "name" }`). Either mark is a
statement about the author, not a review of every release, and neither changes
what a plugin is allowed to do: that's still its permissions. Community
plugins carry a people mark and say they're made by someone else. Every other
plugin's details, and its install screen, say it is **not reviewed by
playhound**.
