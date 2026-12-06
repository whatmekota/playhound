<script setup lang="ts">
import type { BulkDraft, BulkField } from '~/lib/bulkMeta'
import type { VideoMeta } from '~/lib/idb'
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, ref, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import { toast } from '~/composables/useToast'
import { applyBulkEdit, BULK_LABELS, bulkDraft, bulkEdit, editedLabels, fieldEdit } from '~/lib/bulkMeta'
import { plural } from '~/lib/entryInfo'
import { videoMetaDb } from '~/lib/idb'
import { bulkInfoFor } from './bulkInfo'

/**
 * Info for a whole selection: who made the video and the script, the date
 * and the rating. A field the videos disagree on shows as Mixed and is left
 * alone unless it is changed or cleared on purpose (lib/bulkMeta.ts).
 */
type TextField = Exclude<BulkField, 'rating'>
const TEXT_FIELDS: { key: TextField, placeholder: string }[] = [
  { key: 'artist', placeholder: 'Who made the video' },
  { key: 'creator', placeholder: 'Who made the script' },
  { key: 'date', placeholder: '2024-10-05' },
]

const draft = ref<BulkDraft | null>(null)
const saving = ref(false)
const count = computed(() => bulkInfoFor.value?.length ?? 0)

const open = computed({
  get: () => !!bulkInfoFor.value,
  set: (v) => {
    if (!v)
      bulkInfoFor.value = null
  },
})

/** Saved info over the script's own, as the single-video dialog starts from. */
async function metaOf(e: VideoEntry): Promise<VideoMeta> {
  const stored = await videoMetaDb.get(e.name).catch(() => undefined)
  return { ...(e.scriptMeta ?? {}), ...(stored ?? e.userMeta ?? {}) }
}

let loadRun = 0
async function load() {
  const list = bulkInfoFor.value
  const run = ++loadRun
  draft.value = null
  if (!list?.length)
    return
  const metas = await Promise.all(list.map(metaOf))
  if (run === loadRun && bulkInfoFor.value === list)
    draft.value = bulkDraft(metas)
}

watch(bulkInfoFor, () => void load())

// ─── Fields ───────────────────────────────────────────────────────────────
const changed = (f: BulkField) => !!draft.value && fieldEdit(f, draft.value[f]) !== undefined

function text(f: TextField): string {
  const v = draft.value?.[f].value
  return typeof v === 'string' ? v : ''
}

function setText(f: TextField, v: string | number) {
  const d = draft.value?.[f]
  if (!d)
    return
  d.value = String(v)
  // Typing into a cleared field takes the clearing back once it holds something.
  if (d.cleared && String(v).trim())
    d.cleared = false
}

function placeholderOf(f: TextField, plain: string): string {
  const d = draft.value?.[f]
  if (d?.cleared)
    return 'Empty on all'
  return d?.mixed ? 'Mixed' : plain
}

/** Something to empty: a value, or the videos' differing ones. */
function canClear(f: BulkField): boolean {
  const d = draft.value?.[f]
  if (!d || changed(f))
    return false
  return d.mixed || d.value !== undefined
}

function clearField(f: BulkField) {
  const d = draft.value?.[f]
  if (!d)
    return
  d.value = f === 'rating' ? 0 : ''
  d.cleared = true
}

/** Back to how it opened: each video keeps its own. */
function resetField(f: BulkField) {
  const d = draft.value?.[f]
  if (!d)
    return
  d.value = d.initial
  d.cleared = false
}

const rating = computed(() => {
  const v = draft.value?.rating.value
  return typeof v === 'number' ? v : 0
})

function setRating(n: number) {
  const d = draft.value?.rating
  if (!d)
    return
  d.value = rating.value === n ? 0 : n
  d.cleared = false
}

const edit = computed(() => (draft.value ? bulkEdit(draft.value) : {}))
const dirty = computed(() => Object.keys(edit.value).length > 0)
const anyMixed = computed(() => !!draft.value && Object.values(draft.value).some(d => d.mixed))

