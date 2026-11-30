<script setup lang="ts">
import type { useIndexCrawl } from '~/composables/useIndexCrawl'
import { INDEX_PAGES_MAX } from '~/lib/eroscripts'
import { crawlSummary } from '~/lib/indexCrawl'

/**
 * Under All topics: how many topics the index holds and the one button that grows it, "Index
 * more": a click reads up to INDEX_PAGES_MAX list pages, one request every 1.5 s, and can be
 * cancelled. Nothing is read until it is clicked.
 */
/** `matching` is how many the search and filters leave, or null while none is active. */
defineProps<{ total: number, matching: number | null, crawl: ReturnType<typeof useIndexCrawl>, signedIn?: boolean }>()
</script>

<template>
  <div class="text-[12.5px] text-fg-muted flex flex-wrap gap-x-3 gap-y-1.5 items-center" role="group" aria-label="Topic index">
    <span role="status"><template v-if="matching !== null"><span class="text-fg font-medium num">{{ matching.toLocaleString() }}</span> of </template><span class="text-fg font-medium num">{{ total.toLocaleString() }}</span> {{ total === 1 ? 'topic' : 'topics' }} in your index<template v-if="matching !== null"> match</template></span>
    <UiButton
      size="xs"
      variant="subtle"
      icon="i-carbon-add"
      :disabled="crawl.running.value || crawl.blocked.value || !signedIn"
      @click="crawl.run()"
    >
      Load older topics
    </UiButton>
    <UiButton v-if="crawl.running.value" size="xs" variant="ghost" @click="crawl.cancel()">
      Cancel
    </UiButton>
    <span v-if="crawl.running.value" class="text-[12px] text-fg-muted leading-snug" role="status">Reading page {{ Math.min(crawl.progress.value.done + 1, crawl.progress.value.total) }} of {{ crawl.progress.value.total }} …</span>
    <span v-else-if="crawl.result.value" class="text-[12px] text-fg-muted leading-snug" role="status">{{ crawlSummary(crawl.result.value) }}</span>
    <span v-else-if="!signedIn" class="text-[12px] text-fg-muted leading-snug">Sign in to EroScripts to load older topics.</span>
    <span
      v-tip="`The index holds the topics your lists have shown. Load older topics reads the next ${INDEX_PAGES_MAX} pages of the newest topics into it, one request every 1.5 s, so search and filters here reach further back. You can cancel.`"
      class="i-carbon-information text-[14px] text-fg-faint"
      aria-label="What the index is"
    />
  </div>
</template>
