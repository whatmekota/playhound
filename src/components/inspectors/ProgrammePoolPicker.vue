<script setup lang="ts">
import { computed } from 'vue'
import UiField from '~/components/ui/UiField.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import { MAX_POOL_LISTS } from '~/lib/programme'
import { useProgrammeStore } from '~/stores/programmeStore'

/**
 * Where a programme (or one of its phases) takes its videos from: the whole
 * library (for a phase, the programme's), or the playlists picked here,
 * smart ones too. Kept as playlist ids; one that isn't here any more shows
 * as missing, to drop by hand, since a run falls back without it anyway.
 */
const props = defineProps<{
  /** A phase's picker: "the programme's" rather than "the whole library". */
  phase?: boolean
}>()

/** Absent: the whole library (a phase: the programme's). A list, even empty: these playlists. */
const ids = defineModel<string[] | undefined>()

const prog = useProgrammeStore()

const on = computed(() => Array.isArray(ids.value))
const picked = computed(() => new Set(ids.value ?? []))
const choices = computed(() => prog.playlistChoices)
const missing = computed(() => (ids.value ?? []).filter(id => !choices.value.some(c => c.id === id)))

const MODES = computed(() => [
  { value: 'all' as const, label: props.phase ? 'Same as the programme' : 'Whole library' },
  { value: 'lists' as const, label: props.phase ? 'Own playlists' : 'Playlists' },
])

function setOn(v: 'all' | 'lists') {
  ids.value = v === 'lists' ? [...(ids.value ?? [])] : undefined
}

function toggle(id: string) {
  const list = ids.value ?? []
  if (list.includes(id))
    ids.value = list.filter(x => x !== id)
  else if (list.length < MAX_POOL_LISTS)
    ids.value = [...list, id]
}

const plural = (n: number) => `${n} scripted ${n === 1 ? 'video' : 'videos'}`

const hint = computed(() => {
  if (!on.value)
    return props.phase ? 'Whatever the programme plays.' : `${plural(prog.scriptedCount)}.`
  if (!ids.value?.length)
    return `Pick one or more. Until then, ${props.phase ? 'the programme\'s videos' : 'the whole library'}.`
  const n = prog.scriptedIn(ids.value)
  const gone = n.missing ? ` ${n.missing === 1 ? 'One isn\'t' : `${n.missing} aren't`} here any more.` : ''
  return n.videos
    ? `${plural(n.videos)} between them.${gone}`
    : `No scripted videos in these, so ${props.phase ? 'the programme\'s videos play' : 'the whole library plays'} instead.${gone}`
})
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <UiField :label="phase ? 'Videos' : 'Videos from'" :hint="hint" stacked>
      <UiSegmented :model-value="on ? 'lists' : 'all'" :options="MODES" size="xs" block @update:model-value="setOn" />
    </UiField>
    <div v-if="on" class="flex flex-wrap gap-1 max-h-48 overflow-y-auto" role="group" :aria-label="phase ? 'Playlists for this phase' : 'Playlists for this programme'">
      <button
        v-for="id in missing"
        :key="id"
        v-tip="'Deleted, or from another machine. Remove it from this programme.'"
        type="button"
        class="pool-chip is-on is-missing focusable pressable"
        @click="toggle(id)"
      >
        <span class="i-carbon-warning-alt text-[12px] shrink-0" />
        Missing playlist
        <span class="i-carbon-close text-[11px] opacity-70" />
      </button>
      <button
        v-for="c in choices"
        :key="c.id"
        v-tip="c.smart ? 'Smart playlist: whatever matches its rules now' : undefined"
        type="button"
        class="pool-chip focusable pressable"
        :class="[picked.has(c.id) ? 'is-on' : '', c.videos ? '' : 'is-empty']"
        :aria-pressed="picked.has(c.id)"
        @click="toggle(c.id)"
      >
        <span v-if="c.smart" class="i-carbon-filter text-[11px] shrink-0" />
        <span class="truncate">{{ c.name }}</span>
        <span class="text-[10.5px] num opacity-60">{{ c.videos }}</span>
      </button>
      <span v-if="!choices.length" class="hint">No playlists yet. Make one in Playlists.</span>
    </div>
  </div>
</template>

<style scoped>
.pool-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  color: var(--text-muted);
  font-size: 12px;
  white-space: nowrap;
}
.pool-chip:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
.pool-chip.is-empty:not(.is-on) {
  opacity: 0.55;
}
.pool-chip.is-on,
.pool-chip.is-on:hover {
  color: var(--accent-light);
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  background: var(--accent-soft);
}
.pool-chip.is-missing,
.pool-chip.is-missing:hover {
  color: var(--warn);
  border-color: color-mix(in srgb, var(--warn) 45%, transparent);
  background: color-mix(in srgb, var(--warn) 8%, transparent);
}
</style>
