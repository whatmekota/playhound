import type { ComputedRef } from 'vue'
import type { MediaRef, SetupBase } from '~/lib/mediaSetups'
import type { WallSetup } from '~/stores/mediaWall'
import type { SlideshowSetup } from '~/stores/slideshow'
import { computed } from 'vue'
import { mediaCount, originOf } from '~/lib/mediaSetups'
import { useMediaWallStore } from '~/stores/mediaWall'
import { useSlideshowStore } from '~/stores/slideshow'
import { toast } from './useToast'

export type SetupKind = 'wall' | 'slideshow'

/** A saved setup as the lists show it. */
export interface SetupRow {
  id: string
  name: string
  savedAt: number
  /** Tiles or slides. */
  count: number
  /** How many of its pictures and clips came from the disk (gone after a restart). */
  disk: number
}

export interface SetupActions {
  kind: SetupKind
  /** "wall", "slideshow". */
  noun: string
  /** "tile", "slide". */
  unit: string
  rows: ComputedRef<SetupRow[]>
  /** Something to save: the wall or slideshow isn't empty. */
  canSave: ComputedRef<boolean>
  save: (name: string) => void
  overwrite: (id: string) => void
  rename: (id: string, name: string) => void
  remove: (id: string) => void
  load: (id: string) => void
}

/** What the two stores have in common, so the rest is written once. */
interface Ops {
  list: () => (SetupBase & { items: MediaRef[], overlays?: MediaRef[] })[]
  count: () => number
  save: (name: string) => SetupBase
  overwrite: (id: string) => SetupBase | null
  rename: (id: string, name: string) => void
  remove: (id: string) => { setup: SetupBase, index: number } | null
  put: (s: SetupBase, index?: number) => void
  load: (id: string) => { load: { dropped: MediaRef[], gone: number, waiting: number }, previous: SetupBase } | null
  apply: (s: SetupBase) => void
}

function opsFor(kind: SetupKind, bounds?: () => { w: number, h: number }): Ops {
  if (kind === 'wall') {
    const w = useMediaWallStore()
    return {
      list: () => w.setups.value,
      count: () => w.items.value.length,
      save: w.saveSetup,
      overwrite: w.overwriteSetup,
      rename: w.renameSetup,
      remove: w.deleteSetup,
      put: (s, i) => w.putSetup(s as WallSetup, i),
      load: id => w.loadSetup(id, bounds?.()),
      apply: s => w.apply(s as WallSetup),
    }
  }
  const s = useSlideshowStore()
  return {
    list: () => s.setups.value,
    count: () => s.items.length + s.overlays.length,
    save: s.saveSetup,
    overwrite: s.overwriteSetup,
    rename: s.renameSetup,
    remove: s.deleteSetup,
    put: (x, i) => s.putSetup(x as SlideshowSetup, i),
    load: s.loadSetup,
    apply: x => s.apply(x as SlideshowSetup),
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** "2 clips from your disk", and how many that is (for the verb). */
function fromDisk(items: readonly MediaRef[]) {
  const disk = items.filter(i => originOf(i) === 'disk')
  return { n: disk.length, text: `${cap(mediaCount(disk))} from your disk` }
}

/**
 * Saving, loading, renaming and deleting saved media walls or slideshows,
 * with the toasts that say what happened (and undo it). The views' setup
 * lists and the audio stage's empty state share these.
 *
 * `bounds`: the wall's size, so a wall saved on a bigger screen is scaled to fit.
 */
export function useSetupActions(kind: SetupKind, opts: { bounds?: () => { w: number, h: number } } = {}): SetupActions {
  const ops = opsFor(kind, opts.bounds)
  const key = `setup-${kind}`

  const rows = computed<SetupRow[]>(() => ops.list().map(s => ({
    id: s.id,
    name: s.name,
    savedAt: s.savedAt,
    count: s.items.length,
    disk: [...s.items, ...(s.overlays ?? [])].filter(i => originOf(i) === 'disk').length,
  })))

  const canSave = computed(() => ops.count() > 0)

  /** Said after saving: what won't be there after a restart. */
  function diskNote(id: string) {
    const s = ops.list().find(x => x.id === id)
    const d = fromDisk(s ? [...s.items, ...(s.overlays ?? [])] : [])
    return d.n ? `${d.text} only ${d.n === 1 ? 'stays' : 'stay'} in it until playhound closes.` : undefined
  }

  function save(name: string) {
    const s = ops.save(name)
    toast.success(`Saved "${s.name}"`, { icon: 'i-carbon-bookmark', key, detail: diskNote(s.id), wrap: true, duration: 5000 })
  }

  function overwrite(id: string) {
    const before = ops.overwrite(id)
    if (!before)
      return
    toast.success(`Saved over "${before.name}"`, {
      icon: 'i-carbon-save',
      key,
      detail: diskNote(id),
      wrap: true,
      duration: 6000,
      action: { label: 'Undo', run: () => ops.put(before) },
    })
  }

  function remove(id: string) {
    const gone = ops.remove(id)
    if (!gone)
      return
    toast(`Deleted "${gone.setup.name}"`, {
      icon: 'i-carbon-trash-can',
      key,
      duration: 6000,
      action: { label: 'Undo', run: () => ops.put(gone.setup, gone.index) },
    })
  }

  function load(id: string) {
    const name = ops.list().find(s => s.id === id)?.name ?? ''
    const done = ops.load(id)
    if (!done)
      return
    const { load: got, previous } = done
    const notes: string[] = []
    if (got.dropped.length) {
      const d = fromDisk(got.dropped)
      notes.push(`${d.text} ${d.n === 1 ? 'wasn\'t' : 'weren\'t'} saved: files from the disk only last until playhound closes.`)
    }
    if (got.gone)
      notes.push(`${got.gone} ${got.gone === 1 ? 'video isn\'t' : 'videos aren\'t'} in your library any more.`)
    if (got.waiting)
      notes.push(`${got.waiting} ${got.waiting === 1 ? 'video shows' : 'videos show'} once your library is open.`)
    const undo = { label: 'Undo', run: () => ops.apply(previous) }
    if (notes.length)
      toast.warn(`Loaded "${name}"`, { icon: 'i-carbon-bookmark', key, detail: notes.join(' '), wrap: true, duration: 9000, action: undo })
    else
      toast.success(`Loaded "${name}"`, { icon: 'i-carbon-bookmark', key, duration: 5000, action: undo })
  }

  return { kind, noun: kind, unit: kind === 'wall' ? 'tile' : 'slide', rows, canSave, save, overwrite, rename: ops.rename, remove, load }
}
