<script setup lang="ts">
import type { ToolState } from '~/composables/useToolUpdates'
import { useNow } from '@vueuse/core'
import { computed, onMounted } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiProgress from '~/components/ui/UiProgress.vue'
import { checkToolsNow, refreshTools, tools, toolsCheckedAt, toolsChecking, toolsUpdating, toolUpdates, updateAllTools, updateToolNow } from '~/composables/useToolUpdates'

/**
 * Settings → Updates, below the app's own: the programs playhound keeps
 * beside itself (sing-box, Xray-core, Intiface Engine, yt-dlp), each with the
 * version there and the newest on GitHub, and Update. Opening it asks GitHub
 * again when the last look is more than half an hour old.
 */

const STALE_MS = 30 * 60_000
const now = useNow({ interval: 30_000 })

onMounted(async () => {
  await refreshTools()
  if (tools.value.length && (!toolsCheckedAt.value || Date.now() - toolsCheckedAt.value > STALE_MS))
    await checkToolsNow()
})

const busy = (t: ToolState) => t.installing || toolsUpdating.value.includes(t.id)

const checkedLine = computed(() => {
  if (toolsChecking.value)
    return 'Asking GitHub…'
  if (!toolsCheckedAt.value)
    return 'Not checked yet'
  const min = Math.round((now.value.getTime() - toolsCheckedAt.value) / 60_000)
  return min < 1 ? 'Checked just now' : min < 60 ? `Checked ${min} min ago` : `Checked ${Math.round(min / 60)} h ago`
})

function line(t: ToolState): string {
  if (busy(t))
    return t.progress?.total ? `Downloading… ${Math.round((t.progress.received / t.progress.total) * 100)}%` : 'Installing…'
  if (!t.supported)
    return 'Has no build for this system'
  if (!t.installed)
    return t.latest ? `Not installed: ${t.latest} is downloaded when it's needed, or now` : 'Not installed: downloaded when it\'s needed'
  if (t.update)
    return `${t.latest} is out`
  if (t.latest)
    return t.own === false ? 'Up to date (the copy on PATH)' : 'Up to date'
  return t.own === false ? 'The copy on PATH' : 'Not checked yet'
}

function share(t: ToolState): number | undefined {
  return t.progress?.total ? Math.min(1, t.progress.received / t.progress.total) : undefined
}

function openRelease(t: ToolState) {
  if (t.url)
    window.open(t.url, '_blank', 'noopener')
}
</script>

<template>
  <div v-if="tools.length" class="card flex flex-col" data-testid="tool-updates">
    <div class="px-4 py-3 border-b border-edge flex flex-wrap gap-x-3 gap-y-2 items-center">
      <div class="flex flex-1 flex-col min-w-[180px]">
        <span class="text-[13.5px] text-fg font-medium">Programs playhound keeps</span>
        <span class="hint">{{ checkedLine }}. Updated only when you say so.</span>
      </div>
      <UiButton
        v-if="toolUpdates.length"
        size="sm"
        variant="primary"
        icon="i-carbon-update-now"
        :disabled="toolsUpdating.length > 0"
        data-testid="tool-update-all"
        @click="updateAllTools()"
      >
        {{ toolUpdates.length > 1 ? `Update all (${toolUpdates.length})` : 'Update' }}
      </UiButton>
      <UiButton size="sm" icon="i-carbon-search" :loading="toolsChecking" data-testid="tool-check" @click="checkToolsNow()">
        Check now
      </UiButton>
    </div>
    <div
      v-for="(t, i) in tools"
      :key="t.id"
      class="px-4 py-3 flex flex-col gap-2"
      :class="i ? 'border-t border-edge' : ''"
      :data-testid="`tool-${t.id}`"
    >
      <div class="flex flex-wrap gap-x-3 gap-y-2 items-center">
        <span
          class="rounded-[var(--radius-md)] center shrink-0 h-8 w-8"
          :class="t.update ? 'bg-accent-soft text-accent-300' : t.installed ? 'bg-ok/12 text-ok' : 'bg-fg/7 text-fg-muted'"
        >
          <span :class="busy(t) ? 'i-carbon-renew animate-spin' : t.update ? 'i-carbon-update-now' : t.installed ? 'i-carbon-checkmark' : 'i-carbon-application'" class="text-[15px]" />
        </span>
        <div class="flex flex-1 flex-col min-w-[180px]">
          <span class="text-[13px] text-fg font-medium">
            {{ t.label }} <span v-if="t.version" class="text-fg-muted font-normal num">{{ t.version }}</span>
            <span v-if="t.update && t.latest" class="text-accent-300 font-normal num"> → {{ t.latest }}</span>
          </span>
          <span class="hint">{{ t.what }}</span>
          <span class="text-[11.5px]" :class="t.error ? 'text-danger' : t.update ? 'text-accent-300' : 'text-fg-muted'" :data-testid="`tool-${t.id}-line`">
            {{ t.error && !busy(t) ? t.error : line(t) }}
          </span>
        </div>
        <div class="flex shrink-0 gap-1 items-center">
          <UiIconButton v-if="t.url" icon="i-carbon-launch" :label="`${t.label} on GitHub`" size="xs" @click="openRelease(t)" />
          <UiButton
            v-if="t.supported && (t.update || !t.installed)"
            size="xs"
            :variant="t.update ? 'primary' : 'secondary'"
            :icon="t.update ? 'i-carbon-update-now' : 'i-carbon-download'"
            :loading="busy(t)"
            :data-testid="`tool-${t.id}-install`"
            @click="updateToolNow(t.id)"
          >
            {{ t.update ? `Update to ${t.latest}` : 'Install' }}
          </UiButton>
        </div>
      </div>
      <UiProgress v-if="busy(t)" :value="share(t)" />
    </div>
  </div>
</template>
