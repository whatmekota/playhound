<script setup lang="ts">
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, nextTick, ref, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiModal from '~/components/ui/UiModal.vue'
import { toast } from '~/composables/useToast'
import { extOf } from '~/lib/fsRename'
import { renamePlan } from '~/lib/renamePlan'
import { renameVideo } from '~/stores/libraryFiles'
import { useLibraryStore } from '~/stores/libraryStore'

/**
 * Rename… from a video's menu: a new name for the file, and its scripts and
 * subtitles renamed along with it (stores/libraryFiles).
 */
const entry = defineModel<VideoEntry | null>({ default: null })

const library = useLibraryStore()

const name = ref('')
const busy = ref(false)
const error = ref('')
const input = ref<InstanceType<typeof UiInput> | null>(null)

const open = computed({
  get: () => !!entry.value,
  set: (v) => {
    if (!v && !busy.value)
      entry.value = null
  },
})

watch(entry, (e) => {
  if (!e)
    return
  name.value = e.basename
  error.value = ''
  void nextTick(() => {
    input.value?.focus()
    input.value?.select()
  })
})

// A new name to try clears what went wrong with the last.
watch(name, () => (error.value = ''))

const ext = computed(() => (entry.value ? extOf(entry.value.name) : ''))
/** Its own scripts and subtitles, which go along. */
const companions = computed(() => (entry.value ? library.companionsOf(entry.value).map(f => f.name) : []))
const plan = computed(() => (entry.value ? renamePlan(entry.value.name, name.value, companions.value) : null))
/** Those, by the name each will have (as they are, until there is a new name). */
const along = computed(() => (plan.value && typeof plan.value !== 'string' ? plan.value.steps.slice(1) : companions.value.map(n => ({ from: n, to: n }))))
const problem = computed(() => (typeof plan.value === 'string' && name.value.trim() !== entry.value?.basename ? plan.value : ''))
const ready = computed(() => !!plan.value && typeof plan.value !== 'string')

const isScript = (n: string) => /\.funscript$/i.test(n)
const alongLabel = computed(() => {
  const scripts = along.value.filter(s => isScript(s.from)).length
  if (scripts && scripts < along.value.length)
    return 'Its scripts and subtitles are renamed too:'
  if (scripts)
    return scripts === 1 ? 'Its script is renamed too:' : 'Its scripts are renamed too:'
  return 'Its subtitles are renamed too:'
})

async function save() {
  const e = entry.value
  if (!e || !ready.value || busy.value)
    return
  busy.value = true
  error.value = ''
  try {
    const renamed = await renameVideo(e, name.value)
    if (renamed === null)
      return
    toast.success('Renamed', { detail: renamed, icon: 'i-carbon-edit', key: 'rename' })
    entry.value = null
  }
  catch (err) {
    error.value = (err as Error)?.message ?? String(err)
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UiModal v-model:open="open" title="Rename" icon="i-carbon-edit" width="460px" :subtitle="entry?.name" :persistent="busy">
    <div class="flex flex-col gap-3">
      <UiInput ref="input" v-model="name" size="md" placeholder="New name" :disabled="busy" @enter="save">
        <template #suffix>
          <span class="text-[12.5px] text-fg-faint pr-2.5 shrink-0">{{ ext }}</span>
        </template>
      </UiInput>
      <p v-if="problem" class="hint">
        {{ problem }}
      </p>
      <div v-if="along.length" class="flex flex-col gap-1">
        <p class="hint">
          {{ alongLabel }}
        </p>
        <ul class="flex flex-col gap-1 max-h-[180px] overflow-y-auto">
          <li v-for="s in along" :key="s.from" class="text-[12.5px] flex gap-2 min-w-0 items-center">
            <span :class="isScript(s.from) ? 'i-carbon-chart-line' : 'i-carbon-closed-caption'" class="text-fg-muted shrink-0" />
            <span class="text-fg truncate">{{ s.to }}</span>
          </li>
        </ul>
      </div>
      <p v-if="error" class="text-[12.5px] text-danger">
        {{ error }}
      </p>
    </div>
    <template #footer>
      <UiButton variant="ghost" :disabled="busy" @click="open = false">
        Cancel
      </UiButton>
      <UiButton variant="primary" icon="i-carbon-edit" :loading="busy" :disabled="!ready" @click="save">
        Rename
      </UiButton>
    </template>
  </UiModal>
</template>
