<script setup lang="ts">
import type { useTopicFilters } from '~/composables/useTopicFilters'
import type { ViewMode } from '~/lib/savedViews'
import type { Facet, PickField, VideoChoice } from '~/lib/topicFilters'
import { computed, ref } from 'vue'
import { useSavedViews } from '~/composables/useSavedViews'
import { useScriptCategories } from '~/composables/useScriptCategories'
import { checkSummary, useStreamCheck } from '~/composables/useStreamCheck'
import { categoryLabel, FREE_CATEGORY, PAID_CATEGORY } from '~/lib/scriptCategories'
import { minutesToSeconds, secondsToMinutes, STATUSES, videoChoice } from '~/lib/topicFilters'

/**
 * Filter panel, kept to a few rows: one line of switches, then a row per field (label left, chips
 * with counts right) and the length range. The author filter has its own control beside the search
 * (EroScriptsAuthors.vue). Saved views sit in a popover. `mode` is the list's sort, period, tags and
 * search as it is now; a view applies its own back through `applyMode`. Status holds the personal
 * chips: Saved (the starred posts, same as the Saved list) and Updated (opened before, changed since).
 */
const props = defineProps<{ f: ReturnType<typeof useTopicFilters>, showCount?: boolean, mode: ViewMode, fetchPost?: (postId: number, signal?: AbortSignal) => Promise<Response>, signedIn?: boolean }>()
const emit = defineEmits<{ applyMode: [mode: ViewMode] }>()

const SECTIONS: { field: PickField, label: string, unknown?: 'axes' | 'formats' }[] = [
  { field: 'status', label: 'Status' },
  { field: 'liked', label: 'Liked' },
  { field: 'downloaded', label: 'Downloaded' },
  { field: 'library', label: 'Library' },
  { field: 'axes', label: 'Axes', unknown: 'axes' },
  { field: 'formats', label: 'Format', unknown: 'formats' },
  { field: 'categories', label: 'Category' },
  { field: 'tags', label: 'Tags in list' },
]
const SHOWN = 10
const all = ref(new Set<PickField>())
const label = (field: PickField, x: { label: string }) => (field === 'categories' ? categoryLabel(x.label) : field === 'liked' || field === 'downloaded' || field === 'library' ? x.label.charAt(0).toUpperCase() + x.label.slice(1) : x.label)
/** Each section with its counts, read once per change (the template reads them several times). */
const STATUS_ORDER: readonly string[] = STATUSES
const sections = computed(() => SECTIONS.map(s => ({ ...s, facets: s.field === 'status' ? [...props.f.facets(s.field)].sort((a, b) => STATUS_ORDER.indexOf(a.value) - STATUS_ORDER.indexOf(b.value)) : props.f.facets(s.field) })))
const cats = useScriptCategories()
const CATEGORY_CHIPS = [{ key: 'free', label: categoryLabel(FREE_CATEGORY) }, { key: 'paid', label: categoryLabel(PAID_CATEGORY) }] as const
const picked = (field: PickField) => props.f.filters.value[field] as string[]
/** The forum's spelling of a chosen author (the filter keeps them lowercase). */
const authorName = (v: string) => props.f.facets('creators').find(x => x.value === v)?.label ?? v
function chips(field: PickField, list: Facet[]) {
  return all.value.has(field) ? list : list.filter((x, i) => i < SHOWN || picked(field).includes(x.value))
}

function setRange(which: 'min' | 'max', v: string | number) {
  const secs = minutesToSeconds(v)
  const { minDuration, maxDuration } = props.f.filters.value
  props.f.setDuration(which === 'min' ? secs : minDuration, which === 'max' ? secs : maxDuration)
}

/**
 * The Video filter: any post, only those with a video playhound can stream, or only scripts
 * (no such video). Both need each post read once: one click, one bounded run (streamCheck.ts).
 */
const VIDEO_OPTIONS: { value: VideoChoice, label: string, title: string }[] = [
  { value: 'any', label: 'Any', title: 'Posts with or without a video' },
  { value: 'streamable', label: 'Streamable', title: 'Only posts with a video link playhound can stream or download' },
  { value: 'scripts', label: 'Script only', title: 'Only posts with just the scripts: no video link playhound can stream or download' },
  { value: 'multi', label: 'Several videos', title: 'Only posts that bring more than one video: several video links, or a folder of videos (a folder counts once the post has been opened)' },
]
const video = computed(() => videoChoice(props.f.filters.value))
const check = useStreamCheck({ candidates: () => props.f.toCheck.value, fetchPost: (id, signal) => props.fetchPost!(id, signal), signedIn: () => !!props.signedIn })

