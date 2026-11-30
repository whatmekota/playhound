<script setup lang="ts">
import type { useTopicFilters } from '~/composables/useTopicFilters'
import type { ViewMode } from '~/lib/savedViews'
import type { Facet, PickField } from '~/lib/topicFilters'
import { computed, ref } from 'vue'
import { useSavedViews } from '~/composables/useSavedViews'
import { useScriptCategories } from '~/composables/useScriptCategories'
import { checkSummary, useStreamCheck } from '~/composables/useStreamCheck'
import { categoryLabel, FREE_CATEGORY, PAID_CATEGORY } from '~/lib/scriptCategories'
import { minutesToSeconds, secondsToMinutes } from '~/lib/topicFilters'

/**
 * Filter panel: chips with counts per field, a duration range, Clear filters and the reason when
 * nothing is left, and the saved views. `mode` is the list's sort, period, tags and search as it
 * is now; a view applies its own back through `applyMode`. Status holds the personal chips: Saved
 * (the starred posts, same as the Saved list) and Updated (opened before, changed since).
 */
const props = defineProps<{ f: ReturnType<typeof useTopicFilters>, mode: ViewMode, fetchPost?: (postId: number, signal?: AbortSignal) => Promise<Response>, signedIn?: boolean }>()
const emit = defineEmits<{ applyMode: [mode: ViewMode] }>()

const SECTIONS: { field: PickField, label: string, unknown?: 'axes' | 'formats' }[] = [
  { field: 'status', label: 'Status' },
  { field: 'downloaded', label: 'Downloaded' },
  { field: 'axes', label: 'Axes', unknown: 'axes' },
  { field: 'formats', label: 'Format', unknown: 'formats' },
  { field: 'categories', label: 'Category' },
  { field: 'creators', label: 'Creator' },
  { field: 'tags', label: 'Tags' },
]
const SHOWN = 12
const all = ref(new Set<PickField>())
const label = (field: PickField, x: { label: string }) => (field === 'categories' ? categoryLabel(x.label) : field === 'downloaded' ? x.label.charAt(0).toUpperCase() + x.label.slice(1) : x.label)
/** Each section with its counts, read once per change (the template reads them several times). */
const sections = computed(() => SECTIONS.map(s => ({ ...s, facets: props.f.facets(s.field) })))
const cats = useScriptCategories()
const CATEGORY_CHIPS = [{ key: 'free', label: categoryLabel(FREE_CATEGORY) }, { key: 'paid', label: categoryLabel(PAID_CATEGORY) }] as const
const picked = (field: PickField) => props.f.filters.value[field] as string[]
function chips(field: PickField, list: Facet[]) {
  return all.value.has(field) ? list : list.filter((x, i) => i < SHOWN || picked(field).includes(x.value))
}

function setRange(which: 'min' | 'max', v: string | number) {
  const secs = minutesToSeconds(v)
  const { minDuration, maxDuration } = props.f.filters.value
  props.f.setDuration(which === 'min' ? secs : minDuration, which === 'max' ? secs : maxDuration)
}

/** "Streamable only" needs each post read once: one click, one bounded run (streamCheck.ts). */
const check = useStreamCheck({ candidates: () => props.f.toCheck.value, fetchPost: (id, signal) => props.fetchPost!(id, signal), signedIn: () => !!props.signedIn })

const sv = useSavedViews()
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
</script>

