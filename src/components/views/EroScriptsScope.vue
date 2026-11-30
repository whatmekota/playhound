<script setup lang="ts">
import type { AllSort } from '~/lib/allTopics'
import type { TopPeriod } from '~/lib/eroscripts'
import type { WishlistSort } from '~/lib/wishlistView'
import { ALL_SORTS } from '~/lib/allTopics'
import { WISHLIST_SORTS } from '~/lib/wishlistView'

/**
 * Which list the EroScripts view shows. Two groups: what the forum lists (Recent, Top over a
 * stretch of time, Hot) plus All topics, which is everything in the local index, searched and
 * filtered here; and what you kept (Saved, Downloaded). The control that fits the choice follows:
 * the period for Top, the order for All topics and for Saved.
 */
export type Scope = 'latest' | 'top' | 'hot' | 'all' | 'saved' | 'downloaded'

defineProps<{ compact?: boolean, savedCount: number, downloadedCount: number }>()
const sort = defineModel<Scope>('sort', { required: true })
const period = defineModel<TopPeriod>('period', { required: true })
const allSort = defineModel<AllSort>('allSort', { required: true })
const wishSort = defineModel<WishlistSort>('wishSort', { required: true })

const PERIODS: { value: TopPeriod, label: string, short: string }[] = [
  { value: 'daily', label: 'Today', short: 'Day' },
  { value: 'weekly', label: 'This week', short: 'Week' },
  { value: 'monthly', label: 'This month', short: 'Month' },
  { value: 'yearly', label: 'This year', short: 'Year' },
  { value: 'all', label: 'All time', short: 'All time' },
]
</script>

<template>
  <div class="flex flex-wrap gap-2 items-center">
    <UiSegmented
      v-model="sort"
      :size="compact ? 'sm' : 'md'"
      tone="accent"
      aria-label="List"
      :options="([
        { value: 'latest', label: 'Recent', icon: compact ? undefined : 'i-carbon-time', title: 'The newest topics on the forum' },
        { value: 'top', label: 'Top', icon: compact ? undefined : 'i-carbon-trophy', title: 'The most liked topics over a stretch of time' },
        { value: 'hot', label: 'Hot', icon: compact ? undefined : 'i-carbon-fire', title: 'What the forum calls hot right now' },
        { value: 'all', label: 'All topics', icon: compact ? undefined : 'i-carbon-data-base', title: 'Every topic your index knows: search and filter all of them here, with no request' },
      ] as { value: Scope, label: string, icon?: string, title: string }[])"
    />
    <span v-if="!compact" class="bg-edge-strong h-5 w-px" aria-hidden="true" />
    <UiSegmented
      v-model="sort"
      :size="compact ? 'sm' : 'md'"
      tone="accent"
      aria-label="Your lists"
      :options="([
        { value: 'saved', label: savedCount ? `Saved · ${savedCount}` : 'Saved', icon: compact ? undefined : 'i-carbon-star' },
        { value: 'downloaded', label: downloadedCount ? `Downloaded · ${downloadedCount}` : 'Downloaded', icon: compact ? undefined : 'i-carbon-download' },
      ] as { value: Scope, label: string, icon?: string }[])"
    />
    <span v-if="!compact && (sort === 'top' || sort === 'all' || sort === 'saved')" class="bg-edge-strong h-5 w-px" aria-hidden="true" />
    <template v-if="sort === 'top'">
      <UiSegmented
        v-if="!compact"
        v-model="period"
        size="md"
        tone="accent"
        aria-label="Top over"
        :options="PERIODS.map(p => ({ value: p.value, label: p.short, title: p.label }))"
      />
      <UiSelect v-else v-model="period" v-tip="'Top over this time'" size="sm" :options="PERIODS" />
    </template>
    <UiSelect v-if="sort === 'all'" v-model="allSort" v-tip="'Order of the indexed topics'" :size="compact ? 'sm' : 'md'" :options="ALL_SORTS" />
    <UiSelect v-if="sort === 'saved'" v-model="wishSort" v-tip="'Order of your saved posts'" :size="compact ? 'sm' : 'md'" :options="WISHLIST_SORTS" />
  </div>
</template>