const sv = useSavedViews()
const viewsOpen = ref(false)
const name = ref('')
const renaming = ref<string | null>(null)
const renameText = ref('')
const confirming = ref<string | null>(null)
function saveView() {
  if (sv.save(name.value, props.f.filters.value, props.mode))
    name.value = ''
}
function startRename(id: string, current: string) {
  sv.clearError()
  confirming.value = null
  renaming.value = id
  renameText.value = current
}
function doRename() {
  if (renaming.value && sv.rename(renaming.value, renameText.value))
    renaming.value = null
}
function applyView(v: { filters: unknown, mode: ViewMode }) {
  props.f.replace(v.filters)
  emit('applyMode', v.mode)
  viewsOpen.value = false
}
</script>

<template>
  <section class="p-3 border border-fg/8 rounded-[var(--radius-md)] flex flex-col gap-2.5" aria-label="Filters">
    <div class="flex gap-2 items-center">
      <h2 class="text-[13px] text-fg font-medium">
        Filters
      </h2>
      <span v-if="f.active.value.length && f.total.value > 0 && showCount !== false" class="text-[12px] text-fg font-medium num" role="status">{{ f.shown.value.length }} of {{ f.total.value }} shown</span>
      <span v-tip="'Different fields combine with AND, picks inside one field with OR. The counts show what each pick would leave.'" class="text-[12px] text-fg-muted leading-snug flex-1 min-w-0 truncate">AND between fields, OR inside one</span>
      <UiPopover v-model:open="viewsOpen" align="end" width="340px">
        <template #trigger="{ toggle, open }">
          <UiButton size="xs" variant="ghost" icon="i-carbon-bookmark" :active="open" aria-haspopup="dialog" :aria-expanded="open" @click="toggle">
            Views<template v-if="sv.views.value.length">
              · {{ sv.views.value.length }}
            </template>
          </UiButton>
        </template>
        <div class="flex flex-col gap-2" role="group" aria-label="Saved views">
          <div class="flex gap-2 items-center">
            <UiInput v-model="name" class="flex-1" placeholder="Name this selection" @enter="saveView" @update:model-value="sv.clearError()" />
            <UiButton size="sm" @click="saveView">
              Save current
            </UiButton>
          </div>
          <span v-if="sv.error.value && renaming === null" class="text-[12px] text-fg-muted leading-snug" role="alert">{{ sv.error.value }}</span>
          <span v-if="!sv.views.value.length" class="text-[12px] text-fg-muted leading-snug">Save the filters, sort and search you have now to come back to them.</span>
          <div v-for="v in sv.views.value" :key="v.id" class="flex flex-wrap gap-1 items-center">
            <template v-if="renaming === v.id">
              <UiInput v-model="renameText" class="flex-1" placeholder="New name" @enter="doRename" @escape="renaming = null" @update:model-value="sv.clearError()" />
              <UiButton size="xs" variant="subtle" @click="doRename">
                Save name
              </UiButton>
              <UiButton size="xs" variant="ghost" @click="renaming = null">
                Cancel
              </UiButton>
              <span v-if="sv.error.value" class="text-[12px] text-fg-muted leading-snug w-full" role="alert">{{ sv.error.value }}</span>
            </template>
            <template v-else>
              <span class="text-[12.5px] text-fg flex-1 min-w-0 truncate">{{ v.name }}</span>
              <UiButton size="xs" variant="subtle" :aria-label="`Apply ${v.name}`" @click="applyView(v)">
                Apply
              </UiButton>
              <UiButton size="xs" variant="ghost" :aria-label="`Rename ${v.name}`" @click="startRename(v.id, v.name)">
                Rename
              </UiButton>
              <UiButton v-if="confirming !== v.id" size="xs" variant="ghost" :aria-label="`Delete ${v.name}`" @click="confirming = v.id">
                Delete
              </UiButton>
              <template v-else>
                <UiButton size="xs" variant="danger" @click="sv.remove(v.id); confirming = null">
                  Delete "{{ v.name }}"?
                </UiButton>
                <UiButton size="xs" variant="ghost" @click="confirming = null">
                  Keep
                </UiButton>
              </template>
            </template>
          </div>
        </div>
      </UiPopover>
      <UiButton size="xs" variant="ghost" :disabled="!f.active.value.length" @click="f.clear()">
        Clear filters
      </UiButton>
    </div>

    <!-- The switches, on one line that wraps only when it has to. -->
    <div class="flex flex-wrap gap-x-4 gap-y-1.5 items-center">
      <div class="flex gap-1 items-center" role="group" aria-label="Script type">
        <UiButton
          v-for="c in CATEGORY_CHIPS"
          :key="c.key"
          v-tip="'Paid scripts are hidden by default. Changing this reloads the list.'"
          size="xs"
          variant="subtle"
          :active="cats.choice.value[c.key]"
          :aria-pressed="cats.choice.value[c.key]"
          @click="cats.toggle(c.key)"
        >
          {{ c.label }}
        </UiButton>
      </div>
      <UiSegmented
        :model-value="f.filters.value.onlyNew ? 'new' : 'all'"
        :options="[{ value: 'all', label: 'Any', title: 'Every topic in the list' }, { value: 'new', label: 'New', title: 'Topics you have not opened that were posted since you last opened EroScripts' }]"
        size="xs"
        @update:model-value="(v: string) => f.setNew(v === 'new')"
      />
      <div class="flex gap-1.5 items-center" role="group" aria-label="Video">
        <span class="text-[12px] text-fg-muted">Video</span>
        <UiSegmented
          :model-value="video"
          :options="VIDEO_OPTIONS"
          size="xs"
          data-testid="es-video-filter"
          @update:model-value="(v: string) => f.setVideo(v as VideoChoice)"
        />
      </div>
      <UiSwitch
        v-if="video !== 'any'"
        :model-value="f.filters.value.includeUnchecked"
        size="sm"
        label="Include unchecked"
        class="!w-auto"
        @update:model-value="(on: boolean) => f.setIncludeUnchecked(on)"
      />
      <UiSwitch
        v-tip="'When on, an opened topic leaves the New, Unseen and Updated filters.'"
        :model-value="f.openedLeave.value"
        size="sm"
        label="Opened topics leave New / Unseen"
        class="!w-auto"
        @update:model-value="(on: boolean) => f.setOpenedLeave(on)"
      />
    </div>

    <div v-if="video !== 'any'" class="flex flex-wrap gap-x-2 gap-y-1 items-center" role="group" aria-label="Streamable check">
      <span class="text-[12px] text-fg-muted leading-snug">
        {{ f.unchecked.value }} {{ f.unchecked.value === 1 ? 'topic' : 'topics' }} not checked yet - open a post to check it{{ fetchPost ? ', or check them here' : '' }}.
      </span>
      <template v-if="fetchPost">
        <UiButton size="xs" variant="subtle" :disabled="check.running.value || !check.count.value || !signedIn" @click="check.run()">
          Check {{ check.count.value }} {{ check.count.value === 1 ? 'topic' : 'topics' }}
        </UiButton>
        <UiButton v-if="check.running.value" size="xs" variant="ghost" @click="check.cancel()">
          Cancel
        </UiButton>
        <span v-if="check.running.value" class="text-[12px] text-fg-muted leading-snug" role="status">Checking {{ check.progress.value.done }} / {{ check.progress.value.total }} …</span>
        <span v-else-if="check.result.value" class="text-[12px] text-fg-muted leading-snug" role="status">{{ checkSummary(check.result.value) }}</span>
        <span v-else-if="!signedIn" class="text-[12px] text-fg-muted leading-snug">Sign in to EroScripts to check topics.</span>
        <span
          v-tip="'The forum does not say which topics have a video playhound can stream (or only scripts), so each post has to be read once. One request every 1.5 s, you can cancel.'"
          class="i-carbon-information text-[14px] text-fg-faint"
          aria-label="Why topics have to be checked"
        />
      </template>
    </div>

    <!-- One row per field: label left, its chips right. -->
    <span v-if="f.total.value === 0" class="text-[12px] text-fg-muted leading-snug">Nothing in this list to filter yet.</span>
    <div v-else class="flex flex-col gap-1.5">
      <div v-if="f.filters.value.creators.length" class="flex gap-3 items-start" role="group" aria-label="Author">
        <span class="text-[12px] text-fg-muted font-medium pt-1 shrink-0 w-[5.25rem]">Author</span>
        <div class="flex flex-1 flex-wrap gap-1 min-w-0 items-center">
          <UiButton
            v-for="v in f.filters.value.creators"
            :key="v"
            v-tip="'Take this author off'"
            size="xs"
            variant="subtle"
            active
            icon-right="i-carbon-close"
            aria-pressed="true"
            @click="f.toggle('creators', v)"
          >
            {{ authorName(v) }}
          </UiButton>
        </div>
      </div>
      <div v-for="s in sections" :key="s.field" class="flex gap-3 items-start" role="group" :aria-label="s.label">
        <span class="text-[12px] text-fg-muted font-medium pt-1 shrink-0 w-[5.25rem]">{{ s.label }}</span>
        <div class="flex flex-1 flex-wrap gap-1 min-w-0 items-center">
          <UiButton
            v-for="x in chips(s.field, s.facets)"
            :key="x.value"
            size="xs"
            variant="subtle"
            :active="picked(s.field).includes(x.value)"
            :aria-pressed="picked(s.field).includes(x.value)"
            @click="f.toggle(s.field, x.value)"
          >
            {{ label(s.field, x) }} <span class="text-fg-muted num">{{ x.count }}</span>
          </UiButton>
          <span v-if="!s.facets.length" class="text-[12px] text-fg-muted leading-snug">Nothing to pick in this list.</span>
          <UiButton
            v-if="s.facets.length > SHOWN"
            size="xs"
            variant="ghost"
            class="!border !border-fg/30 !border-dashed"
            :aria-expanded="all.has(s.field)"
            @click="all.has(s.field) ? all.delete(s.field) : all.add(s.field)"
          >
            {{ all.has(s.field) ? 'Fewer' : `Show all ${s.facets.length}` }}
          </UiButton>
          <UiButton
            v-if="s.unknown && picked(s.field).length"
            v-tip="f.filters.value.includeUnknown[s.unknown] ? `Topics whose ${s.label.toLowerCase()} the classifier could not tell are listed too. Click to leave them out.` : `Topics whose ${s.label.toLowerCase()} the classifier could not tell are left out. Click to list them too.`"
            size="xs"
            variant="ghost"
            class="!border !border-dashed"
            :class="f.filters.value.includeUnknown[s.unknown] ? '!border-accent/50 !bg-accent-soft !text-accent-300' : '!border-fg/15 !text-fg-muted'"
            :icon="f.filters.value.includeUnknown[s.unknown] ? 'i-carbon-checkmark' : 'i-carbon-subtract'"
            :aria-pressed="f.filters.value.includeUnknown[s.unknown]"
            @click="f.setUnknown(s.unknown, !f.filters.value.includeUnknown[s.unknown])"
          >
            {{ f.filters.value.includeUnknown[s.unknown] ? 'With unknown' : 'Without unknown' }}
          </UiButton>
        </div>
      </div>

      <div class="flex gap-3 items-center" role="group" aria-label="Length in minutes">
        <span class="text-[12px] text-fg-muted font-medium shrink-0 w-[5.25rem]">Length</span>
        <div class="flex gap-1.5 items-center">
          <UiInput :model-value="secondsToMinutes(f.filters.value.minDuration)" type="number" placeholder="from" class="w-20" @update:model-value="setRange('min', $event)" />
          <span class="text-fg-faint" aria-hidden="true">–</span>
          <UiInput :model-value="secondsToMinutes(f.filters.value.maxDuration)" type="number" placeholder="to" class="w-20" @update:model-value="setRange('max', $event)" />
          <span class="text-[12px] text-fg-muted leading-snug">min</span>
          <UiButton
            v-if="f.filters.value.minDuration !== null || f.filters.value.maxDuration !== null"
            v-tip="f.filters.value.includeUnknown.duration ? 'Topics whose length the classifier could not tell are listed too. Click to leave them out.' : 'Topics whose length the classifier could not tell are left out. Click to list them too.'"
            size="xs"
            variant="ghost"
            class="!border !border-dashed"
            :class="f.filters.value.includeUnknown.duration ? '!border-accent/50 !bg-accent-soft !text-accent-300' : '!border-fg/15 !text-fg-muted'"
            :icon="f.filters.value.includeUnknown.duration ? 'i-carbon-checkmark' : 'i-carbon-subtract'"
            :aria-pressed="f.filters.value.includeUnknown.duration"
            @click="f.setUnknown('duration', !f.filters.value.includeUnknown.duration)"
          >
            {{ f.filters.value.includeUnknown.duration ? 'With unknown' : 'Without unknown' }}
          </UiButton>
        </div>
      </div>
    </div>

    <UiEmpty
      v-if="f.reason.value && f.total.value > 0"
      icon="i-carbon-filter"
      title="Nothing matches"
      :description="f.reason.value"
      size="sm"
    >
      <UiButton size="sm" @click="f.clear()">
        Clear filters
      </UiButton>
    </UiEmpty>
  </section>
</template>
