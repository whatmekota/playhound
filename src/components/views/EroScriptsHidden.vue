<script setup lang="ts">
import type { RuleKind } from '~/lib/hideRules'
import { ref } from 'vue'
import { addHideRule, hiddenTopics, hideRules, removeHideRule, unhideTopic } from '~/composables/useHiddenTopics'
import { describeReason } from '~/lib/hideRules'

/** Hidden topics with why, each with an undo, and the "always hide" rules. */
defineEmits<{ close: [] }>()

const KINDS: { value: RuleKind, label: string }[] = [
  { value: 'creator', label: 'Creator' },
  { value: 'tag', label: 'Tag' },
  { value: 'category', label: 'Category id' },
  { value: 'word', label: 'Title word' },
]
const kind = ref<RuleKind>('creator')
const value = ref('')

function add() {
  addHideRule(kind.value, String(value.value))
  value.value = ''
}
const fmtDate = (at: number) => (at ? new Date(at).toLocaleDateString() : '')
</script>

<template>
  <div class="p-1 flex flex-col gap-5">
    <div class="flex gap-2 items-center">
      <UiButton size="sm" variant="ghost" icon="i-carbon-arrow-left" @click="$emit('close')">
        Back
      </UiButton>
      <h2 class="text-[14px] text-fg font-medium">
        Hidden
      </h2>
    </div>

    <section class="flex flex-col gap-2" aria-label="Always hide">
      <p class="hint">
        Always hide: topics you listed that match are hidden here, and new ones as they arrive. Title words match whole words, any case.
      </p>
      <form class="flex gap-2 items-end" @submit.prevent="add">
        <UiSelect v-model="kind" label="Hide by" :options="KINDS" />
        <UiInput v-model="value" label="Value" class="flex-1" @enter="add" />
        <UiButton type="submit" size="sm" :disabled="!String(value).trim()">
          Add rule
        </UiButton>
      </form>
      <ul v-if="hideRules.rules.length" class="flex flex-col gap-1">
        <li v-for="r in hideRules.rules" :key="`${r.kind}:${r.value}`" class="text-[12.5px] flex gap-2 items-center">
          <UiBadge size="xs">
            {{ r.kind }}
          </UiBadge>
          <span class="text-fg flex-1 truncate">{{ r.value }}</span>
          <span class="text-fg-faint">{{ fmtDate(r.at) }}</span>
          <UiButton size="xs" variant="ghost" :aria-label="`Delete rule: ${r.kind} ${r.value}`" @click="removeHideRule(r)">
            Delete rule
          </UiButton>
        </li>
      </ul>
    </section>

    <section class="flex flex-col gap-1" aria-label="Hidden topics">
      <UiEmpty
        v-if="!hiddenTopics.length"
        icon="i-carbon-view-off"
        title="Nothing hidden"
        description="Hide a topic from its card, or add a rule above. Nothing is deleted: you can bring any of it back here."
        size="sm"
      />
      <div v-for="h in hiddenTopics" :key="h.topic.id" class="p-2 rounded-[var(--radius-md)] flex gap-3 items-center hover:bg-fg/4">
        <div class="flex flex-1 flex-col min-w-0">
          <span class="text-[13px] text-fg font-medium truncate">{{ h.topic.title }}</span>
          <span class="text-[11.5px] text-fg-faint truncate">{{ describeReason(h.reason) }}<template v-if="h.topic.creator"> · {{ h.topic.creator }}</template></span>
        </div>
        <UiButton size="xs" variant="subtle" :aria-label="`${h.reason.by === 'rule' ? 'Show anyway' : 'Undo hiding'}: ${h.topic.title}`" @click="unhideTopic(h.topic)">
          {{ h.reason.by === 'rule' ? 'Show anyway' : 'Undo' }}
        </UiButton>
      </div>
    </section>
  </div>
</template>
