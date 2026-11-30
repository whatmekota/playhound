import type { Hideable, HideReason, HideRule, RuleKind } from '~/lib/hideRules'
import type { TopicRecord } from '~/lib/topicIndex'
import { useLocalStorage } from '@vueuse/core'
import { computed, shallowRef } from 'vue'
import { toast } from '~/composables/useToast'
import { addRule, hideReason, matchingRule, NO_RULES, parseRules, removeRule, showAnyway } from '~/lib/hideRules'
import { topicDb } from '~/lib/idb'
import { KEYS } from '~/lib/persist'
import { setHidden, topicFromRecord } from '~/lib/topicIndex'

/**
 * Hiding EroScripts topics: by hand (kept in the topic index, so it is in
 * Backup) and by rules (kept in localStorage). One user action is one change
 * here; nothing is deleted and the forum is not asked for anything.
 */

const stored = useLocalStorage<unknown>(KEYS.esHideRules.key, NO_RULES)
/** Read through parseRules every time: a backup from another version may hold anything. */
const hideRules = computed(() => parseRules(stored.value))

/** Everything the index knows, for the Hidden view. Loaded by `loadHidden`. */
const records = shallowRef<TopicRecord[]>([])
const byHand = computed(() => new Set(records.value.filter(r => r.hidden).map(r => r.id)))

/** Read the whole index (once the view opens, and after a list was added to it). A failing store leaves the lists as they were, and says so. */
export async function loadHidden() {
  try {
    records.value = await topicDb.all()
  }
  catch (err) {
    console.warn('[hidden] could not read the topic index', err)
    toast.error('Could not read the hidden topics', { detail: 'The lists may be out of date.', key: 'es-hidden-load' })
  }
}

const reasonOf = (t: Hideable): HideReason | null => hideReason(t, hideRules.value, byHand.value.has(t.id))

export function isHidden(t: Hideable) {
  return reasonOf(t) !== null
}

/** What a list shows: the topics not hidden. */
export function visibleTopics<T extends Hideable>(list: readonly T[]): T[] {
  return list.filter(t => !isHidden(t))
}

/** Show the stored state of one topic in the lists, without reading the whole index again. */
async function refresh(id: number) {
  const [r] = await topicDb.getMany([id])
  if (!r)
    return
  records.value = records.value.some(x => x.id === id) ? records.value.map(x => (x.id === id ? r : x)) : [...records.value, r]
}

/** Hide one topic by hand. */
export async function hideTopic(t: Hideable) {
  await setHidden(t, true)
  await refresh(t.id)
}

/** Bring a topic back: by hand it is simply shown again, by a rule it is shown anyway (the rule stays). */
export async function unhideTopic(t: Hideable) {
  if (byHand.value.has(t.id)) {
    await setHidden(t, false)
    await refresh(t.id)
  }
  else if (matchingRule(t, hideRules.value)) {
    stored.value = showAnyway(hideRules.value, t.id)
  }
}

export function addHideRule(kind: RuleKind, value: string) {
  stored.value = addRule(hideRules.value, kind, value)
}
export function removeHideRule(rule: Pick<HideRule, 'kind' | 'value'>) {
  stored.value = removeRule(hideRules.value, rule)
}

export { hideRules }

/** Hidden topics the index knows, with why. Topics never listed in this install are not here: a rule can only hide what was seen. */
export const hiddenTopics = computed(() =>
  records.value
    .map(r => topicFromRecord(r))
    .map(t => ({ topic: t, reason: reasonOf(t) }))
    .filter((x): x is { topic: ReturnType<typeof topicFromRecord>, reason: HideReason } => x.reason !== null),
)
