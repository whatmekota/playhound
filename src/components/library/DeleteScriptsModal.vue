<script setup lang="ts">
import type { TakeChoice } from '~/lib/scriptTakes'
import type { PlannedTake } from '~/stores/libraryFiles'
import { computed, ref, watch } from 'vue'
import UiBadge from '~/components/ui/UiBadge.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiModal from '~/components/ui/UiModal.vue'
import { toast } from '~/composables/useToast'
import { formatSize, plural } from '~/lib/entryInfo'
import { deletesToBin } from '~/lib/fsDelete'
import { videoMetaDb } from '~/lib/idb'
import { isAndroidApp } from '~/lib/platform'
import { readTakeChoice, takeLabel, withMainTake } from '~/lib/scriptTakes'
import { deleteScripts, mainTakeAfter, scriptTakesOf } from '~/stores/libraryFiles'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { useScriptStore } from '~/stores/scriptStore'
import { deleteScriptsFor } from './scriptDelete'

/**
 * Delete some of a video's scripts: each take (the main script, an
 * alternate) with its own axis files. Opened from a take in the Scripts
 * panel (that take ticked) or Delete scripts… in a video's menu. Says what
 * goes, whether it can be got back, and which take plays as the main
 * script after (stores/libraryFiles).
 */
const library = useLibraryStore()
const playback = usePlaybackStore()
const scripts = useScriptStore()

const busy = ref(false)
const picked = ref<Set<string>>(new Set())

const entry = computed(() => deleteScriptsFor.value?.entry ?? null)

/**
 * The video's take choice (the main take picked in the Scripts panel, names
 * given there), so takes are called here what they are called there. The
 * playing video's is the script store's; another's is read from its info.
 */
const savedChoice = ref<TakeChoice>({ mainTake: null, names: {} })
const playingThis = computed(() => !!entry.value && scripts.tweakVideo === entry.value.name && playback.currentEntry?.name === entry.value.name)
const choice = computed(() => (playingThis.value ? scripts.takeChoice : savedChoice.value))
const nameOf = (t: Pick<PlannedTake, 'id'>) => choice.value.names[t.id]

// Those that can't go (another video's too) at the end.
const takes = computed<PlannedTake[]>(() => withMainTake(scriptTakesOf(entry.value), choice.value.mainTake).sort((a, b) => Number(!a.own.length) - Number(!b.own.length)))

watch(deleteScriptsFor, (d) => {
  if (d)
    picked.value = new Set(d.keys.filter(k => takes.value.some(t => t.key === k && t.own.length)))
  savedChoice.value = { mainTake: null, names: {} }
  if (d && !playingThis.value) {
    void videoMetaDb.get(d.entry.name).then((m) => {
      if (deleteScriptsFor.value === d)
        savedChoice.value = readTakeChoice(m)
    }).catch(() => {})
  }
})

const open = computed({
  get: () => !!deleteScriptsFor.value,
  set: (v) => {
    if (!v && !busy.value)
      deleteScriptsFor.value = null
  },
})

function toggle(t: PlannedTake) {
  if (!t.own.length || busy.value)
    return
  const next = new Set(picked.value)
  if (next.has(t.key))
    next.delete(t.key)
  else
    next.add(t.key)
  picked.value = next
}

const chosen = computed(() => takes.value.filter(t => picked.value.has(t.key)))
const files = computed(() => chosen.value.flatMap(t => t.own))
const playing = computed(() => !!entry.value && !!playback.currentEntry && playback.currentEntry.name === entry.value.name)

/** The files of this video that are loaded now, by the take that plays them. */
const loaded = computed(() => (playing.value ? scripts.scripts : []))
const isOn = (t: PlannedTake) => loaded.value.some(s => s.enabled && !!s.file && t.files.includes(s.file))
const edited = computed(() => loaded.value.some(s => s.edited && !!s.file && files.value.includes(s.file)))

/** What plays as the main script once these are gone, when the main take is among them. */
const after = computed(() => {
  const e = entry.value
  if (!e || !chosen.value.some(t => t.main))
    return null
  const left = takes.value.length - chosen.value.length
  if (!left)
    return 'The video stays in the library with no scripts.'
  const next = mainTakeAfter(e, files.value)
  return next
    ? `“${takeLabel({ main: false, name: next.name, id: next.id }, nameOf(next))}” plays as the main script after this.`
    : 'No take is left to play as the main script: pick one in the Scripts panel to play it.'
})

// Asked of every file it could delete, so the answer stays put while takes are ticked.
const toBin = computed(() => deletesToBin(takes.value.flatMap(t => t.own).map(f => ({ path: library.diskPathOfFile(f) }))))