<template>
  <section class="p-3 border border-fg/8 rounded-[var(--radius-md)] flex flex-col gap-3" aria-label="Filters">
    <div class="flex gap-2 items-center">
      <h2 class="text-[13px] text-fg font-medium">
        Filters
      </h2>
      <span class="hint flex-1">Fields combine with AND, picks inside a field with OR. Counts show what each pick would leave.</span>
      <UiButton size="xs" variant="ghost" :disabled="!f.active.value.length" @click="f.clear()">
        Clear filters
      </UiButton>
    </div>

    <div class="flex flex-col gap-1" aria-label="Script type" role="group">
      <div class="flex gap-2 items-center">
        <span class="text-[12px] text-fg-muted font-medium">Script type</span>
        <span class="hint">Paid scripts are hidden by default. Changing this reloads the list.</span>
      </div>
      <div class="flex flex-wrap gap-1">
        <UiButton
          v-for="c in CATEGORY_CHIPS"
          :key="c.key"
          size="xs"
          variant="subtle"
          :active="cats.choice.value[c.key]"
          :aria-pressed="cats.choice.value[c.key]"
          @click="cats.toggle(c.key)"
        >
          {{ c.label }}
        </UiButton>
      </div>
    </div>

    <div class="flex flex-col gap-1" role="group" aria-label="New and streamable">
      <div class="flex gap-3 items-center">
        <UiSegmented
          :model-value="f.filters.value.onlyNew ? 'new' : 'all'"
          :options="[{ value: 'all', label: 'All', title: 'Every topic in the list' }, { value: 'new', label: 'New', title: 'Topics you have not opened that were posted since you last opened EroScripts' }]"
          size="xs"
          @update:model-value="(v: string) => f.setNew(v === 'new')"
        />
        <UiSwitch
          :model-value="f.filters.value.streamableOnly"
          size="sm"
          label="Streamable only"
          class="!w-auto"
          @update:model-value="(on: boolean) => f.setStreamableOnly(on)"
        />
        <UiSwitch
          v-if="f.filters.value.streamableOnly"
          :model-value="f.filters.value.includeUnchecked"
          size="sm"
          label="Include unchecked"
          class="!w-auto"
          @update:model-value="(on: boolean) => f.setIncludeUnchecked(on)"
        />
      </div>
      <span v-if="f.filters.value.streamableOnly" class="hint">
        {{ f.unchecked.value }} {{ f.unchecked.value === 1 ? 'topic' : 'topics' }} not checked yet - open a post to check it{{ fetchPost ? ', or check them here' : '' }}.
      </span>
      <div v-if="f.filters.value.streamableOnly && fetchPost" class="flex flex-col gap-1">
        <div class="flex gap-2 items-center">
          <UiButton size="xs" variant="subtle" :disabled="check.running.value || !check.count.value || !signedIn" @click="check.run()">
            Check {{ check.count.value }} {{ check.count.value === 1 ? 'topic' : 'topics' }}
          </UiButton>
          <UiButton v-if="check.running.value" size="xs" variant="ghost" @click="check.cancel()">
            Cancel
          </UiButton>
          <span v-if="check.running.value" class="hint" role="status">Checking {{ check.progress.value.done }} / {{ check.progress.value.total }} …</span>
          <span v-else-if="check.result.value" class="hint" role="status">{{ checkSummary(check.result.value) }}</span>
          <span v-else-if="!signedIn" class="hint">Sign in to EroScripts to check topics.</span>
        </div>
        <span class="hint">The forum does not say which topics have a video playhound can stream, so each post has to be read once. One request every 1.5 s, you can cancel.</span>
      </div>
    </div>

    <div class="flex flex-col gap-1" role="group" aria-label="Opened topics">
      <UiSwitch
        :model-value="f.openedLeave.value"
        size="sm"
        label="Opened topics leave New / Unseen / Updated"
        class="!w-auto"
        @update:model-value="(on: boolean) => f.setOpenedLeave(on)"
      />
      <span class="hint">When on, an opened topic leaves these filters.</span>
    </div>

    <div v-for="s in sections" :key="s.field" class="flex flex-col gap-1">
      <div class="flex gap-2 items-center">
        <span class="text-[12px] text-fg-muted font-medium">{{ s.label }}</span>
        <UiSwitch
          v-if="s.unknown"
          :model-value="f.filters.value.includeUnknown[s.unknown]"
          size="sm"
          :label="`Include unknown ${s.label.toLowerCase()}`"
          class="!w-auto"
          @update:model-value="(on: boolean) => f.setUnknown(s.unknown!, on)"
        />
      </div>
      <div class="flex flex-wrap gap-1">
        <UiButton
          v-for="x in chips(s.field, s.facets)"
          :key="x.value"
          size="xs"
          variant="subtle"
          :active="picked(s.field).includes(x.value)"
          :aria-pressed="picked(s.field).includes(x.value)"
          @click="f.toggle(s.field, x.value)"
        >
          {{ label(s.field, x) }} <span class="text-fg-faint num">{{ x.count }}</span>
        </UiButton>
        <span v-if="!s.facets.length" class="hint">Nothing to pick in this list.</span>
        <UiButton
          v-if="s.facets.length > SHOWN"
          size="xs"
          variant="ghost"
          @click="all.has(s.field) ? all.delete(s.field) : all.add(s.field)"
        >
          {{ all.has(s.field) ? 'Fewer' : `All ${s.facets.length}` }}
        </UiButton>
      </div>
    </div>

    <div class="flex flex-col gap-1">
      <div class="flex gap-2 items-center">
        <span class="text-[12px] text-fg-muted font-medium">Duration (minutes)</span>
        <UiSwitch
          :model-value="f.filters.value.includeUnknown.duration"
          size="sm"
          label="Include unknown duration"
          class="!w-auto"
          @update:model-value="(on: boolean) => f.setUnknown('duration', on)"
        />
      </div>
      <div class="flex gap-2 items-end">
        <UiInput :model-value="secondsToMinutes(f.filters.value.minDuration)" type="number" label="From" placeholder="any" @update:model-value="setRange('min', $event)" />
        <UiInput :model-value="secondsToMinutes(f.filters.value.maxDuration)" type="number" label="To" placeholder="any" @update:model-value="setRange('max', $event)" />
      </div>
    </div>

    <div class="flex flex-col gap-1" aria-label="Saved views" role="group">
      <span class="text-[12px] text-fg-muted font-medium">Saved views</span>
      <div class="flex gap-2 items-end">
        <UiInput v-model="name" label="Name" placeholder="Name this selection" @enter="saveView" @update:model-value="sv.clearError()" />
        <UiButton size="sm" @click="saveView">
          Save current
        </UiButton>
      </div>
      <span v-if="sv.error.value && renaming === null" class="hint" role="alert">{{ sv.error.value }}</span>
      <span v-if="!sv.views.value.length" class="hint">Save the filters, sort and search you have now to come back to them.</span>
      <div v-for="v in sv.views.value" :key="v.id" class="flex flex-wrap gap-1 items-center">
        <template v-if="renaming === v.id">
          <UiInput v-model="renameText" label="New name" @enter="doRename" @escape="renaming = null" @update:model-value="sv.clearError()" />
          <UiButton size="xs" variant="subtle" @click="doRename">
            Save name
          </UiButton>
          <UiButton size="xs" variant="ghost" @click="renaming = null">
            Cancel
          </UiButton>
          <span v-if="sv.error.value" class="hint" role="alert">{{ sv.error.value }}</span>
        </template>
        <template v-else>
          <span class="text-[12.5px] text-fg flex-1 min-w-0 truncate">{{ v.name }}</span>
          <UiButton size="xs" variant="subtle" :aria-label="`Apply ${v.name}`" @click="f.replace(v.filters); emit('applyMode', v.mode)">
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

    <UiEmpty
      v-if="f.reason.value"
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
