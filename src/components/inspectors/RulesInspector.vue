<script setup lang="ts">
import type { MenuItem } from '~/components/ui/menu'
import type { ActionKind, Condition, ConditionKind, ParamKind, Rule, RuleAction, RuleParams, Trigger, TriggerKind } from '~/lib/rules'
import { useIntervalFn } from '@vueuse/core'
import { computed, ref } from 'vue'
import UiBadge from '~/components/ui/UiBadge.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiMenu from '~/components/ui/UiMenu.vue'
import UiPanel from '~/components/ui/UiPanel.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import UiSection from '~/components/ui/UiSection.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useRules } from '~/composables/useRules'
import { useSectionOpen } from '~/composables/useSectionOpen'
import { toast } from '~/composables/useToast'
import { MAX_LINE_DROP } from '~/lib/heartRate'
import {
  ACTIONS,
  cloneRule,
  CONDITIONS,
  DEFAULT_COOLDOWN_SEC,
  DEFAULT_MAX_PER_MINUTE,
  describeRule,
  kindRange,
  MAX_ACTIONS,
  MAX_CONDITIONS,
  MAX_LOWER_PER_EDGE,
  MAX_PER_MINUTE_LIMIT,
  MAX_RULES,
  MIN_COOLDOWN_SEC,
  newRule,
  ruleId,
  TEMPLATES,
  TRIGGERS,
} from '~/lib/rules'
import { KEEP_LONGER_SEC } from '~/stores/programmeStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { keepRowId, rowId } from './rowIds'
import RuleParamField from './RuleParamField.vue'

const { config, log, firedCount, lastFired, live, paused, tryRule, clearLog } = useRules()

const rules = computed(() => config.value.rules)

const limitsOpen = useSectionOpen('rules', 'limits', true)
const logOpen = useSectionOpen('rules', 'log', true)
const onCount = computed(() => rules.value.filter(r => r.enabled).length)

// A clock for "2m ago"; slow, nothing here needs to be exact.
const now = ref(Date.now())
useIntervalFn(() => (now.value = Date.now()), 10_000)

/**
 * A rule that fired a moment ago gets a ring that fades. Read while rendering, which a firing
 * causes; a rule that fired long before the panel opened does not flash when it does.
 */
const FIRED_SHOWS_MS = 1500
const justFired = (id: string) => Date.now() - (lastFired.value[id] ?? 0) < FIRED_SHOWS_MS

function ago(ts: number | undefined): string {
  if (!ts)
    return ''
  const s = Math.max(0, Math.round((now.value - ts) / 1000))
  if (s < 60)
    return 'just now'
  const m = Math.round(s / 60)
  if (m < 60)
    return `${m}m ago`
  return `${Math.round(m / 60)}h ago`
}

function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

const status = computed(() => {
  if (paused.value)
    return { tone: 'warn' as const, text: 'Paused by panic' }
  if (!config.value.enabled)
    return { tone: 'neutral' as const, text: 'Off: no rule fires' }
  if (!onCount.value)
    return { tone: 'neutral' as const, text: 'No rule switched on' }
  return { tone: 'ok' as const, text: `${onCount.value} ${onCount.value === 1 ? 'rule' : 'rules'} watching` }
})

// ─── Editing ────────────────────────────────────────────────────────────────

const openId = ref<string | null>(null)

// With edges off (Settings → Edges), playhound shows nothing about edges,
// and the pickers follow: no edge kinds to pick, except the one a rule
// already has, so it still reads as what it is.
const control = useSessionControlStore()
const edgeKind = (k: string) => k === 'edge' || k.startsWith('edge-') || k.startsWith('edges-')
function pickable<K extends string>(list: readonly { kind: K, label: string }[], current: K) {
  return list.filter(x => control.settings.enabled || !edgeKind(x.kind) || x.kind === current).map(x => ({ value: x.kind, label: x.label }))
}
const triggerOptions = (current: TriggerKind) => pickable(TRIGGERS, current)
const conditionOptions = (current: ConditionKind) => pickable(CONDITIONS, current)
const actionOptions = (current: ActionKind) => pickable(ACTIONS, current)

const triggerDef = (k: TriggerKind) => TRIGGERS.find(t => t.kind === k)!
const conditionDef = (k: ConditionKind) => CONDITIONS.find(c => c.kind === k)!
const actionDef = (k: ActionKind) => ACTIONS.find(a => a.kind === k)!

