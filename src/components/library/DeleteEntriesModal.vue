<script setup lang="ts">
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, ref, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiModal from '~/components/ui/UiModal.vue'
import { toast } from '~/composables/useToast'
import { formatSize, plural } from '~/lib/entryInfo'
import { isAndroidApp } from '~/lib/platform'
import { deletePlan, deleteVideos, hasCompanions } from '~/stores/libraryFiles'

/**
 * Delete… from a video's menu, for one video or a selection: what goes,
 * whether it can be got back, and its scripts and subtitles along with it
 * unless that box is cleared (stores/libraryFiles).
 */
const entries = defineModel<VideoEntry[] | null>({ default: null })

const withCompanions = ref(true)
const busy = ref(false)

watch(entries, (list) => {
  if (list)
    withCompanions.value = true
})

const open = computed({
  get: () => !!entries.value,
  set: (v) => {
    if (!v && !busy.value)
      entries.value = null
  },
})

const one = computed(() => (entries.value?.length === 1 ? entries.value[0] : null))
const hasOwn = computed(() => !!entries.value && hasCompanions(entries.value))
const plan = computed(() => (entries.value ? deletePlan(entries.value, withCompanions.value && hasOwn.value) : null))

const title = computed(() => (one.value ? `Delete “${one.value.basename}”?` : `Delete ${plural(entries.value?.length ?? 0, 'video')}?`))
const subtitle = computed(() => {
  if (plan.value?.toBin)
    return 'They go to the Recycle Bin, where you can restore them.'
  return isAndroidApp
    ? 'They are deleted from the phone for good: there is no bin to restore them from.'
    : 'They are deleted for good: there is no bin to restore them from.'
})

const iconOf = (n: string) => (/\.funscript$/i.test(n) ? 'i-carbon-chart-line' : /\.(?:srt|vtt|ass|ssa)$/i.test(n) ? 'i-carbon-closed-caption' : 'i-carbon-video')

async function confirm() {
  const list = entries.value
  if (!list || busy.value)
    return
  busy.value = true
  try {
    const r = await deleteVideos(list, withCompanions.value && hasOwn.value)
    if (r.cancelled)
      return
    if (r.failed.length)
      toast.error(`Could not delete ${plural(r.failed.length, 'file')}`, { detail: r.failed.map(f => `${f.name}: ${f.error}`).join('\n') })
    else
      toast.success(`${r.toBin ? 'Moved to the Recycle Bin' : 'Deleted'}: ${plural(r.ok, 'file')}`, { icon: 'i-carbon-trash-can', key: 'delete' })
    entries.value = null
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
      <ul v-if="plan" class="flex flex-col gap-1 max-h-[260px] overflow-y-auto">
        <li v-for="f in plan.files" :key="`${f.name}|${f.size}|${f.lastModified}`" class="text-[12.5px] flex gap-2 min-w-0 items-center">
          <span :class="iconOf(f.name)" class="text-fg-muted shrink-0" />
          <span class="text-fg flex-1 min-w-0 truncate">{{ f.name }}</span>
          <span class="text-[11.5px] text-fg-faint num shrink-0">{{ formatSize(f.size) }}</span>
        </li>
      </ul>
      <button
        v-if="hasOwn"
        type="button"
        role="checkbox"
        :aria-checked="withCompanions"
        class="px-1 text-left focusable rounded-[var(--radius-sm)] flex gap-2.5 h-8 items-center self-start"
        :disabled="busy"
        @click="withCompanions = !withCompanions"
      >
        <span class="tick rounded center shrink-0 h-4 w-4" :class="withCompanions ? 'is-on' : ''">
          <span v-if="withCompanions" class="i-carbon-checkmark text-[11px]" />
        </span>
        <span class="text-[13px] text-fg">{{ one ? 'Also delete its scripts and subtitles' : 'Also delete their scripts and subtitles' }}</span>
      </button>
    </div>
    <template #footer>
      <UiButton variant="ghost" :disabled="busy" @click="open = false">
        Cancel
      </UiButton>
      <UiButton variant="danger" icon="i-carbon-trash-can" :loading="busy" @click="confirm">
        {{ plan?.toBin ? 'Move to the bin' : 'Delete for good' }}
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
