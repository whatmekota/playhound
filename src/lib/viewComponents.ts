import type { Component } from 'vue'
import type { InspectorId, ViewId } from './views'
import { defineAsyncComponent } from 'vue'
import DeviceInspector from '~/components/inspectors/DeviceInspector.vue'
import MotionInspector from '~/components/inspectors/MotionInspector.vue'
import QueueInspector from '~/components/inspectors/QueueInspector.vue'
import ScriptsInspector from '~/components/inspectors/ScriptsInspector.vue'
import EroScriptsView from '~/components/views/EroScriptsView.vue'
import LibraryView from '~/components/views/LibraryView.vue'
import OrganizerView from '~/components/views/OrganizerView.vue'
import PlaylistsView from '~/components/views/PlaylistsView.vue'
import PluginStageView from '~/components/views/PluginStageView.vue'

/**
 * The views and panels that are not where most sessions start: each its own
 * chunk, loaded when first opened (the shell fetches them ahead at a quiet
 * moment: preloadLazyViews). The four kept-alive views, the Device, Motion,
 * Scripts and Queue panels and a plugin's page stay in the main chunk.
 */
const loaders: (() => Promise<unknown>)[] = []
function lazy<T extends Component>(load: () => Promise<{ default: T }>): Component {
  loaders.push(load)
  return defineAsyncComponent(load)
}
const BackupInspector = lazy(() => import('~/components/inspectors/BackupInspector.vue'))
const BinauralInspector = lazy(() => import('~/components/inspectors/BinauralInspector.vue'))
const BookmarksInspector = lazy(() => import('~/components/inspectors/BookmarksInspector.vue'))
const DirectorInspector = lazy(() => import('~/components/inspectors/DirectorInspector.vue'))
const FaceInspector = lazy(() => import('~/components/inspectors/FaceInspector.vue'))
const HeadsetInspector = lazy(() => import('~/components/inspectors/HeadsetInspector.vue'))
const HypnoInspector = lazy(() => import('~/components/inspectors/HypnoInspector.vue'))
const LibraryInspector = lazy(() => import('~/components/inspectors/LibraryInspector.vue'))
const PlaylistsInspector = lazy(() => import('~/components/inspectors/PlaylistsInspector.vue'))
const PluginsInspector = lazy(() => import('~/components/inspectors/PluginsInspector.vue'))
const ProgrammeInspector = lazy(() => import('~/components/inspectors/ProgrammeInspector.vue'))
const RemoteInspector = lazy(() => import('~/components/inspectors/RemoteInspector.vue'))
const RulesInspector = lazy(() => import('~/components/inspectors/RulesInspector.vue'))
const ClipsView = lazy(() => import('~/components/views/ClipsView.vue'))
const MediaWallView = lazy(() => import('~/components/views/MediaWallView.vue'))
const SlideshowView = lazy(() => import('~/components/views/SlideshowView.vue'))
const StatsView = lazy(() => import('~/components/views/StatsView.vue'))

/** Fetch the lazy chunks now, so opening one later is immediate. A failure here is tried again on opening. */
export function preloadLazyViews() {
  for (const load of loaders)
    void load().catch(() => {})
}

/**
 * Component for each registry id. Every one of these takes no props and emits
 * nothing: they read and drive the stores directly, so the shell can mount any
 * of them anywhere. The player view is special-cased by the shell (the video
 * element has to survive view switches), so it is not listed here.
 */
export const VIEW_COMPONENTS: Record<Exclude<ViewId, 'player'>, Component> = {
  library: LibraryView,
  playlists: PlaylistsView,
  clips: ClipsView,
  wall: MediaWallView,
  slideshow: SlideshowView,
  eroscripts: EroScriptsView,
  organizer: OrganizerView,
  stats: StatsView,
  plugin: PluginStageView,
}

export const INSPECTOR_COMPONENTS: Record<InspectorId, Component> = {
  'library-panel': LibraryInspector,
  'playlists-panel': PlaylistsInspector,
  'programme': ProgrammeInspector,
  'rules': RulesInspector,
  'face': FaceInspector,
  'queue': QueueInspector,
  'scripts': ScriptsInspector,
  'bookmarks': BookmarksInspector,
  'device': DeviceInspector,
  'motion': MotionInspector,
  'remote': RemoteInspector,
  'headset': HeadsetInspector,
  'binaural': BinauralInspector,
  'hypno': HypnoInspector,
  'director': DirectorInspector,
  'backup': BackupInspector,
  'plugins': PluginsInspector,
}
