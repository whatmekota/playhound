<script setup lang="ts">
import type { DownloadJob } from '~/composables/usePostDownload'
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import { clearFinishedDownloads, dismissDownload, downloads, retryDownload } from '~/composables/usePostDownload'
import { downloadsSummary, isRunning, jobProgress, listOrder } from '~/lib/downloadJobs'
import { formatSize } from '~/lib/entryInfo'
import { useUiStore } from '~/stores/uiStore'

/**
 * The Downloads list: every download from a post this session, running
 * ones with how far they are, failed ones with the reason and a retry,
 * finished ones until cleared. Opened from the indicator in the nav (the
 * phone's More), from Ctrl+K, and from a failed download's message.
 */
const ui = useUiStore()

const summary = computed(() => downloadsSummary(downloads.values()))
const groups = computed(() => {
  const list = listOrder(downloads.values())
  return [
    { id: 'running', label: 'Running', jobs: list.filter(isRunning) },
    { id: 'failed', label: 'Failed', jobs: list.filter(j => j.phase === 'error') },
    { id: 'done', label: 'Finished', jobs: list.filter(j => j.phase === 'done') },
  ].filter(g => g.jobs.length)
})

const size = (b: number) => (b > 0 ? formatSize(b) : '0 MB')

function status(j: DownloadJob): string {
  if (j.phase === 'scripts')
    return 'Fetching the scripts…'
  if (j.phase === 'video' && j.packaging)
    return `Putting the stream together · ${size(j.received)}`
  if (j.phase === 'video') {
    const p = jobProgress(j)
    return `Saving to ${j.folder} · ${size(j.received)}${j.total ? ` of ${size(j.total)}` : ''}${p !== null ? ` · ${Math.floor(p * 100)}%` : ''}`
  }
  if (j.phase === 'error')
    return j.error ?? 'The download failed'
  return `Saved to ${j.folder}${j.total ? ` · ${size(j.total)}` : ''}`
}
</script>

<template>
  <UiModal
    v-model:open="ui.downloadsOpen"
    title="Downloads"
    icon="i-carbon-download"
    width="520px"
    subtitle="From EroScripts posts. Listed until you clear them or restart playhound."
  >
    <UiEmpty
      v-if="!groups.length"
      size="sm"
      icon="i-carbon-download"
      title="No downloads"
      description="Download a video from an EroScripts post and you can follow it here."
    />
    <div v-else class="flex flex-col gap-4" data-testid="downloads-list">
      <section v-for="g in groups" :key="g.id" class="flex flex-col gap-1">
        <h3 class="eyebrow">
          {{ g.label }} <span class="text-fg-faint num">· {{ g.jobs.length }}</span>
        </h3>
        <div
          v-for="j in g.jobs"
          :key="j.key"
          class="py-2 flex gap-3 items-start"
          :data-phase="j.phase"
        >
          <div
            class="mt-0.5 rounded-[var(--radius-md)] center shrink-0 h-8 w-8"
            :class="j.phase === 'error' ? 'bg-danger/12 text-danger' : j.phase === 'done' ? 'bg-ok/12 text-ok' : 'bg-accent-soft text-accent-300'"
          >
            <UiSpinner v-if="isRunning(j)" :size="14" />
            <span v-else :class="j.phase === 'error' ? 'i-carbon-warning-alt' : 'i-carbon-checkmark'" class="text-[16px]" />
          </div>
          <div class="flex flex-1 flex-col gap-0.5 min-w-0">
            <span v-tip="j.saved ?? j.title" class="text-[12.5px] text-fg font-medium truncate">{{ j.title }}</span>
            <span v-if="j.topicTitle && j.topicTitle !== j.title" class="text-[11px] text-fg-faint truncate">{{ j.topicTitle }}</span>
            <span class="text-[11.5px] break-words" :class="j.phase === 'error' ? 'text-danger' : 'text-fg-muted'">{{ status(j) }}</span>
            <UiProgress v-if="isRunning(j)" class="mt-1" :value="jobProgress(j) ?? undefined" />
          </div>
          <div class="flex shrink-0 gap-1 items-center">
            <UiButton v-if="isRunning(j)" size="xs" variant="ghost" @click="j.cancel()">
              Cancel
            </UiButton>
            <template v-else>
              <UiButton v-if="j.phase === 'error'" size="xs" icon="i-carbon-renew" @click="retryDownload(j.key)">
                Retry
              </UiButton>
              <UiIconButton icon="i-carbon-close" :label="j.phase === 'error' ? 'Dismiss' : 'Clear'" size="xs" @click="dismissDownload(j.key)" />
            </template>
          </div>
        </div>
      </section>
    </div>

    <template #footer>
      <UiButton variant="ghost" :disabled="!summary.done" @click="clearFinishedDownloads()">
        Clear finished
      </UiButton>
      <UiButton variant="primary" @click="ui.downloadsOpen = false">
        Close
      </UiButton>
    </template>
  </UiModal>
</template>
