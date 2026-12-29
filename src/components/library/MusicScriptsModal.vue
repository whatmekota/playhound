<script setup lang="ts">
import type { MusicScriptState } from '~/stores/musicScriptStore'
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import { plural } from '~/lib/entryInfo'
import { useMusicScriptStore } from '~/stores/musicScriptStore'

/** Making scripts from the music for many videos (stores/musicScriptStore). Closing it leaves them running. */
const batch = useMusicScriptStore()

const open = computed({
  get: () => batch.open,
  set: (v) => {
    if (!v)
      batch.close()
  },
})

/** A long queue: the ones being worked on and a page of the rest. */
const SHOWN = 200
const shown = computed(() => {
  const at = Math.max(0, batch.jobs.findIndex(j => j.state === 'working') - 3)
  const from = Math.min(at, Math.max(0, batch.jobs.length - SHOWN))
  return batch.jobs.slice(from, from + SHOWN)
})

const ICON: Record<MusicScriptState, string> = {
  waiting: 'i-carbon-time text-fg-faint',
  working: 'i-carbon-renew text-accent animate-spin',
  done: 'i-carbon-checkmark-filled text-ok',
  skipped: 'i-carbon-subtract-alt text-fg-faint',
  failed: 'i-carbon-warning-filled text-danger',
  stopped: 'i-carbon-stop-filled-alt text-fg-faint',
}
</script>

<template>
  <UiModal v-model:open="open" title="Scripts from the music" :subtitle="batch.running ? `${batch.settled} of ${batch.jobs.length} done` : 'For videos without a script'" icon="i-carbon-music" width="560px">
    <div class="flex flex-col gap-3">
      <p class="text-[12.5px] text-fg-muted leading-relaxed">
        playhound listens to each video and writes strokes on its beat, saved beside the video under its name.
        They follow the music, not the picture. A video with no steady beat is left as it is.
        How fast and deep: the Music settings in the Motion panel.
      </p>
      <UiProgress v-if="batch.running" :value="batch.settled / batch.jobs.length" />
      <UiEmpty v-if="!batch.jobs.length" size="sm" icon="i-carbon-checkmark" title="Nothing to script" description="Every video playhound can save beside has a script." />
      <ul v-else class="flex flex-col gap-1 max-h-[300px] overflow-y-auto">
        <li v-for="j in shown" :key="`${j.entry.name}|${j.entry.folder}`" class="text-[12.5px] py-1 flex gap-2 min-w-0 items-center">
          <span :class="ICON[j.state]" class="shrink-0" />
          <span class="text-fg flex-1 min-w-0 truncate">{{ j.entry.basename }}</span>
          <span v-if="j.note" v-tip="j.note" class="text-[11.5px] text-fg-faint text-right max-w-1/2 truncate">{{ j.note }}</span>
        </li>
      </ul>
      <p v-if="batch.jobs.length > SHOWN" class="hint">
        Showing {{ SHOWN }} of {{ batch.jobs.length.toLocaleString() }}.
      </p>
    </div>
    <template #footer>
      <UiButton v-if="batch.running" variant="ghost" icon="i-carbon-stop" @click="batch.stop()">
        Stop
      </UiButton>
      <UiButton variant="ghost" @click="open = false">
        Close
      </UiButton>
      <UiButton v-if="!batch.running && batch.waiting.length" variant="primary" icon="i-carbon-music" data-testid="music-scripts-start" @click="batch.start()">
        Make {{ plural(batch.waiting.length, 'script') }}
      </UiButton>
    </template>
  </UiModal>
</template>
