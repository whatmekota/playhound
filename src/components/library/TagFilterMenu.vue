<script setup lang="ts">
import type { MenuItem } from '~/components/ui/menu'
import { computed, nextTick, onMounted, ref } from 'vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiMenu from '~/components/ui/UiMenu.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import { autoTagDef, normalizeTag } from '~/lib/tags'
import TagPill from './TagPill.vue'
import { useLibraryTags } from './useLibraryTags'

/**
 * Every tag in the library, to filter by, and "No tags" for videos with
 * none of your own. Stays open while tags are picked: choosing two or three
 * is the usual case, and a menu that closed after each would make that a
 * chore. Each of your own tags has a menu to rename or delete it everywhere.
 */
const props = defineProps<{
  selected: ReadonlySet<string>
  /** The "No tags" filter is on. */
  untagged?: boolean
  /** Videos with no tags of their own. */
  untaggedCount?: number
}>()
const emit = defineEmits<{
  toggle: [tag: string]
  untagged: []
  rename: [tag: string]
  delete: [tag: string]
}>()

const tags = useLibraryTags()
const find = ref('')
const findEl = ref<InstanceType<typeof UiInput> | null>(null)
// `autofocus` only counts on page load; the menu mounts later, when opened.
onMounted(() => nextTick(() => findEl.value?.focus()))

const list = computed(() => {
  const q = normalizeTag(find.value)
  return q ? tags.all.value.filter(t => t.tag.includes(q)) : tags.all.value
})
const manual = computed(() => list.value.filter(t => !t.auto))
const auto = computed(() => list.value.filter(t => t.auto))

/** "No tags" once you have tags of your own (or while it is on), and when the search could mean it. */
const showUntagged = computed(() => {
  if (!props.untagged && !tags.manualNames.value.length)
    return false
  const q = normalizeTag(find.value)
  return !q || 'no tags'.includes(q) || q === 'none'
})

/** Your own tags can be renamed or deleted; one named like an automatic tag can't, so the two stay apart. */
const editable = (t: { tag: string, auto: boolean }) => !t.auto && !autoTagDef(t.tag)
function tagMenu(tag: string): MenuItem[] {
  return [
    { label: 'Rename tag…', icon: 'i-carbon-edit', run: () => emit('rename', tag) },
    { label: 'Delete tag…', icon: 'i-carbon-trash-can', danger: true, run: () => emit('delete', tag) },
  ]
}

function onEnter() {
  const first = list.value[0]
  if (first)
    emit('toggle', first.tag)
}
</script>

<template>
  <div class="p-1.5 flex flex-col gap-1.5 w-[240px]">
    <UiInput ref="findEl" v-model="find" icon="i-carbon-search" placeholder="Find a tag" @enter="onEnter" />
    <div class="scroll-y flex flex-col max-h-[300px]">
      <div v-if="showUntagged" class="mt-1 flex shrink-0 items-center">
        <button
          type="button"
          role="menuitemcheckbox"
          :aria-checked="!!untagged"
          class="px-2 text-left focusable rounded-[var(--radius-sm)] flex flex-1 gap-2 h-8 min-w-0 transition-colors items-center hover:bg-fg/8"
          @click="emit('untagged')"
        >
          <span class="text-[12.5px] text-fg flex-1 min-w-0 truncate">No tags</span>
          <span class="text-[11px] text-fg-faint num">{{ (untaggedCount ?? 0).toLocaleString() }}</span>
          <span class="i-carbon-checkmark text-[14px] text-accent-300 shrink-0" :class="untagged ? '' : 'opacity-0'" />
        </button>
        <span v-if="manual.length" class="shrink-0 w-7" aria-hidden="true" />
      </div>
      <template v-for="group in [{ id: 'manual', title: 'Your tags', rows: manual }, { id: 'auto', title: 'Automatic', rows: auto }]" :key="group.id">
        <template v-if="group.rows.length">
          <p class="eyebrow px-2 pb-1 pt-2">
            {{ group.title }}
          </p>
          <div v-for="t in group.rows" :key="t.tag" class="flex shrink-0 items-center">
            <button
              type="button"
              role="menuitemcheckbox"
              :aria-checked="props.selected.has(t.tag)"
              class="px-2 text-left focusable rounded-[var(--radius-sm)] flex flex-1 gap-2 h-8 min-w-0 transition-colors items-center hover:bg-fg/8"
              @click="emit('toggle', t.tag)"
            >
              <span class="flex-1 min-w-0"><TagPill :tag="t.tag" :auto="t.auto" /></span>
              <span class="text-[11px] text-fg-faint num">{{ t.count.toLocaleString() }}</span>
              <span class="i-carbon-checkmark text-[14px] text-accent-300 shrink-0" :class="props.selected.has(t.tag) ? '' : 'opacity-0'" />
            </button>
            <UiPopover v-if="editable(t)" placement="bottom" align="end" flush>
              <template #trigger="{ toggle, open }">
                <UiIconButton icon="i-carbon-overflow-menu-vertical" :label="`More for ${t.tag}`" size="sm" :active="open" @click="toggle" />
              </template>
              <template #default="{ close }">
                <div class="p-1">
                  <UiMenu :items="tagMenu(t.tag)" @done="close" />
                </div>
              </template>
            </UiPopover>
            <span v-else-if="group.id === 'manual'" class="shrink-0 w-7" aria-hidden="true" />
          </div>
        </template>
      </template>
      <p v-if="!list.length && !showUntagged" class="hint px-2 py-3">
        {{ find ? 'No tag matches.' : 'No tags yet. Add some from a video\'s menu.' }}
      </p>
    </div>
    <p class="hint px-2 pb-1">
      Or type <span class="text-fg-muted font-mono">tag:name</span> or <span class="text-fg-muted font-mono">-tag:name</span> in the search.
    </p>
  </div>
</template>
