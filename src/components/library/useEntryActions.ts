import type { MenuItem } from '~/components/ui/menu'
import type { VideoEntry } from '~/stores/libraryStore'
import type { Playlist } from '~/stores/playlistStore'
import { ref } from 'vue'
import { pickable } from '~/composables/useLibraryMedia'
import { toast } from '~/composables/useToast'
import { codecNotes } from '~/lib/codecNotes'
import { plural } from '~/lib/entryInfo'
import { creatorOf } from '~/lib/libraryQuery'
import { manualTags, tagCounts } from '~/lib/tags'
import { pluginMenuEntries } from '~/plugins/libraryMenu'
import { useConvertStore } from '~/stores/convertStore'
import { canDeleteScripts } from '~/stores/libraryFiles'
import { useLibraryStore } from '~/stores/libraryStore'
import { useMediaWallStore } from '~/stores/mediaWall'
import { useMusicScriptStore } from '~/stores/musicScriptStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlaylistStore } from '~/stores/playlistStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useSlideshowStore } from '~/stores/slideshow'
import { useUiStore } from '~/stores/uiStore'
import { bulkInfoFor } from './bulkInfo'
import { deleteScriptsFor } from './scriptDelete'

export interface CtxMenu { x: number, y: number, items: MenuItem[] }

/** Show a video's file in Explorer / Finder (the desktop app; see libraryStore.canReveal). */
export async function showInFolder(entry: VideoEntry) {
  if (!await useLibraryStore().reveal(entry))
    toast.error('Could not find the file', { detail: entry.name })
}

/** The "Show in folder" menu item, for a video it can find. */
export function showInFolderItem(entry: VideoEntry | null | undefined): MenuItem[] {
  return entry && useLibraryStore().canReveal(entry)
    ? [{ label: 'Show in folder', icon: 'i-carbon-folder-move-to', run: () => void showInFolder(entry) }]
    : []
}

/**
 * What can be done to one or more library videos: star, queue, add to a
 * playlist, the media wall or the slideshow, tag, edit info, and (with
 * `files`) rename or delete. Each list
 * owns one of these, and renders its context menu and the dialogs
 * (EntryInfoModal, NewPlaylistModal, TagsModal, and with `files`
 * RenameEntryModal and DeleteEntriesModal) itself, so the view and the
 * drawer panel never open each other's.
 */
