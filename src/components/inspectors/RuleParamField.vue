<script setup lang="ts">
import type { ParamKind, RuleParams } from '~/lib/rules'
import { computed } from 'vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSignedInput from '~/components/ui/UiSignedInput.vue'
import { pluginKey } from '~/lib/playerControls'
import {
  cleanTag,
  findPluginCommand,
  isSignedParam,
  MOTION_SOURCE_NAMES,
  roundParam,
  RULE_PHASES,
  STROKE_OPTIONS,
  VIBE_CURVE_OPTIONS,
} from '~/lib/rules'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePluginStore } from '~/stores/pluginStore'
import RuleVideoPicker from './RuleVideoPicker.vue'

/**
 * The field after a trigger, condition or action in the Rules panel: a
 * number, a phase, a tag, words, or a pick (strokes, a vibration curve, a
 * plugin command, a video). Changes go up as a patch for the panel to apply.
 * A command or a video wants a line of its own, and says plainly underneath
 * when what was picked is not there to run.
 */
const props = defineProps<{
  item: RuleParams
  param: ParamKind
  /** Where a number is kept (lib/rules kindRange): typing past the top stops at it. */
  range?: readonly [number, number]
}>()

const emit = defineEmits<{ update: [patch: RuleParams] }>()

const UNIT: Partial<Record<NonNullable<ParamKind>, string>> = {
  bpm: 'bpm',
  rise: 'bpm',
  over: 'bpm',
  minutes: 'min',
  percent: '%',
  delta: '%',
  seconds: 's',
  count: 'edges',
}

const NUMBER = new Set<ParamKind>(['bpm', 'rise', 'over', 'minutes', 'percent', 'delta', 'seconds', 'count', 'speed'])

function setNumber(raw: string | number) {
  let v = typeof raw === 'number' ? raw : Number.parseFloat(raw)
  if (!Number.isFinite(v))
    return
  // Only the top while typing: holding the bottom would fight the first digit (6 of 60 under 10).
  if (props.range)
    v = Math.min(props.range[1], isSignedParam(props.param) ? Math.max(props.range[0], v) : v)
  emit('update', { value: roundParam(props.param, v) })
}

// ─── Plugin commands ──────────────────────────────────────────────────────────

const plugins = usePluginStore()
const commandKey = computed(() => (props.item.plugin && props.item.command ? pluginKey(props.item.plugin, props.item.command) : ''))
const commandOptions = computed(() => {
  const opts: { value: string, label: string, disabled?: boolean }[] = plugins.commandGroups.flatMap(p =>
    p.commands.map(c => ({ value: pluginKey(p.manifest.id, c.id), label: `${p.manifest.name}: ${c.title}` })))
  const cur = commandKey.value
  if (!cur)
    opts.unshift({ value: '', label: opts.length ? 'Pick a command' : 'No plugin commands', disabled: true })
  // Picked before, and its plugin is off or gone now: still shown, by the name it had.
  else if (!opts.some(o => o.value === cur))
    opts.unshift({ value: cur, label: props.item.label || cur, disabled: true })
  return opts
})
function pickCommand(key: string) {
  for (const p of plugins.commandGroups) {
    const c = p.commands.find(x => pluginKey(p.manifest.id, x.id) === key)
    if (c)
      return emit('update', { plugin: p.manifest.id, command: c.id, label: `${p.manifest.name}: ${c.title}` })
  }
}

// ─── Notes, when what was picked is not there ─────────────────────────────────

const library = useLibraryStore()
const note = computed(() => {
  if (props.param === 'command') {
    const found = findPluginCommand(plugins.plugins, props.item)
    if (!('why' in found))
      return ''
    if (!commandKey.value)
      return plugins.commandGroups.length ? '' : 'No plugin that is on has commands. Switch one on in Plugins.'
    return `${found.why}, so this does nothing.`
  }
  // An empty library may just be loading still: only a full one can say it is gone.
  if (props.param === 'video' && props.item.video && library.videos.length && !library.videos.some(v => v.name === props.item.video))
    return 'Not in the library any more, so this does nothing.'
  return ''
})
</script>

<template>
  <UiSelect
    v-if="param === 'phase'"
    :model-value="item.phase ?? 'build'"
    :options="RULE_PHASES"
    size="sm"
    class="w-28"
    @update:model-value="emit('update', { phase: $event })"
  />
  <UiInput
    v-else-if="param === 'tag'"
    :model-value="item.tag ?? ''"
    size="sm"
    placeholder="tag"
    class="w-28"
    @update:model-value="emit('update', { tag: cleanTag(String($event)) })"
  />
  <UiInput
    v-else-if="param === 'text'"
    :model-value="item.text ?? ''"
    size="sm"
    placeholder="Words"
    class="w-32"
    @update:model-value="emit('update', { text: String($event) })"
  />
  <UiSelect
    v-else-if="param === 'source'"
    :model-value="item.source ?? 'funscript'"
    :options="MOTION_SOURCE_NAMES"
    size="sm"
    class="w-28"
    @update:model-value="emit('update', { source: $event })"
  />
  <UiSelect
    v-else-if="param === 'strokes'"
    :model-value="item.strokes ?? 'double'"
    :options="STROKE_OPTIONS"
    size="sm"
    class="w-32"
    @update:model-value="emit('update', { strokes: $event })"
  />
  <UiSelect
    v-else-if="param === 'curve'"
    :model-value="item.curve ?? 'linear'"
    :options="VIBE_CURVE_OPTIONS"
    size="sm"
    class="w-28"
    @update:model-value="emit('update', { curve: $event })"
  />
  <div v-else-if="param === 'command' || param === 'video'" class="flex flex-col gap-1 w-full">
    <UiSelect
      v-if="param === 'command'"
      :model-value="commandKey"
      :options="commandOptions"
      size="sm"
      class="w-full"
      @update:model-value="pickCommand"
    />
    <RuleVideoPicker v-else :video="item.video" :label="item.label" @pick="emit('update', $event)" />
    <p v-if="note" class="hint text-warn">
      {{ note }}
    </p>
  </div>
  <template v-else-if="NUMBER.has(param)">
    <span v-if="param === 'speed'" class="text-[11px] text-fg-faint shrink-0">×</span>
    <UiSignedInput
      v-if="isSignedParam(param)"
      :model-value="item.value ?? 0"
      size="sm"
      class="w-20"
      label="Change, in percent"
      @update:model-value="setNumber"
    />
    <UiInput
      v-else
      :model-value="item.value ?? 0"
      type="number"
      size="sm"
      class="num w-18"
      @update:model-value="setNumber"
    />
    <span v-if="UNIT[param!]" class="text-[11px] text-fg-faint shrink-0">{{ UNIT[param!] }}</span>
  </template>
</template>
