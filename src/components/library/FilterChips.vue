<script setup lang="ts">
import type { LibraryQueryState } from './useLibraryQuery'
import { computed } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import { BANDS } from '~/lib/scriptIntensity'
import { autoTagDef } from '~/lib/tags'
import CreatorFilterMenu from './CreatorFilterMenu.vue'
import TagFilterMenu from './TagFilterMenu.vue'
import { FILTER_CHIPS } from './useLibraryQuery'

/**
 * The library's filter chips: what kind of script, how intense, then tags
 * and creators. The same chips in the full view and the drawer panel, just
 * smaller in the drawer. Tags and creators are picked from a menu, since a
 * library can have dozens; the picked ones show as chips of their own.
 */
const props = defineProps<{
  lq: LibraryQueryState
  compact?: boolean
  /** One row (the phone's, in a strip that scrolls sideways) instead of wrapping. */
  nowrap?: boolean
}>()

/** The Audio chip only in a library that has audio files, or while it is on. */
const chips = computed(() => FILTER_CHIPS.filter(f => f.key !== 'audio' || props.lq.counts.audio > 0 || props.lq.filters.has('audio')))

/** Bands only mean something once some scripts have been analysed. */
const showBands = computed(() => props.lq.scripts.coverage.done > 0 || props.lq.bands.size > 0)

const BAND_LEVEL = { gentle: 1, medium: 3, intense: 5 } as const

/** Creators only once some video names one, or while one is picked. */
const showCreators = computed(() => props.lq.creatorTally.length > 0 || props.lq.creators.size > 0)
const creatorName = (key: string) => props.lq.creatorTally.find(c => c.key === key)?.name ?? key

function tagTip(tag: string) {
  const d = autoTagDef(tag)
  return d ? `Automatic · ${d.hint}` : undefined
}
</script>

<template>
  <div class="flex items-center" :class="[compact ? 'gap-1' : 'gap-1.5', nowrap ? 'flex-nowrap w-max' : 'flex-wrap']">
    <button
      v-for="f in chips"
      :key="f.key"
      type="button"
      class="chip focusable pressable"
      :class="[lq.filters.has(f.key) ? 'chip-on' : '', compact ? 'is-compact' : '']"
      :aria-pressed="lq.filters.has(f.key)"
      @click="lq.toggleFilter(f.key)"
    >
      <span :class="lq.filters.has(f.key) && f.key === 'starred' ? 'i-carbon-star-filled' : f.icon" class="text-[13px]" />
      {{ f.label }}
      <span class="text-[11px] num opacity-60">{{ lq.counts[f.key].toLocaleString() }}</span>
    </button>

    <template v-if="showBands">
      <span class="mx-0.5 bg-edge-strong h-4 w-px" aria-hidden="true" />
      <button
        v-for="b in BANDS"
        :key="b.key"
        v-tip="`Average speed ${b.key === 'gentle' ? 'under 200' : b.key === 'medium' ? '200 to 320' : 'over 320'} units/s`"
        type="button"
        class="chip focusable pressable"
        :class="[lq.bands.has(b.key) ? 'chip-on' : '', compact ? 'is-compact' : '']"
        :aria-pressed="lq.bands.has(b.key)"
        @click="lq.toggleBand(b.key)"
      >
        <span class="bars" aria-hidden="true">
          <i v-for="n in 5" :key="n" :class="n <= BAND_LEVEL[b.key] ? 'on' : ''" :style="{ height: `${30 + n * 14}%` }" />
        </span>
        {{ b.label }}
        <span class="text-[11px] num opacity-60">{{ lq.bandTally[b.key].toLocaleString() }}</span>
      </button>
    </template>

    <span class="mx-0.5 bg-edge-strong h-4 w-px" aria-hidden="true" />
    <button
      v-for="t in lq.tags"
      :key="t"
      v-tip="tagTip(t)"
      type="button"
      class="chip chip-on focusable pressable"
      :class="compact ? 'is-compact' : ''"
      :aria-label="`Stop filtering by ${t}`"
      @click="lq.toggleTag(t)"
    >
      <span class="i-carbon-tag text-[13px]" />
      {{ t }}
      <span class="i-carbon-close text-[12px] opacity-70" />
    </button>
    <UiPopover placement="bottom" align="start" flush>
      <template #trigger="{ toggle, open }">
        <button
          type="button"
          class="chip focusable pressable"
          :class="[open ? 'chip-open' : '', compact ? 'is-compact' : '']"
          :aria-expanded="open"
          aria-haspopup="menu"
          @click="toggle"
        >
          <span class="i-carbon-tag text-[13px]" />
          {{ lq.tags.size ? 'More tags' : 'Tags' }}
          <span class="i-carbon-chevron-down text-[11px] opacity-60" />
        </button>
      </template>
      <TagFilterMenu :selected="lq.tags" @toggle="lq.toggleTag" />
    </UiPopover>

    <template v-if="showCreators">
      <button
        v-for="c in lq.creators"
        :key="c"
        type="button"
        class="chip chip-on focusable pressable"
        :class="compact ? 'is-compact' : ''"
        :aria-label="`Stop filtering by ${creatorName(c)}`"
        @click="lq.toggleCreator(c)"
      >
        <span class="i-carbon-user text-[13px]" />
        {{ creatorName(c) }}
        <span class="i-carbon-close text-[12px] opacity-70" />
      </button>
      <UiPopover placement="bottom" align="start" flush>
        <template #trigger="{ toggle, open }">
          <button
            type="button"
            class="chip focusable pressable"
            :class="[open ? 'chip-open' : '', compact ? 'is-compact' : '']"
            :aria-expanded="open"
            aria-haspopup="menu"
            @click="toggle"
          >
            <span class="i-carbon-user text-[13px]" />
            {{ lq.creators.size ? 'More creators' : 'Creators' }}
            <span class="i-carbon-chevron-down text-[11px] opacity-60" />
          </button>
        </template>
        <CreatorFilterMenu :creators="lq.creatorTally" :selected="lq.creators" @toggle="lq.toggleCreator" />
      </UiPopover>
    </template>

    <Transition name="t-fade">
      <UiButton v-if="lq.filtering" variant="ghost" size="xs" icon="i-carbon-close" @click="lq.clearFilters()">
        Clear
      </UiButton>
    </Transition>
  </div>
</template>

<style scoped>
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  color: var(--text-muted);
  font-size: 12.5px;
  white-space: nowrap;
}
.chip.is-compact {
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  font-size: 11.5px;
}
.chip:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.chip-open {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.chip-on,
.chip-on:hover {
  color: var(--accent-light);
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  background: var(--accent-soft);
}
.bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 1px;
  height: 9px;
}
.bars i {
  display: block;
  width: 2px;
  border-radius: 1px;
  background: color-mix(in srgb, currentColor 25%, transparent);
}
.bars i.on {
  background: currentColor;
}
</style>
