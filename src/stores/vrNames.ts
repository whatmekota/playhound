import type { VideoEntry } from './libraryStore'
/**
 * Library → Name VR videos for DeoVR…: the library's VR videos whose names a
 * headset player can't read (lib/vrNames), each with the tag it would get and
 * why, then renamed with their scripts and subtitles the way the library's
 * Rename… does it (stores/libraryFiles), so what playhound keeps by name goes
 * with them. DeoVR, HereSphere and the phvr plugin's feeds then show them in VR.
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { blobSource } from '~/lib/mp4Audio'
import { stemOf } from '~/lib/renamePlan'
import { hasVrTag, readVideoSize, taggedName, vrNameFix } from '~/lib/vrNames'
import { renameVideo } from './libraryFiles'
import { useLibraryStore } from './libraryStore'
import { usePlayerStore } from './playerStore'

export interface VrNameItem {
  entry: VideoEntry
  /** Its name when found. */
  name: string
  /** The name it gets. */
  to: string
  tag: string
  why: string
  /** Ticked to be renamed. */
  pick: boolean
  state: 'waiting' | 'renaming' | 'done' | 'failed'
  error?: string
}

/** Read from the file when the library hasn't its size yet: MP4 and MOV keep it in their index. */
const READS_SIZE = /\.(?:mp4|m4v|mov)$/i

export const useVrNamesStore = defineStore('vrNames', () => {
  const open = ref(false)
  const scanning = ref(false)
  const renaming = ref(false)
  const looked = ref(0)
  const total = ref(0)
  const items = ref<VrNameItem[]>([])
  let scanRun = 0

  const picked = computed(() => items.value.filter(i => i.pick && i.state !== 'done'))
  const doneCount = computed(() => items.value.filter(i => i.state === 'done').length)

  /** Every video the library may rename, looked at in turn: its name, the VR view set for it, its shape. */
  async function scan() {
    const library = useLibraryStore()
    const player = usePlayerStore()
    const run = ++scanRun
    scanning.value = true
    items.value = []
    const list = library.videos.filter(e => library.canChangeFiles(e))
    total.value = list.length
    looked.value = 0
    try {
      for (const entry of list) {
        if (run !== scanRun)
          return
        looked.value++
        if (hasVrTag(entry.name))
          continue
        const choice = player.vrChoiceOf(entry.name)
        let size = entry.width && entry.height ? { width: entry.width, height: entry.height } : null
        if (!size && choice?.on !== false && READS_SIZE.test(entry.name))
          size = await readVideoSize(blobSource(entry.file)).catch(() => null)
        const fix = vrNameFix(entry.name, size, choice)
        if (fix)
          items.value.push({ entry, name: entry.name, to: taggedName(entry.name, fix.tag), tag: fix.tag, why: fix.why, pick: true, state: 'waiting' })
      }
    }
    finally {
      if (run === scanRun)
        scanning.value = false
    }
  }

  function openScan() {
    open.value = true
    void scan()
  }

  /** Rename the ticked ones, one after another; one that fails doesn't stop the rest. */
  async function apply() {
    if (renaming.value || scanning.value)
      return
    renaming.value = true
    try {
      for (const it of picked.value) {
        it.state = 'renaming'
        it.error = undefined
        try {
          const to = await renameVideo(it.entry, stemOf(it.to))
          if (to === null) {
            // The user kept unsaved edits to the playing video's script: that one, and the rest, wait.
            it.state = 'waiting'
            break
          }
          it.to = to
          it.state = 'done'
        }
        catch (err) {
          it.state = 'failed'
          it.error = (err as Error)?.message ?? String(err)
        }
      }
    }
    finally {
      renaming.value = false
    }
  }

  function close() {
    if (renaming.value)
      return
    open.value = false
    scanRun++
    scanning.value = false
  }

  return { open, scanning, renaming, looked, total, items, picked, doneCount, scan, openScan, apply, close }
})