const title = computed(() => (entry.value ? `Delete scripts of “${entry.value.basename}”?` : 'Delete scripts?'))
const subtitle = computed(() => {
  if (toBin.value)
    return 'They go to the Recycle Bin, where you can restore them.'
  return isAndroidApp
    ? 'They are deleted from the phone for good: there is no bin to restore them from.'
    : 'They are deleted for good: there is no bin to restore them from.'
})

async function confirm() {
  const e = entry.value
  if (!e || busy.value || !files.value.length)
    return
  busy.value = true
  const names = chosen.value.map(t => takeLabel(t, nameOf(t)))
  const hadMain = chosen.value.some(t => t.main)
  try {
    const r = await deleteScripts(e, files.value)
    if (r.failed.length) {
      toast.error(`Could not delete ${plural(r.failed.length, 'file')}`, { detail: r.failed.map(f => `${f.name}: ${f.error}`).join('\n') })
    }
    else {
      const main = hadMain ? scriptTakesOf(e).find(t => t.main) : null
      toast.success(`${r.toBin ? 'Moved to the Recycle Bin' : 'Deleted'}: ${plural(r.ok, 'file')}`, {
        icon: 'i-carbon-trash-can',
        key: 'delete-scripts',
        detail: main ? `${names.join(', ')}. “${nameOf(main) || main.name || 'Main'}” is the main script now.` : names.join(', '),
      })
    }
    deleteScriptsFor.value = null
  }
  catch (err) {
    toast.error('Could not delete', { detail: (err as Error)?.message ?? String(err) })
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UiModal v-model:open="open" :title="title" :subtitle="subtitle" icon="i-carbon-trash-can" width="520px" :persistent="busy">
    <div class="flex flex-col gap-3">
      <p class="hint -mt-1">
        Tick the takes to delete. Each goes with its own axis files; the video and the other takes stay.
      </p>
      <ul class="flex flex-col gap-1 max-h-[320px] overflow-y-auto">
        <li v-for="t in takes" :key="t.key">
          <button
            type="button"
            role="checkbox"
            :aria-checked="picked.has(t.key)"
            :disabled="busy || !t.own.length"
            class="px-1 py-1 text-left focusable rounded-[var(--radius-sm)] flex gap-2.5 w-full items-start disabled:opacity-60"
            @click="toggle(t)"
          >
            <span class="tick mt-0.5 rounded center shrink-0 h-4 w-4" :class="picked.has(t.key) ? 'is-on' : ''">
              <span v-if="picked.has(t.key)" class="i-carbon-checkmark text-[11px]" />
            </span>
            <span class="flex flex-1 flex-col gap-0.5 min-w-0">
              <span class="flex gap-2 items-center">
                <span class="text-[13px] text-fg truncate">{{ takeLabel(t, nameOf(t)) }}</span>
                <UiBadge v-if="isOn(t)" size="xs" tone="accent">Playing</UiBadge>
              </span>
              <span v-for="f in t.own" :key="f.name" class="text-[12px] flex gap-2 min-w-0 items-center">
                <span class="i-carbon-chart-line text-fg-muted shrink-0" />
                <span class="text-fg-muted flex-1 min-w-0 truncate">{{ f.name }}</span>
                <span class="text-[11.5px] text-fg-faint num shrink-0">{{ formatSize(f.size) }}</span>
              </span>
              <span v-for="f in t.shared" :key="f.name" v-tip="'Named after another video too, so it stays'" class="text-[12px] flex gap-2 min-w-0 items-center">
                <span class="i-carbon-locked text-fg-faint shrink-0" />
                <span class="text-fg-faint flex-1 min-w-0 truncate">{{ f.name }}</span>
                <span class="text-[11.5px] text-fg-faint shrink-0">stays</span>
              </span>
            </span>
          </button>
        </li>
      </ul>
      <p v-if="after" class="text-[12.5px] text-fg-muted flex gap-1.5 items-start">
        <span class="i-carbon-information mt-0.5 shrink-0" />
        <span>{{ after }}</span>
      </p>
      <p v-if="edited" class="text-[12.5px] text-warn flex gap-1.5 items-start">
        <span class="i-carbon-warning-alt mt-0.5 shrink-0" />
        <span>Unsaved edits to it in the script editor go with it.</span>
      </p>
    </div>
    <template #footer>
      <UiButton variant="ghost" :disabled="busy" @click="open = false">
        Cancel
      </UiButton>
      <UiButton variant="danger" icon="i-carbon-trash-can" :loading="busy" :disabled="!files.length" @click="confirm">
        {{ toBin ? 'Move to the bin' : 'Delete for good' }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style scoped>
.tick {
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
}
.tick.is-on {
  background: var(--accent);
  color: var(--accent-contrast);
  box-shadow: none;
}
</style>
