<script setup lang="ts">
import { computed } from 'vue'
import { downloads } from '~/composables/usePostDownload'
import { downloadsSummary } from '~/lib/downloadJobs'

/**
 * The Downloads icon, as it stands: a ring filling up while downloads run
 * (turning, when no size is known to fill it by), a red dot when one has
 * failed. The button around it (AppNav, MobileNav) opens the list.
 */
const props = withDefaults(defineProps<{ size?: number }>(), { size: 20 })

const summary = computed(() => downloadsSummary(downloads.values()))
const R = 8.5
const LENGTH = 2 * Math.PI * R
/** The share of the ring drawn: the progress, or a quarter that turns when there is none to show. */
const shown = computed(() => summary.value.progress ?? 0.25)
</script>

<template>
  <span class="center relative" :style="{ width: `${props.size}px`, height: `${props.size}px` }" aria-hidden="true">
    <svg
      v-if="summary.running"
      viewBox="0 0 20 20"
      class="inset-0 absolute"
      :class="summary.progress === null ? '[animation:ph-spin_1.1s_linear_infinite]' : '-rotate-90'"
    >
      <circle cx="10" cy="10" :r="R" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2" />
      <circle
        cx="10"
        cy="10"
        :r="R"
        fill="none"
        stroke="var(--accent)"
        stroke-width="2"
        stroke-linecap="round"
        :stroke-dasharray="LENGTH"
        :stroke-dashoffset="LENGTH * (1 - shown)"
        class="transition-[stroke-dashoffset] duration-300"
      />
    </svg>
    <span class="i-carbon-download" :style="{ fontSize: `${summary.running ? Math.round(props.size * 0.5) : Math.round(props.size * 0.85)}px` }" />
    <span
      v-if="summary.failed"
      class="rounded-full bg-danger h-2 w-2 ring-2 ring-surface-900 absolute -right-0.5 -top-0.5"
      data-testid="downloads-failed-dot"
    />
  </span>
</template>
