<script setup lang="ts">
import type { CreatorCount } from '~/lib/libraryQuery'
import { computed, nextTick, onMounted, ref } from 'vue'
import UiInput from '~/components/ui/UiInput.vue'
import { creatorKey } from '~/lib/libraryQuery'

/**
 * Everyone who made a script in the library, to filter by, with how many
 * videos each has. Stays open while picking, like the tag menu: a video
 * has one creator, so several picked show any of theirs.
 */
const props = defineProps<{ creators: CreatorCount[], selected: ReadonlySet<string> }>()
const emit = defineEmits<{ toggle: [key: string] }>()

const find = ref('')
const findEl = ref<InstanceType<typeof UiInput> | null>(null)
// `autofocus` only counts on page load; the menu mounts later, when opened.
onMounted(() => nextTick(() => findEl.value?.focus()))

/** The search box only once there are enough to look through. */
const searchable = computed(() => props.creators.length > 8)

const list = computed(() => {
  const q = creatorKey(find.value)
  return q ? props.creators.filter(c => c.key.includes(q)) : props.creators
})

function onEnter() {
  const first = list.value[0]
  if (first)
    emit('toggle', first.key)
}
</script>

<template>
  <div class="p-1.5 flex flex-col gap-1.5 w-[240px]">
    <UiInput v-if="searchable" ref="findEl" v-model="find" icon="i-carbon-search" placeholder="Find a creator" @enter="onEnter" />
    <div class="scroll-y flex flex-col max-h-[300px]">
      <button
        v-for="c in list"
        :key="c.key"
        type="button"
        role="menuitemcheckbox"
        :aria-checked="props.selected.has(c.key)"
        class="px-2 text-left focusable rounded-[var(--radius-sm)] flex shrink-0 gap-2 h-8 transition-colors items-center hover:bg-fg/8"
        @click="emit('toggle', c.key)"
      >
        <span class="i-carbon-user text-[13px] text-fg-faint shrink-0" />
        <span class="text-[12.5px] text-fg flex-1 min-w-0 truncate">{{ c.name }}</span>
        <span class="text-[11px] text-fg-faint num">{{ c.count.toLocaleString() }}</span>
        <span class="i-carbon-checkmark text-[14px] text-accent-300 shrink-0" :class="props.selected.has(c.key) ? '' : 'opacity-0'" />
      </button>
      <p v-if="!list.length" class="hint px-2 py-3">
        {{ find ? 'No creator matches.' : 'No creators yet. A script\'s info or a forum download names one.' }}
      </p>
    </div>
    <p class="hint px-2 pb-1">
      Or type <span class="text-fg-muted font-mono">creator:name</span> in the search.
    </p>
  </div>
</template>
