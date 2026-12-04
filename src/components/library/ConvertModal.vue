<script setup lang="ts">
import type { ConvertJob } from '~/stores/convertStore'
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import { plural } from '~/lib/entryInfo'
import { useConvertStore } from '~/stores/convertStore'

/**
 * Converting videos that can't play here to H.264 (stores/convertStore):
 * what will be converted, ffmpeg if it has to be fetched first, and the
 * queue as it goes. Closing it leaves a conversion running.
 */
const convert = useConvertStore()

const open = computed({
  get: () => convert.open,
  set: (v) => {
    if (!v)
      convert.close()
  },
})

const ff = computed(() => convert.ffmpeg)
const needsFfmpeg = computed(() => !!ff.value && !ff.value.installed)
const busy = computed(() => convert.running || convert.fetching)

const subtitle = computed(() => {
  if (convert.running) {
    const settled = convert.jobs.filter(j => j.state !== 'waiting' && j.state !== 'converting').length
    return `Converting ${settled + 1} of ${convert.jobs.length}`
  }
  if (convert.scan.running)
    return 'Looking for videos that can\'t play here'
  return 'For videos that can\'t play here'
})

const startLabel = computed(() => {
  const n = plural(convert.waiting.length, 'video')
  return needsFfmpeg.value ? `Get ffmpeg and convert ${n}` : `Convert ${n}`
})

const ICON: Record<ConvertJob['state'], string> = {
  waiting: 'i-carbon-time text-fg-faint',
  converting: 'i-carbon-renew text-accent animate-spin',
  done: 'i-carbon-checkmark-filled text-ok',
  failed: 'i-carbon-warning-filled text-danger',
  stopped: 'i-carbon-stop-filled-alt text-fg-faint',
}

function progressText(j: ConvertJob): string {
  const pct = j.fraction === null ? '' : `${Math.round(j.fraction * 100)}%`
  const speed = j.speed ? `${j.speed.toFixed(1)}× real time` : ''
  return [pct, speed].filter(Boolean).join(' · ') || 'Starting…'
}
</script>

<template>
  <UiModal v-model:open="open" title="Convert to H.264" :subtitle="subtitle" icon="i-carbon-video-chat" width="560px">
    <div class="flex flex-col gap-3">
      <p class="text-[12.5px] text-fg-muted leading-relaxed">
        Each one becomes an H.264 MP4, which plays everywhere, under the same name, so its scripts still pair with it.
        The original goes to the Recycle Bin, and its clips, stars, playlists and stats move to the new file.
        It takes a while, and the computer works hard meanwhile.
      </p>

      <p v-if="needsFfmpeg" class="text-[12.5px] text-fg leading-relaxed px-3 py-2.5 rounded-[var(--radius-md)] bg-fg/5">
        <template v-if="ff?.canFetch">
          Converting needs ffmpeg, a free open-source program. playhound can fetch an official build (about {{ ff.mb }} MB) once.
        </template>
        <template v-else>
          Converting needs ffmpeg, a free open-source program. Install it, and playhound will use it.
        </template>
      </p>

      <div v-if="convert.scan.running" class="flex flex-col gap-1.5">
        <span class="text-[12px] text-fg-muted num">Reading {{ convert.scan.done.toLocaleString() }} of {{ convert.scan.total.toLocaleString() }}…</span>
        <UiProgress :value="convert.scan.total ? convert.scan.done / convert.scan.total : undefined" />
      </div>

      <UiEmpty
        v-if="!convert.jobs.length && !convert.scan.running"
        size="sm"
        icon="i-carbon-checkmark"
        title="Nothing to convert"
        description="Every video playhound could read here plays."
      />

      <ul v-else-if="convert.jobs.length" class="flex flex-col gap-1 max-h-[300px] overflow-y-auto">
        <li v-for="j in convert.jobs" :key="`${j.name}|${j.entry.folder}`" class="py-1 flex flex-col gap-1">
          <div class="text-[12.5px] flex gap-2 min-w-0 items-center">
            <span :class="ICON[j.state]" class="shrink-0" />
            <span class="text-fg flex-1 min-w-0 truncate">{{ j.newName ?? j.name }}</span>
            <span v-if="j.short" class="text-[10.5px] text-fg-muted tracking-wide font-medium px-1.5 py-0.5 rounded-[var(--radius-xs)] bg-fg/6 shrink-0">{{ j.short }}</span>
            <span v-if="j.state === 'converting'" class="text-[11.5px] text-fg-faint num shrink-0">{{ progressText(j) }}</span>
            <UiIconButton v-if="j.state === 'waiting'" icon="i-carbon-close" label="Leave this one out" size="sm" @click="convert.remove(j)" />
          </div>
          <UiProgress v-if="j.state === 'converting'" :value="j.fraction ?? undefined" />
          <p v-if="j.note" class="text-[11.5px] leading-snug pl-6" :class="j.state === 'failed' ? 'text-danger' : 'text-fg-muted'">
            {{ j.note }}
          </p>
        </li>
      </ul>
    </div>

    <template #footer>
      <UiButton v-if="convert.running" variant="ghost" icon="i-carbon-stop" @click="convert.stop()">
        Stop
      </UiButton>
      <UiButton variant="ghost" @click="open = false">
        Close
      </UiButton>
      <UiButton
        v-if="!convert.running && convert.waiting.length"
        variant="primary"
        :icon="needsFfmpeg ? 'i-carbon-download' : 'i-carbon-play-filled-alt'"
        :loading="busy"
        :disabled="convert.scan.running || (needsFfmpeg && !ff?.canFetch)"
        @click="convert.start()"
      >
        {{ startLabel }}
      </UiButton>
    </template>
  </UiModal>
</template>
