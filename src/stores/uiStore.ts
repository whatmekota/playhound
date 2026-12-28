import type { FloatingId, InspectorId, ViewId } from '~/lib/views'
import type { VideoEntry } from '~/stores/libraryStore'
/**
 * Shell state: which view owns the stage, which inspectors are open, which
 * floating windows and dialogs are up. Persisted, so a reload comes back to
 * the same layout.
 *
 * Components never reach into the shell's template; they call these actions
 * (`ui.openView('library')`, `ui.openInspector('device')`) instead.
 */
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { flushOnLeave, laterWrite } from '~/lib/laterWrite'
import { findView, isFloatingId } from '~/lib/views'

/** What a share card is made of: the scripts loaded now, or a library video's. */
export type ShareCardTarget = { kind: 'loaded' } | { kind: 'entry', entry: VideoEntry }

const LS_KEY = 'ph:ui.shell'

interface Persisted {
  view?: ViewId
  pluginView?: string | null
  inspector?: InspectorId | null
  pinned?: InspectorId | null
  drawerWidth?: number
  pinnedHeight?: number
  floating?: FloatingId[]
  navExpanded?: boolean
  railHidden?: string[]
}

function load(): Persisted {
  try { return JSON.parse(localStorage.getItem(LS_KEY) ?? '{}') }
  catch { return {} }
}

/** How long the shell state rests before it is written. */
export const PERSIST_MS = 200

export const DRAWER_MIN = 280
export const DRAWER_MAX = 640

