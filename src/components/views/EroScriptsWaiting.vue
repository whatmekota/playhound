<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { routeLabel, routeWorthShowing, SLOW_AFTER_MS, waitingText } from '~/lib/forumRequests'

/**
 * What a load the user is waiting on says while it runs: what it is doing, with a spinner, from
 * the start; once SLOW_AFTER_MS have passed, how long it has been waiting, with Cancel and Retry.
 * Every forum request has a deadline (lib/forumRequests.ts), so this never counts for good: the
 * load ends in its answer or in an error that says why.
 *
 * `since` is when it started (ms). `route` is the way the proxy last got through, said only
 * when it is not the plain one. It ticks on its own clock while it is shown.
 */
const props = withDefaults(defineProps<{ label: string, since: number, route?: string | null, compact?: boolean }>(), { route: null, compact: false })
defineEmits<{ cancel: [], retry: [] }>()

const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  timer = setInterval(() => (now.value = Date.now()), 1000)
})
onBeforeUnmount(() => clearInterval(timer))

const slow = computed(() => now.value - props.since >= SLOW_AFTER_MS)
</script>

<template>
  <div
    class="text-[12px] text-fg-muted flex flex-wrap gap-x-2.5 gap-y-1 items-center"
    :class="compact ? '' : 'px-3 py-2 border border-edge rounded-[var(--radius-md)] bg-surface-900/60'"
    role="status"
    aria-live="polite"
    data-testid="es-waiting"
  >
    <UiSpinner :size="12" class="text-accent-300" />
    <span class="text-fg">{{ label }}</span>
    <template v-if="slow">
      <span class="num" data-testid="es-waiting-slow">{{ waitingText(since, now) }}</span>
      <span v-if="routeWorthShowing(route)" class="text-fg-faint">via {{ routeLabel(route) }}</span>
      <span class="flex-1" />
      <UiButton size="xs" variant="ghost" @click="$emit('cancel')">
        Cancel
      </UiButton>
      <UiButton size="xs" variant="subtle" icon="i-carbon-renew" @click="$emit('retry')">
        Retry
      </UiButton>
    </template>
  </div>
</template>