// ─── Save ─────────────────────────────────────────────────────────────────
async function save() {
  const list = bulkInfoFor.value
  if (!list || !dirty.value || saving.value)
    return
  const change = edit.value
  saving.value = true
  try {
    let n = 0
    for (const e of list) {
      const next = applyBulkEdit(await metaOf(e), change)
      if (!next)
        continue
      await videoMetaDb.set(e.name, next)
      e.userMeta = next
      n++
    }
    toast.success(n ? `Info saved on ${plural(n, 'video')}` : 'Nothing to change', {
      detail: n ? editedLabels(change) : 'They all had that already',
      icon: 'i-carbon-tag-edit',
      key: 'meta',
    })
    bulkInfoFor.value = null
  }
  catch {
    toast.error('Could not save info')
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <UiModal
    v-model:open="open"
    title="Edit info"
    icon="i-carbon-tag-edit"
    width="460px"
    :subtitle="`For ${plural(count, 'video')}`"
    :persistent="saving"
  >
    <div v-if="draft" class="flex flex-col gap-4">
      <div class="gap-3 grid grid-cols-2">
        <UiInput
          v-for="f in TEXT_FIELDS"
          :key="f.key"
          :model-value="text(f.key)"
          :label="BULK_LABELS[f.key]"
          :placeholder="placeholderOf(f.key, f.placeholder)"
          :class="{ 'is-changed': changed(f.key) }"
          @update:model-value="setText(f.key, $event)"
          @enter="save"
        >
          <template #suffix>
            <button
              v-if="changed(f.key)"
              v-tip="draft[f.key].mixed ? 'Leave each video\'s own' : 'Undo'"
              type="button"
              class="text-accent-300 mr-1 rounded center shrink-0 h-6 w-6 pressable hover:bg-fg/8"
              :aria-label="draft[f.key].mixed ? 'Leave each video\'s own' : 'Undo'"
              @click="resetField(f.key)"
            >
              <span class="i-carbon-undo text-[13px]" />
            </button>
            <button
              v-else-if="canClear(f.key)"
              v-tip="'Clear on all'"
              type="button"
              class="text-fg-faint mr-1 rounded center shrink-0 h-6 w-6 pressable hover:text-fg hover:bg-fg/8"
              aria-label="Clear on all"
              @click="clearField(f.key)"
            >
              <span class="i-carbon-close text-[13px]" />
            </button>
          </template>
        </UiInput>

        <div class="flex flex-col gap-1" :class="{ 'is-changed': changed('rating') }">
          <span class="label">Rating</span>
          <div class="flex gap-0.5 h-7 items-center">
            <button
              v-for="n in 5"
              :key="n"
              type="button"
              class="text-[20px] focusable rounded center pressable"
              :class="rating >= n ? 'text-warn' : 'text-fg-faint hover:text-fg-muted'"
              :aria-label="`${n} star${n === 1 ? '' : 's'}`"
              @click="setRating(n)"
            >
              <span :class="rating >= n ? 'i-carbon-star-filled' : 'i-carbon-star'" />
            </button>
            <span v-if="draft.rating.cleared && !rating" class="hint ml-1.5 truncate">None on all</span>
            <span v-else-if="draft.rating.mixed && !changed('rating')" class="hint ml-1.5 truncate">Mixed</span>
            <button
              v-if="changed('rating')"
              v-tip="draft.rating.mixed ? 'Leave each video\'s own' : 'Undo'"
              type="button"
              class="text-accent-300 ml-auto rounded center shrink-0 h-6 w-6 pressable hover:bg-fg/8"
              :aria-label="draft.rating.mixed ? 'Leave each video\'s own' : 'Undo'"
              @click="resetField('rating')"
            >
              <span class="i-carbon-undo text-[13px]" />
            </button>
            <button
              v-else-if="canClear('rating')"
              v-tip="'Clear on all'"
              type="button"
              class="text-fg-faint ml-auto rounded center shrink-0 h-6 w-6 pressable hover:text-fg hover:bg-fg/8"
              aria-label="Clear on all"
              @click="clearField('rating')"
            >
              <span class="i-carbon-close text-[13px]" />
            </button>
          </div>
        </div>
      </div>

      <p class="hint">
        <template v-if="anyMixed">
          Mixed means the videos differ there. It stays that way unless you type over it or clear it.
        </template>
        Only what you change is saved. For tags, use Tags in the menu or on the selection bar.
      </p>
    </div>
    <div v-else class="text-[12px] text-fg-faint py-2 flex gap-2 items-center">
      <UiSpinner :size="12" /> Reading their info…
    </div>
    <template #footer>
      <UiButton variant="ghost" :disabled="saving" @click="open = false">
        Cancel
      </UiButton>
      <UiButton variant="primary" icon="i-carbon-checkmark" :disabled="!dirty" :loading="saving" @click="save">
        {{ dirty ? `Save to ${plural(count, 'video')}` : 'Save' }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style scoped>
.is-changed :deep(.label) {
  color: var(--accent-light);
}
</style>
