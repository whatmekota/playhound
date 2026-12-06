<script setup lang="ts">
import type { TagEdit } from './useLibraryTags'
import { computed, nextTick, ref, watch } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiModal from '~/components/ui/UiModal.vue'
import { useRules } from '~/composables/useRules'
import { toast } from '~/composables/useToast'
import { plural } from '~/lib/entryInfo'
import { renameTagInRules, ruleNamesTag } from '~/lib/rules'
import { autoTagDef, normalizeTag } from '~/lib/tags'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaylistStore } from '~/stores/playlistStore'
import { useLibraryTags } from './useLibraryTags'

const emit = defineEmits<{ done: [from: string, to: string | null] }>()
/**
 * Rename… or Delete… one of your tags, on every video that has it (from the
 * Tags filter menu or a tag's chip). Renaming onto a tag you have already
 * makes the two one, and smart playlists and rules that name the tag follow
 * the new name. Deleting leaves their rules as they are, and says so.
 * Automatic tags are never offered here.
 */
const edit = defineModel<TagEdit | null>({ default: null })
const library = useLibraryStore()
const plStore = usePlaylistStore()
const tags = useLibraryTags()
const { config } = useRules()

const name = ref('')
const busy = ref(false)
const input = ref<InstanceType<typeof UiInput> | null>(null)

const open = computed({
  get: () => !!edit.value,
  set: (v) => {
    if (!v && !busy.value)
      edit.value = null
  },
})

watch(edit, (e) => {
  if (e?.mode !== 'rename')
    return
  name.value = e.tag
  void nextTick(() => {
    input.value?.focus()
    input.value?.select()
  })
})

const tag = computed(() => edit.value?.tag ?? '')
const renaming = computed(() => edit.value?.mode === 'rename')
const tagged = computed(() => library.videosTagged(tag.value))

const next = computed(() => normalizeTag(name.value))
/** Renaming onto one of your tags: the two become one. */
const merging = computed(() => renaming.value && next.value !== tag.value && tags.manualNames.value.includes(next.value))
const problem = computed(() => {
  if (!renaming.value || !next.value || next.value === tag.value)
    return ''
  return autoTagDef(next.value) ? `“${next.value}” is an automatic tag. Pick another name.` : ''
})
const ready = computed(() => !renaming.value || (!!next.value && next.value !== tag.value && !problem.value))

/** Videos with either tag once they are one. */
const mergedCount = computed(() => new Set([...tagged.value, ...library.videosTagged(next.value)]).size)

/** Smart playlists and rules that name the tag, in words: "The smart playlist Anime and 2 rules". */
const naming = computed(() => {
  const lists = plStore.smartNaming(tag.value).map(p => `“${p.name}”`)
  const rules = config.value.rules.filter(r => ruleNamesTag(r, tag.value)).length
  const parts: string[] = []
  if (lists.length)
    parts.push(`${lists.length === 1 ? 'The smart playlist' : 'The smart playlists'} ${andList(lists)}`)
  if (rules)
    parts.push(parts.length ? plural(rules, 'rule') : rules === 1 ? 'A rule' : `${rules} rules`)
  return { text: andList(parts), many: lists.length + rules > 1 }
})

function andList(items: string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

const title = computed(() => (renaming.value ? `Rename the tag “${tag.value}”` : `Delete the tag “${tag.value}”?`))
const subtitle = computed(() => (renaming.value ? `On ${plural(tagged.value.length, 'video')}` : `Takes it off ${plural(tagged.value.length, 'video')}.`))

async function save() {
  const from = tag.value
  if (!edit.value || !ready.value || busy.value)
    return
  busy.value = true
  try {
    if (renaming.value) {
      const to = next.value
      const merged = merging.value
      const changed = await library.renameTag(from, to)
      const lists = plStore.renameTagInSmart(from, to).length
      const rules = renameTagInRules(config.value, from, to).length
      const along = [lists ? plural(lists, 'smart playlist') : '', rules ? plural(rules, 'rule') : ''].filter(Boolean)
      toast.success(merged ? `Merged into “${to}”` : `Renamed to “${to}”`, {
        detail: [plural(changed.length, 'video'), ...along].join(', '),
        icon: 'i-carbon-tag',
        key: 'tag-edit',
      })
      emit('done', from, to)
    }
    else {
      const changed = await library.deleteTag(from)
      toast(`Deleted “${from}”`, {
        detail: `Taken off ${plural(changed.length, 'video')}`,
        icon: 'i-carbon-trash-can',
        key: 'tag-edit',
        action: changed.length ? { label: 'Undo', run: () => void library.editTags(changed, [from]) } : undefined,
      })
      emit('done', from, null)
    }
    edit.value = null
  }
  catch {
    toast.error('Could not save tags')
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="title"
    :subtitle="subtitle"
    :icon="renaming ? 'i-carbon-tag-edit' : 'i-carbon-trash-can'"
    width="420px"
    :persistent="busy"
  >
    <div v-if="renaming || naming.text" class="flex flex-col gap-2.5">
      <template v-if="renaming">
        <UiInput ref="input" v-model="name" size="md" placeholder="New name" @enter="save" />
        <p v-if="problem" class="hint text-warn">
          {{ problem }}
        </p>
        <p v-else-if="merging" class="hint">
          You have a tag “{{ next }}” already: the two become one, on {{ plural(mergedCount, 'video') }}.
        </p>
        <p v-if="naming.text" class="hint">
          {{ naming.text }} {{ naming.many ? 'name' : 'names' }} it, and {{ naming.many ? 'follow' : 'follows' }} the new name.
        </p>
      </template>
      <p v-else-if="naming.text" class="text-[13px] text-fg-muted">
        {{ naming.text }} {{ naming.many ? 'name' : 'names' }} it. {{ naming.many ? 'Their rules stay' : 'Its rule stays' }} as {{ naming.many ? 'they are' : 'it is' }}, with no video tagged “{{ tag }}” any more.
      </p>
    </div>
    <template #footer>
      <UiButton variant="ghost" :disabled="busy" @click="open = false">
        Cancel
      </UiButton>
      <UiButton
        :variant="renaming ? 'primary' : 'danger'"
        :icon="renaming ? 'i-carbon-checkmark' : 'i-carbon-trash-can'"
        :disabled="!ready"
        :loading="busy"
        @click="save"
      >
        {{ renaming ? (merging ? 'Merge' : 'Rename') : 'Delete tag' }}
      </UiButton>
    </template>
  </UiModal>
</template>