/** Params that take a line of their own under the action: a command or a video. */
const WIDE = new Set<ParamKind>(['command', 'video'])

/** Fresh params for a kind, so switching kinds never carries a stale value. */
function paramsFor(def: { param: ParamKind, value?: number }): RuleParams {
  switch (def.param) {
    case 'phase': return { phase: 'build' }
    case 'tag': return { tag: '' }
    case 'text': return { text: '' }
    case 'source': return { source: 'music' }
    case 'strokes': return { strokes: 'double' }
    case 'curve': return { curve: 'gentle' }
    case 'command': return { plugin: '', command: '', label: '' }
    case 'video': return { video: '', label: '' }
    case null: return {}
    default: return { value: def.value ?? 0 }
  }
}

function setTrigger(r: Rule, kind: TriggerKind) {
  r.trigger = { kind, ...paramsFor(triggerDef(kind)) } as Trigger
}
function setCondition(r: Rule, i: number, kind: ConditionKind) {
  r.conditions[i] = keepRowId(r.conditions[i], { kind, ...paramsFor(conditionDef(kind)) } as Condition)
}
function setAction(r: Rule, i: number, kind: ActionKind) {
  r.actions[i] = keepRowId(r.actions[i], { kind, ...paramsFor(actionDef(kind)) } as RuleAction)
}

function patch(target: RuleParams, p: RuleParams) {
  Object.assign(target, p)
}

/** "After each edge, lower it by": 0 leaves the line where it is, and the field goes. */
function setLower(target: { lower?: number }, raw: string | number) {
  const v = typeof raw === 'number' ? raw : Number.parseFloat(raw)
  if (!Number.isFinite(v))
    return
  const n = Math.round(Math.min(MAX_LOWER_PER_EDGE, Math.max(0, v)))
  if (n > 0)
    target.lower = n
  else
    delete target.lower
}

function addCondition(r: Rule) {
  if (r.conditions.length < MAX_CONDITIONS)
    r.conditions.push({ kind: 'phase', phase: 'build' })
}
function addAction(r: Rule) {
  if (r.actions.length < MAX_ACTIONS)
    r.actions.push({ kind: 'toast', text: '' })
}

function create() {
  if (rules.value.length >= MAX_RULES)
    return
  const r = newRule()
  config.value.rules.push(r)
  openId.value = r.id
}

function duplicate(r: Rule) {
  if (rules.value.length >= MAX_RULES)
    return
  const copy = { ...cloneRule(r), id: ruleId(), name: `${r.name} copy`, enabled: false }
  const i = rules.value.findIndex(x => x.id === r.id)
  config.value.rules.splice(i + 1, 0, copy)
  openId.value = copy.id
}

function remove(r: Rule) {
  const idx = config.value.rules.findIndex(x => x.id === r.id)
  if (idx < 0)
    return
  const wasOpen = openId.value === r.id
  config.value.rules = config.value.rules.filter(x => x.id !== r.id)
  if (wasOpen)
    openId.value = null
  toast(`Deleted "${r.name}"`, {
    icon: 'i-carbon-trash-can',
    key: 'rule-delete',
    duration: 6000,
    action: {
      label: 'Undo',
      // Back where it was, as it was: the same id, so what it fired stays with it.
      run: () => {
        const list = config.value.rules
        if (list.length >= MAX_RULES) {
          toast.warn(`No room: ${MAX_RULES} rules at most`, { key: 'rule-delete' })
          return
        }
        // A starter added back meanwhile has taken the id: the restored one gets a new one.
        const back = list.some(x => x.id === r.id) ? { ...r, id: ruleId() } : r
        list.splice(Math.min(idx, list.length), 0, back)
        if (wasOpen)
          openId.value = back.id
      },
    },
  })
}

function move(r: Rule, d: -1 | 1) {
  const list = config.value.rules
  const i = list.findIndex(x => x.id === r.id)
  const j = i + d
  if (i < 0 || j < 0 || j >= list.length)
    return
  const [moved] = list.splice(i, 1)
  list.splice(j, 0, moved)
}