export const useUiStore = defineStore('ui', () => {
  const saved = load()
  const validView = (id: unknown): id is ViewId => typeof id === 'string' && findView(id as ViewId)?.kind === 'view'
  const validInspector = (id: unknown): id is InspectorId => typeof id === 'string' && findView(id as InspectorId)?.kind === 'inspector'

  /** What the main stage shows. */
  const view = ref<ViewId>(validView(saved.view) ? saved.view : 'player')
  /** With view 'plugin': whose page. */
  const pluginView = ref<string | null>(typeof saved.pluginView === 'string' ? saved.pluginView : null)
  /** The view before the current one, for "back". */
  const previousView = ref<ViewId>('library')
  /** Active inspector in the right drawer (null = drawer closed). */
  const inspector = ref<InspectorId | null>(validInspector(saved.inspector) ? saved.inspector : null)
  /** Inspector pinned above the active one. */
  const pinned = ref<InspectorId | null>(validInspector(saved.pinned) ? saved.pinned : null)
  const drawerWidth = ref(Math.max(DRAWER_MIN, Math.min(DRAWER_MAX, saved.drawerWidth ?? 340)))
  /** Pinned inspector's share of the drawer height, in percent. */
  const pinnedHeight = ref(Math.max(20, Math.min(80, saved.pinnedHeight ?? 45)))
  /**
   * Open floating windows: the emulator, Kerfus, plugins' (`plugin:<id>`). A
   * plugin's stays listed while its plugin loads, and shows once the plugin
   * has said what goes in it (pluginStore drops it when the plugin is
   * switched off or removed).
   */
  const floating = ref<FloatingId[]>(Array.isArray(saved.floating) ? [...new Set(saved.floating.filter(isFloatingId))] : [])
  /** Left nav shows labels next to icons. */
  const navExpanded = ref(saved.navExpanded ?? false)

  /**
   * Tool panels and windows left off the right rail ("Customise" at its
   * foot). They are only out of sight: the palette and their keys still open
   * them, and one that is open shows on the rail for as long as it is.
   */
  const railHidden = ref<string[]>(Array.isArray(saved.railHidden) ? [...new Set(saved.railHidden.filter((id): id is string => typeof id === 'string'))] : [])
  function setRailHidden(id: string, hidden: boolean) {
    const i = railHidden.value.indexOf(id)
    if (hidden && i < 0)
      railHidden.value.push(id)
    else if (!hidden && i >= 0)
      railHidden.value.splice(i, 1)
  }

  // Transient UI — not persisted.
  const paletteOpen = ref(false)
  const shortcutsOpen = ref(false)
  const settingsOpen = ref(false)
  /** A Settings section to open at, picked up (and cleared) by the modal. */
  const settingsSection = ref<string | null>(null)
  /** The first-run setup is up: on a fresh install's first start, or from Settings. */
  const setupOpen = ref(false)
  /** "Play a link…": paste a link to stream. */
  const playLinkOpen = ref(false)
  /**
   * The Downloads page is up. A page now, not a dialog: opening it opens its
   * view, closing it goes back to the one before. Kept as a flag for the
   * places that open it (a failed download's message, the palette).
   */
  const downloadsOpen = computed({
    get: () => view.value === 'downloads',
    set: (open: boolean) => {
      if (open)
        openView('downloads')
      else if (view.value === 'downloads')
        openView(previousView.value === 'downloads' ? 'library' : previousView.value)
    },
  })
  /** "Share card…": the dialog is open for this. */
  const shareCard = shallowRef<ShareCardTarget | null>(null)
  /** A file is being dragged over the window. */
  const dragging = ref(false)

  const drawerOpen = computed(() => inspector.value !== null || pinned.value !== null)
  /** The player is on stage; anywhere else it shrinks to the mini player. */
  const onPlayer = computed(() => view.value === 'player')

  function openView(id: ViewId) {
    if (view.value !== id)
      previousView.value = view.value
    view.value = id
  }

  /** Put a plugin's page on the stage. */
  function openPluginView(id: string) {
    pluginView.value = id
    openView('plugin')
  }

  /** Toggle between the player and whatever was open before it. */
  function togglePlayerView() {
    openView(view.value === 'player' ? previousView.value : 'player')
  }

  /** Open an inspector; clicking the open one again closes it. */
  function toggleInspector(id: InspectorId) {
    if (pinned.value === id) {
      // Clicking the pinned one's icon focuses it as the active panel.
      pinned.value = null
      inspector.value = id
      return
    }
    inspector.value = inspector.value === id ? null : id
  }

  function openInspector(id: InspectorId) {
    if (pinned.value === id)
      return
    inspector.value = id
  }

  function closeInspector(id?: InspectorId) {
    if (!id || inspector.value === id)
      inspector.value = null
    if (id && pinned.value === id)
      pinned.value = null
  }

  function togglePin(id: InspectorId) {
    if (pinned.value === id) {
      pinned.value = null
      inspector.value ??= id
      return
    }
    pinned.value = id
    if (inspector.value === id)
      inspector.value = null
  }

  function toggleFloating(id: FloatingId) {
    const i = floating.value.indexOf(id)
    if (i >= 0)
      floating.value.splice(i, 1)
    else
      floating.value.push(id)
  }

  function isFloatingOpen(id: FloatingId) {
    return floating.value.includes(id)
  }

  function openFloating(id: FloatingId) {
    if (!floating.value.includes(id))
      floating.value.push(id)
  }

  function closeFloating(id: FloatingId) {
    const i = floating.value.indexOf(id)
    if (i >= 0)
      floating.value.splice(i, 1)
  }

  /** Any registry id: views switch the stage, inspectors toggle, floating windows toggle. */
  function activate(id: ViewId | InspectorId | FloatingId) {
    const def = findView(id)
    if (!def) {
      // A plugin's window isn't in the registry; its id says what it is.
      if (isFloatingId(id))
        toggleFloating(id)
      return
    }
    if (def.kind === 'view')
      openView(id as ViewId)
    else if (def.kind === 'inspector')
      toggleInspector(id as InspectorId)
    else
      toggleFloating(id as FloatingId)
  }

  // Written once the layout has rested, not on each pointer move of the
  // drawer's resize handle; and at once when the page goes away.
  const persist = laterWrite(() => {
    const p: Persisted = {
      view: view.value,
      pluginView: pluginView.value,
      inspector: inspector.value,
      pinned: pinned.value,
      drawerWidth: drawerWidth.value,
      pinnedHeight: pinnedHeight.value,
      floating: floating.value,
      navExpanded: navExpanded.value,
      railHidden: railHidden.value,
    }
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(p))
    }
    catch {
      // Storage full or refused: the layout is simply not remembered.
    }
  }, PERSIST_MS)
  flushOnLeave(persist)
  watch(
    [view, pluginView, inspector, pinned, drawerWidth, pinnedHeight, floating, navExpanded, railHidden],
    persist.touch,
    { deep: true },
  )

  return {
    view,
    pluginView,
    openPluginView,
    previousView,
    inspector,
    pinned,
    drawerWidth,
    pinnedHeight,
    floating,
    navExpanded,
    railHidden,
    setRailHidden,
    paletteOpen,
    shortcutsOpen,
    settingsOpen,
    settingsSection,
    setupOpen,
    playLinkOpen,
    downloadsOpen,
    shareCard,
    dragging,
    drawerOpen,
    onPlayer,
    openView,
    togglePlayerView,
    toggleInspector,
    openInspector,
    closeInspector,
    togglePin,
    toggleFloating,
    isFloatingOpen,
    openFloating,
    closeFloating,
    activate,
  }
})