export function useEntryActions(opts: {
  /** Play one video in the list's own context. */
  play: (entry: VideoEntry) => void
  /** Play several (a selection) as their own queue. */
  playMany?: (entries: VideoEntry[]) => void
  /** Filter the list to one creator's videos: offered as "More by…" for a video that names one. */
  showCreator?: (name: string) => void
  /**
   * Offer Rename… and Delete… for videos from a library folder. The list
   * then renders RenameEntryModal and DeleteEntriesModal too.
   */
  files?: boolean
}) {
  const library = useLibraryStore()
  const playback = usePlaybackStore()
  const plStore = usePlaylistStore()
  const ui = useUiStore()

  const ctx = ref<CtxMenu | null>(null)
  /** The video whose Info & tags dialog is open. */
  const infoEntry = ref<VideoEntry | null>(null)
  /** Videos waiting for a name for the new playlist they will go into. */
  const newPlaylistFor = ref<VideoEntry[] | null>(null)
  /** Videos whose Tags dialog is open. */
  const tagsFor = ref<VideoEntry[] | null>(null)
  /** The video whose Rename dialog is open. */
  const renameFor = ref<VideoEntry | null>(null)
  /** Videos whose Delete dialog is open. */
  const deleteFor = ref<VideoEntry[] | null>(null)

  function setStar(entries: VideoEntry[], on: boolean) {
    for (const e of entries) {
      if (e.starred !== on)
        library.toggleStar(e)
    }
    const n = entries.length
    toast(on ? (n === 1 ? 'Starred' : `Starred ${n} videos`) : (n === 1 ? 'Unstarred' : `Unstarred ${n} videos`), {
      icon: on ? 'i-carbon-star-filled' : 'i-carbon-star',
      key: 'star',
    })
  }

  function inPlaylist(pl: Playlist, entries: VideoEntry[]) {
    return entries.every(e => plStore.isInPlaylist(pl.id, e.name))
  }

  function togglePlaylist(pl: Playlist, entries: VideoEntry[]) {
    if (inPlaylist(pl, entries)) {
      for (const e of entries)
        plStore.removeFromPlaylist(pl.id, e.name)
      toast(`Removed from ${pl.name}`, { icon: 'i-carbon-playlist', key: 'playlist' })
    }
    else {
      for (const e of entries)
        plStore.addToPlaylist(pl.id, e.name)
      toast(`Added to ${pl.name}`, {
        detail: entries.length === 1 ? entries[0].basename : plural(entries.length, 'video'),
        icon: 'i-carbon-playlist',
        key: 'playlist',
        action: { label: 'Open', run: () => ui.openView('playlists') },
      })
    }
  }

  function playlistItems(entries: VideoEntry[]): MenuItem[] {
    return [
      ...plStore.playlists.map(pl => ({
        label: pl.id === 'favorites' ? 'Favorites' : pl.name,
        icon: pl.id === 'favorites' ? 'i-carbon-favorite' : 'i-carbon-playlist',
        checked: inPlaylist(pl, entries),
        run: () => togglePlaylist(pl, entries),
      })),
      { separator: true },
      { label: 'New playlist…', icon: 'i-carbon-add', run: () => (newPlaylistFor.value = entries) },
    ]
  }

  /**
   * Videos onto the media wall or into the slideshow, the way their own
   * "Add from library" puts them there, so they stay after a restart.
   * Audio tracks and a plugin's streams can't go (the menu leaves them out).
   */
  function addToStage(where: 'wall' | 'slideshow', entries: VideoEntry[]) {
    const videos = entries.filter(pickable)
    const n = where === 'wall' ? useMediaWallStore().addFromLibrary(videos).length : useSlideshowStore().addFromLibrary(videos)
    const name = where === 'wall' ? 'the wall' : 'the slideshow'
    if (!n) {
      toast.error(`Could not add to ${name}`, { detail: 'The file can\'t be read right now.' })
      return
    }
    toast(`Added to ${name}`, {
      detail: n === 1 && videos.length === 1 ? videos[0].basename : plural(n, 'video'),
      icon: where === 'wall' ? 'i-carbon-grid' : 'i-carbon-image',
      key: 'stage-add',
      action: ui.view === where ? undefined : { label: 'Open', run: () => ui.openView(where) },
    })
  }

  async function toggleTag(entries: VideoEntry[], tag: string, on: boolean) {
    try {
      await library.editTags(entries, on ? [tag] : [], on ? [] : [tag])
      toast(on ? `Tagged ${tag}` : `Removed ${tag}`, {
        detail: entries.length === 1 ? entries[0].basename : plural(entries.length, 'video'),
        icon: 'i-carbon-tag',
        key: 'tags',
      })
    }
    catch {
      toast.error('Could not save tags')
    }
  }

  /**
   * Quick tagging from the menu: the tags these videos already have, then
   * the library's most used, ticked when every target has it. Anything
   * longer than a short list belongs in the Tags dialog.
   */
  function tagItems(entries: VideoEntry[]): MenuItem[] {
    const QUICK = 10
    const own = new Map<string, number>()
    for (const e of entries) {
      for (const t of manualTags(e))
        own.set(t, (own.get(t) ?? 0) + 1)
    }
    const names = [...own].sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, QUICK)
    for (const t of tagCounts(library.videos, { auto: false })) {
      if (names.length >= QUICK)
        break
      if (!own.has(t.tag))
        names.push(t.tag)
    }
    return [
      ...names.map((tag): MenuItem => {
        const all = own.get(tag) === entries.length
        return { label: tag, icon: 'i-carbon-tag', checked: all, run: () => void toggleTag(entries, tag, !all) }
      }),
      ...(names.length ? [{ separator: true } as MenuItem] : []),
      { label: names.length ? 'Edit tags…' : 'Add tags…', icon: 'i-carbon-tag-edit', run: () => (tagsFor.value = entries) },
    ]
  }

  async function copyName(entry: VideoEntry) {
    try {
      await navigator.clipboard.writeText(entry.name)
      toast('File name copied', { icon: 'i-carbon-copy', key: 'copy' })
    }
    catch {
      toast.error('Clipboard is not available')
    }
  }

  function menuFor(targets: VideoEntry[], at: { x: number, y: number }, extra: MenuItem[] = []): MenuItem[] {
    const one = targets.length === 1 ? targets[0] : null
    const allStarred = targets.every(t => t.starred)
    const stageable = targets.filter(pickable)
    const items: MenuItem[] = []
    if (!one)
      items.push({ heading: true, label: `${targets.length} selected` })
    items.push(
      { label: 'Play', icon: 'i-carbon-play-filled-alt', run: () => (one ? opts.play(one) : opts.playMany?.(targets)) },
      { label: 'Play next', icon: 'i-carbon-skip-forward', run: () => playback.playNextInQueue(targets) },
      { label: 'Add to queue', icon: 'i-carbon-list-boxes', run: () => playback.addToQueue(targets) },
      { separator: true },
      // The menu closes after an item runs, so the playlist list opens on the next tick in its place.
      { label: 'Add to playlist', submenu: true, icon: 'i-carbon-playlist', run: () => setTimeout(() => (ctx.value = { ...at, items: [{ heading: true, label: 'Add to playlist' }, ...playlistItems(targets)] })) },
      ...(stageable.length
        ? [
            { label: 'Add to the wall', icon: 'i-carbon-grid', run: () => addToStage('wall', stageable) },
            { label: 'Add to the slideshow', icon: 'i-carbon-image', run: () => addToStage('slideshow', stageable) },
          ]
        : []),
      { label: allStarred ? 'Unstar' : 'Star', icon: allStarred ? 'i-carbon-star-filled' : 'i-carbon-star', run: () => setStar(targets, !allStarred) },
      { label: 'Tags', submenu: true, icon: 'i-carbon-tag', run: () => setTimeout(() => (ctx.value = { ...at, items: [{ heading: true, label: 'Tags' }, ...tagItems(targets)] })) },
    )
    if (one) {
      items.push(
        { separator: true },
        { label: 'Info & tags…', icon: 'i-carbon-tag-edit', run: () => (infoEntry.value = one) },
        { label: 'Copy file name', icon: 'i-carbon-copy', run: () => void copyName(one) },
        ...showInFolderItem(one),
      )
      if (one.hasScript)
        items.push({ label: 'Share card…', icon: 'i-carbon-image', run: () => (ui.shareCard = { kind: 'entry', entry: one }) })
      const by = opts.showCreator && creatorOf(one)
      if (by)
        items.push({ label: `More by ${by}`, icon: 'i-carbon-user', run: () => opts.showCreator!(by) })
    }
    else {
      // Who made them, the date, the rating, for all at once (BulkInfoModal, mounted once for every list).
      items.push({ separator: true }, { label: `Edit info for ${targets.length} videos…`, icon: 'i-carbon-tag-edit', run: () => (bulkInfoFor.value = targets) })
    }
    if (opts.files)
      items.push(...fileItems(targets))
    if (extra.length)
      items.push({ separator: true }, ...extra)
    // What plugins add (library.menu): last, each plugin's under its name.
    const plugins = usePluginStore()
    items.push(...pluginMenuEntries(plugins.menuGroups.map(p => ({ name: p.manifest.name, items: p.menu ?? [], plugin: p })), targets.length, {
      run: (g, item) => void plugins.runMenuItem(g.plugin, item, targets),
      open: sub => setTimeout(() => (ctx.value = { ...at, items: sub })),
    }))
    return items
  }

  /**
   * Rename… and Delete scripts… (one video) and Delete…, for videos whose
   * files the library can change, and in the desktop app Convert to H.264…
   * for those known not to play here (their card names the codec).
   */
  function fileItems(targets: VideoEntry[]): MenuItem[] {
    if (!targets.length || !targets.every(t => library.canChangeFiles(t)))
      return []
    const convert = useConvertStore()
    const music = useMusicScriptStore()
    const bare = targets.filter(music.canScript)
    const unplayable = targets.filter(t => !!codecNotes.get(t.name) && convert.canConvert(t))
    return [
      { separator: true },
      ...(unplayable.length
        ? [{ label: unplayable.length === 1 ? 'Convert to H.264…' : `Convert ${unplayable.length} to H.264…`, icon: 'i-carbon-video-chat', run: () => convert.openFor(unplayable) }]
        : []),
      ...(bare.length
        ? [{ label: bare.length === 1 ? 'Make a script from the music…' : `Make ${bare.length} scripts from the music…`, icon: 'i-carbon-music', run: () => music.openFor(bare) }]
        : []),
      ...(targets.length === 1 ? [{ label: 'Rename…', icon: 'i-carbon-edit', run: () => (renameFor.value = targets[0]) }] : []),
      // Some of its scripts, a take at a time (DeleteScriptsModal, mounted once for every list).
      ...(targets.length === 1 && canDeleteScripts(targets[0])
        ? [{ label: 'Delete scripts…', icon: 'i-carbon-chart-line', danger: true, run: () => (deleteScriptsFor.value = { entry: targets[0], keys: [] }) }]
        : []),
      { label: 'Delete…', icon: 'i-carbon-trash-can', danger: true, run: () => (deleteFor.value = targets) },
    ]
  }

  function openMenu(e: MouseEvent, targets: VideoEntry[], extra: MenuItem[] = []) {
    const at = { x: e.clientX, y: e.clientY }
    ctx.value = { ...at, items: menuFor(targets, at, extra) }
  }

  return { ctx, infoEntry, newPlaylistFor, tagsFor, renameFor, deleteFor, setStar, playlistItems, tagItems, addToStage, menuFor, openMenu, copyName }
}