function ruleMenu(r: Rule, i: number): MenuItem[] {
  return [
    { label: 'Try it now', icon: 'i-carbon-play', run: () => tryRule(r.id), disabled: !r.actions.length },
    { label: 'Duplicate', icon: 'i-carbon-copy', run: () => duplicate(r), disabled: rules.value.length >= MAX_RULES },
    { label: 'Move up', icon: 'i-carbon-arrow-up', run: () => move(r, -1), disabled: i === 0 },
    { label: 'Move down', icon: 'i-carbon-arrow-down', run: () => move(r, 1), disabled: i === rules.value.length - 1 },
    { separator: true },
    { label: 'Delete', icon: 'i-carbon-trash-can', danger: true, run: () => remove(r) },
  ]
}

/** Starters that are not in the list any more (deleted), to add back. */
const missingTemplates = computed(() => TEMPLATES.filter(t => !rules.value.some(r => r.id === t.id)))
const templateMenu = computed<MenuItem[]>(() => [
  { label: 'Starters', heading: true },
  ...TEMPLATES.map(t => ({
    label: t.name,
    icon: TRIGGERS.find(x => x.kind === t.trigger.kind)?.icon,
    disabled: rules.value.length >= MAX_RULES,
    run: () => {
      const present = rules.value.some(r => r.id === t.id)
      const copy = { ...cloneRule(t), id: present ? ruleId() : t.id }
      config.value.rules.push(copy)
      openId.value = copy.id
    },
  })),
])

/** A heart line that comes down after each edge: how far, said once under the rule's trigger or conditions. */
const lowerHint = `Comes down ${MAX_LINE_DROP} bpm at most, never to within 5 of resting, and goes back up when a new session starts.`
const lowers = (r: Rule) => !!r.trigger.lower || r.conditions.some(c => !!c.lower)

function actionHints(r: Rule): string[] {
  const kinds = new Set(r.actions.map(a => a.kind))
  const out: string[] = []
  if (kinds.has('face'))
    out.push('Shown in the face window (Face panel → Open face window). The CYD board has no room for words.')
  if (kinds.has('intensity-set') || kinds.has('intensity-nudge') || kinds.has('cool-down'))
    out.push('Intensity moves gradually, about 5% a second. Touch the knob yourself and the rule lets go.')
  if (kinds.has('vibe-strength') || kinds.has('vibe-curve'))
    out.push('Every vibrator connected through Intiface: its Ceiling and Curve in the Device panel.')
  if (kinds.has('strokes'))
    out.push('The stroke script\'s own tempo, as the ×1 button sets it. The video plays on as it is.')
  if (kinds.has('keep-longer'))
    out.push(`While a programme plays a reel of clips, the clip runs ${KEEP_LONGER_SEC} s longer. Otherwise it does nothing.`)
  if (kinds.has('bookmark'))
    out.push('At the playing video\'s current time, named after this rule.')
  return out
}

const cooldownFormat = (v: number) => (v < 60 ? `${v} s` : `${Math.floor(v / 60)}m${v % 60 ? ` ${v % 60}s` : ''}`)

const triggerHint = computed(() => (r: Rule) => {
  switch (r.trigger.kind) {
    case 'heart-above':
    case 'heart-below':
    case 'heart-rising':
      return 'Needs a heart-rate monitor (Device panel). Fires once on the way over, and again only after it has dropped back a few beats.'
    case 'heart-over-rest':
      return `Needs a heart-rate monitor. Resting is the one set in Device → Heart rate, or as measured there${live.value.resting ? ` (${live.value.resting} bpm now)` : ', which takes about a minute'}.`
    case 'minutes':
      return 'Counted from the first video of the session. Half an hour with nothing playing starts a new one.'
    case 'edges-reach':
      return `Every edge counts, whoever calls it: ${live.value.edges} so far. Half an hour with nothing playing starts a new session, from 0.`
    case 'speed-up':
    case 'speed-down':
      return 'The video\'s playback speed, ×1 at normal.'
    case 'strokes':
      return 'The ×1 button on the player: strokes as written, doubled or halved. Needs a stroke script.'
    case 'script-above':
      return 'How hard the script is going right here, against the rest of the same script.'
    case 'phase':
      return 'Phases come from a programme or a session started in Binaural.'
    case 'tag':
      return 'Your own tags and the automatic ones (fast, intense, vr…).'
    default:
      return ''
  }
})
</script>

