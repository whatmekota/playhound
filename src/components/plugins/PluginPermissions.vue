<script setup lang="ts">
import type { PermissionLevel } from '~/plugins/manifest'
import type { PluginManifest, PluginPermission } from '~/plugins/types'
import { computed } from 'vue'
import { accessOf, levelOf, permissionRows } from '~/plugins/manifest'

/**
 * What a plugin may do, in plain words: its permissions, or that it has full
 * access because it was written before plugins asked for them. The ones that
 * reach the device come first and are marked, then the ones that reach out or
 * change what the user keeps, then the rest. `added` are the ones an update
 * asks for that the installed version didn't have: those are listed first, by
 * themselves, and what it could do already comes after.
 */
const props = defineProps<{ manifest: PluginManifest, added?: PluginPermission[] }>()

const access = computed(() => accessOf(props.manifest))
const rows = computed(() => {
  const a = access.value
  return a.full ? [] : permissionRows(a.granted)
})
const isNew = (p: PluginPermission) => !!props.added?.includes(p)
const groups = computed(() => {
  const fresh = rows.value.filter(p => isNew(p.id))
  if (!fresh.length)
    return [{ title: 'It can:', rows: rows.value }]
  const had = rows.value.filter(p => !isNew(p.id))
  return [
    { title: 'New in this version, it can:', rows: fresh },
    ...(had.length ? [{ title: 'It already can:', rows: had }] : []),
  ]
})

const LOOK: Record<PermissionLevel, { icon: string, tone: string, text: string, tip: string }> = {
  device: { icon: 'i-carbon-warning-alt', tone: 'text-warn', text: 'text-fg', tip: 'Reaches your device' },
  data: { icon: 'i-carbon-data-share', tone: 'text-fg-muted', text: 'text-fg', tip: 'Reaches outside playhound, or changes what you keep' },
  ui: { icon: 'i-carbon-checkmark', tone: 'text-fg-faint', text: 'text-fg-muted', tip: '' },
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <template v-if="access.full">
      <span class="text-[12.5px] text-warn font-medium flex gap-1.5 items-center">
        <span class="i-carbon-warning-alt text-[14px] shrink-0" /> Full access (older plugin)
      </span>
      <span class="hint">It was made before plugins asked for permissions, so it can do anything plugins could then, including moving your device. Anything newer it has to ask for.</span>
    </template>
    <template v-else-if="rows.length">
      <template v-for="(g, gi) in groups" :key="g.title">
        <span class="text-[12px] text-fg-muted" :class="gi > 0 && 'mt-1.5'">{{ g.title }}</span>
        <ul class="m-0 p-0 list-none flex flex-col gap-1">
          <li v-for="p in g.rows" :key="p.id" class="text-[12.5px] flex gap-2 items-start" :class="LOOK[levelOf(p)].text" :data-level="levelOf(p)">
            <span v-tip="LOOK[levelOf(p)].tip || undefined" class="text-[13px] mt-[2px] shrink-0" :class="[LOOK[levelOf(p)].icon, LOOK[levelOf(p)].tone]" />
            <span class="flex-1">{{ p.label }}</span>
            <span v-if="isNew(p.id)" class="text-[10.5px] text-accent-300 font-medium px-1.5 rounded-[var(--radius-xs)] bg-accent-soft shrink-0">New</span>
          </li>
        </ul>
      </template>
    </template>
    <span v-else class="hint">It asks for no permissions: it can only show its own settings, panel and commands.</span>
  </div>
</template>