<template>
  <UiPanel>
    <!-- ─── Hero: what it is, and the master switch ───────────────────────── -->
    <section class="p-3 card flex flex-col gap-3">
      <div class="flex gap-3 items-start">
        <div
          class="text-[18px] rounded-[var(--radius-md)] center shrink-0 h-9 w-9 ring-1 transition-colors"
          :class="config.enabled && !paused ? 'bg-accent-soft text-accent-300 ring-accent/30' : 'bg-surface-800 text-fg-muted ring-edge'"
        >
          <span class="i-carbon-rule" />
        </div>
        <div class="flex flex-1 flex-col gap-0.5 min-w-0">
          <span class="text-[13px] text-fg font-medium">Rules</span>
          <span class="hint">When something happens, do something. No rule can go past the speed ceiling, and panic stops them all.</span>
        </div>
        <UiSwitch v-model="config.enabled" />
      </div>
      <div class="flex gap-2 items-center">
        <UiBadge :tone="status.tone" :dot="status.tone !== 'neutral'" :pulse="status.tone === 'ok'">
          {{ status.text }}
        </UiBadge>
        <span v-if="firedCount" class="text-[11.5px] text-fg-faint num ml-auto">fired {{ firedCount }}× since start</span>
      </div>
    </section>

    <!-- ─── The rules ──────────────────────────────────────────────────────── -->
    <UiSection title="Your rules" icon="i-carbon-list-checked" :summary="`${onCount} / ${rules.length} on`">
      <template #actions>
        <UiPopover placement="bottom" align="end" flush>
          <template #trigger="{ toggle, open }">
            <UiButton size="xs" variant="ghost" icon="i-carbon-template" :active="open" @click="toggle">
              Starters
            </UiButton>
          </template>
          <template #default="{ close }">
            <div class="p-1 max-w-[320px]">
              <UiMenu :items="templateMenu" @done="close" />
            </div>
          </template>
        </UiPopover>
        <UiButton size="xs" variant="ghost" icon="i-carbon-add" :disabled="rules.length >= MAX_RULES" @click="create">
          New
        </UiButton>
      </template>

      <UiEmpty
        v-if="!rules.length"
        icon="i-carbon-rule"
        title="No rules"
        description="Start from a starter, or make one: a trigger, any conditions, and what to do."
        size="sm"
      />

      <TransitionGroup v-else tag="div" name="t-list" class="flex flex-col gap-1.5 relative">
        <div
          v-for="(r, i) in rules"
          :key="r.id"
          class="well flex flex-col relative"
          :class="r.enabled ? '' : 'opacity-75'"
        >
          <span v-if="justFired(r.id)" :key="lastFired[r.id]" class="rule-fired" aria-hidden="true" />
          <div class="py-2 pl-2.5 pr-1 flex gap-2.5 items-start">
            <UiSwitch v-model="r.enabled" size="sm" class="mt-0.5" :aria-label="`${r.name} on or off`" />
            <button
              type="button"
              class="text-left focusable rounded-[var(--radius-xs)] flex flex-1 flex-col gap-0.5 min-w-0"
              :aria-expanded="openId === r.id"
              @click="openId = openId === r.id ? null : r.id"
            >
              <span class="text-[12.5px] leading-snug font-medium flex gap-1.5 items-start" :class="r.enabled ? 'text-fg' : 'text-fg-muted'">
                <span :class="TRIGGERS.find(t => t.kind === r.trigger.kind)?.icon" class="text-[13px] text-fg-faint mt-0.5 shrink-0" />
                <span class="min-w-0 break-words">{{ r.name }}</span>
              </span>
              <span class="text-[11px] text-fg-faint leading-snug">{{ describeRule(r, live) }}</span>
              <span v-if="lastFired[r.id]" class="text-[10.5px] text-accent-300 num">fired {{ ago(lastFired[r.id]) }}</span>
            </button>
            <UiPopover placement="bottom" align="end" flush>
              <template #trigger="{ toggle, open }">
                <UiIconButton icon="i-carbon-overflow-menu-vertical" label="Rule actions" size="xs" :active="open" @click="toggle" />
              </template>
              <template #default="{ close }">
                <div class="p-1">
                  <UiMenu :items="ruleMenu(r, i)" @done="close" />
                </div>
              </template>
            </UiPopover>
          </div>

          <Transition name="t-collapse">
            <div v-if="openId === r.id">
              <div class="min-h-0 overflow-hidden">
                <div class="px-2.5 pb-3 pt-1 flex flex-col gap-3">
                  <UiInput v-model="r.name" size="sm" label="Name" placeholder="What it does" />

                  <!-- When -->
                  <div class="flex flex-col gap-1.5">
                    <span class="label">When</span>
                    <div class="flex gap-1.5 items-center">
                      <UiSelect :model-value="r.trigger.kind" :options="triggerOptions(r.trigger.kind)" size="sm" class="flex-1 min-w-0" @update:model-value="setTrigger(r, $event)" />
                      <RuleParamField :item="r.trigger" :param="triggerDef(r.trigger.kind).param" :range="kindRange(triggerDef(r.trigger.kind))" @update="patch(r.trigger, $event)" />
                    </div>
                    <div v-if="triggerDef(r.trigger.kind).lowers && (control.settings.enabled || r.trigger.lower)" class="flex gap-1.5 items-center">
                      <span class="text-[11.5px] text-fg-muted flex-1 min-w-0">After each edge, lower it by</span>
                      <UiInput :model-value="r.trigger.lower ?? 0" type="number" size="sm" class="num w-14" @update:model-value="setLower(r.trigger, $event)" />
                      <span class="text-[11px] text-fg-faint shrink-0">bpm</span>
                    </div>
                    <p v-if="triggerHint(r)" class="hint">
                      {{ triggerHint(r) }}
                    </p>
                  </div>

                  <!-- Only if -->
                  <div class="flex flex-col gap-1.5">
                    <div class="flex items-center justify-between">
                      <span class="label">Only if</span>
                      <UiButton size="xs" variant="subtle" icon="i-carbon-add" :disabled="r.conditions.length >= MAX_CONDITIONS" @click="addCondition(r)">
                        Condition
                      </UiButton>
                    </div>
                    <p v-if="!r.conditions.length" class="hint">
                      Always. Add conditions and all of them must hold.
                    </p>
                    <TransitionGroup v-if="r.conditions.length" tag="div" name="t-list" class="flex flex-col gap-1.5 relative">
                      <div v-for="(c, ci) in r.conditions" :key="rowId(c)" class="flex flex-col gap-1">
                        <div class="flex gap-1.5 items-center">
                          <UiSelect :model-value="c.kind" :options="conditionOptions(c.kind)" size="sm" class="flex-1 min-w-0" @update:model-value="setCondition(r, ci, $event)" />
                          <RuleParamField :item="c" :param="conditionDef(c.kind).param" :range="kindRange(conditionDef(c.kind))" @update="patch(c, $event)" />
                          <UiIconButton icon="i-carbon-close" label="Remove condition" size="xs" @click="r.conditions.splice(ci, 1)" />
                        </div>
                        <div v-if="conditionDef(c.kind).lowers && (control.settings.enabled || c.lower)" class="pr-7 flex gap-1.5 items-center">
                          <span class="text-[11.5px] text-fg-muted flex-1 min-w-0">After each edge, lower it by</span>
                          <UiInput :model-value="c.lower ?? 0" type="number" size="sm" class="num w-14" @update:model-value="setLower(c, $event)" />
                          <span class="text-[11px] text-fg-faint shrink-0">bpm</span>
                        </div>
                      </div>
                    </TransitionGroup>
                    <p v-if="lowers(r)" class="hint">
                      {{ lowerHint }}
                    </p>
                  </div>

                  <!-- Then -->
                  <div class="flex flex-col gap-1.5">
                    <div class="flex items-center justify-between">
                      <span class="label">Then</span>
                      <UiButton size="xs" variant="subtle" icon="i-carbon-add" :disabled="r.actions.length >= MAX_ACTIONS" @click="addAction(r)">
                        Action
                      </UiButton>
                    </div>
                    <p v-if="!r.actions.length" class="hint text-warn">
                      Nothing yet: a rule needs at least one action to fire.
                    </p>
                    <TransitionGroup v-if="r.actions.length" tag="div" name="t-list" class="flex flex-col gap-1.5 relative">
                      <div v-for="(a, ai) in r.actions" :key="rowId(a)" class="flex flex-col gap-1">
                        <div class="flex gap-1.5 items-center">
                          <UiSelect :model-value="a.kind" :options="actionOptions(a.kind)" size="sm" class="flex-1 min-w-0" @update:model-value="setAction(r, ai, $event)" />
                          <RuleParamField v-if="!WIDE.has(actionDef(a.kind).param)" :item="a" :param="actionDef(a.kind).param" :range="kindRange(actionDef(a.kind))" @update="patch(a, $event)" />
                          <UiIconButton icon="i-carbon-close" label="Remove action" size="xs" @click="r.actions.splice(ai, 1)" />
                        </div>
                        <div v-if="WIDE.has(actionDef(a.kind).param)" class="pr-7 flex">
                          <RuleParamField :item="a" :param="actionDef(a.kind).param" @update="patch(a, $event)" />
                        </div>
                      </div>
                    </TransitionGroup>
                    <p v-for="h in actionHints(r)" :key="h" class="hint">
                      {{ h }}
                    </p>
                  </div>

                  <UiSlider
                    v-model="r.cooldownSec"
                    label="Cooldown"
                    :min="MIN_COOLDOWN_SEC"
                    :max="600"
                    :step="5"
                    :reset="DEFAULT_COOLDOWN_SEC"
                    :format="cooldownFormat"
                    hint="The shortest time between two firings of this rule."
                  />

                  <div class="flex gap-2 justify-end">
                    <!-- The span carries the reason: a disabled button takes no pointer, so no tip of its own. -->
                    <span v-tip="paused ? 'Rules are paused by panic. Resume first.' : !r.actions.length ? 'Add an action first' : undefined" class="inline-flex">
                      <UiButton size="xs" variant="ghost" icon="i-carbon-play" :disabled="!r.actions.length || paused" @click="tryRule(r.id)">
                        Try it now
                      </UiButton>
                    </span>
                    <UiButton size="xs" variant="subtle" icon="i-carbon-checkmark" @click="openId = null">
                      Done
                    </UiButton>
                  </div>
                </div>
              </div>
            </div>
          </Transition>
        </div>
      </TransitionGroup>

      <p v-if="missingTemplates.length && rules.length" class="hint">
        Deleted a starter? <b class="text-fg-muted font-medium">Starters</b> above adds it back.
      </p>
    </UiSection>

    <!-- ─── Limits ─────────────────────────────────────────────────────────── -->
    <UiSection v-model:open="limitsOpen" title="Limits" icon="i-carbon-meter" :summary="`${config.maxPerMinute} a minute`" collapsible>
      <UiSlider
        v-model="config.maxPerMinute"
        label="Most firings a minute"
        :min="1"
        :max="MAX_PER_MINUTE_LIMIT"
        :step="1"
        :reset="DEFAULT_MAX_PER_MINUTE"
        hint="Across all rules together, so two rules that set each other off cannot run away. Each rule also waits out its own cooldown, and never answers what it caused itself."
      />
    </UiSection>

    <!-- ─── Log ────────────────────────────────────────────────────────────── -->
    <UiSection v-model:open="logOpen" title="What fired" icon="i-carbon-catalog" :summary="log.length ? `last ${log.length}` : 'nothing yet'" collapsible>
      <template v-if="log.length" #actions>
        <UiButton size="xs" variant="ghost" icon="i-carbon-erase" @click="clearLog">
          Clear
        </UiButton>
      </template>
      <p v-if="!log.length" class="hint">
        Each time a rule fires, it shows here with the reason and what it did. Kept until the app closes.
      </p>
      <ol v-else class="flex flex-col gap-1">
        <li v-for="(e, i) in log" :key="`${e.at}-${i}`" class="px-2 py-1.5 rounded-[var(--radius-sm)] flex gap-2 items-start hover:bg-fg/4">
          <span
            class="mt-1.5 rounded-full shrink-0 h-1.5 w-1.5"
            :class="e.tone === 'ok' ? 'bg-ok' : e.tone === 'warn' ? 'bg-warn' : 'bg-fg/30'"
          />
          <div class="flex flex-1 flex-col min-w-0">
            <div class="flex gap-2 items-baseline">
              <span class="text-[12px] text-fg font-medium flex-1 truncate">{{ e.name }}</span>
              <span class="text-[10.5px] text-fg-faint num shrink-0">{{ clock(e.at) }}</span>
            </div>
            <span class="text-[11px] text-fg-muted">{{ e.reason }}</span>
            <span class="text-[11px] text-fg-faint">→ {{ e.did }}</span>
          </div>
        </li>
      </ol>
    </UiSection>
  </UiPanel>
</template>

<style scoped>
/* One ring around a rule as it fires, fading out; opacity only. */
.rule-fired {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: 0 0 0 2px var(--accent);
  pointer-events: none;
  opacity: 0;
  animation: rule-fired calc(var(--dur-slow) * 3) var(--ease-out);
}
@keyframes rule-fired {
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
  }
}
</style>
