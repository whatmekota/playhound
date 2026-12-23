<script setup lang="ts">
import type { SourceOrigin } from '~/plugins/sources'
import type { StoreEntry } from '~/plugins/storeEntry'
import type { PluginCategory } from '~/plugins/storeMeta'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import InstalledPlugin from '~/components/plugins/InstalledPlugin.vue'
import PluginIcon from '~/components/plugins/PluginIcon.vue'
import PluginPermissions from '~/components/plugins/PluginPermissions.vue'
import StoreCard from '~/components/plugins/StoreCard.vue'
import StoreDetail from '~/components/plugins/StoreDetail.vue'
import StoreMarkdown from '~/components/plugins/StoreMarkdown.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSelect from '~/components/ui/UiSelect.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSwap from '~/components/ui/UiSwap.vue'
import UiTabs from '~/components/ui/UiTabs.vue'
import { toast } from '~/composables/useToast'
import { clampLimit } from '~/plugins/session'
import { originOf } from '~/plugins/sources'
import { buildEntries, iconRef } from '~/plugins/storeEntry'
import { ago, CATEGORIES, matchesQuery } from '~/plugins/storeMeta'
import { usePluginStore } from '~/stores/pluginStore'

/**
 * Settings → Plugins: the store (plugins from the GitHub repositories the
 * user follows), the installed plugins with their switches and settings, and
 * the updates waiting. Also: install from a zip, and, for writing one, load a
 * plugin from a folder. Nothing installs or updates without a click.
 */
const store = usePluginStore()
const root = ref<HTMLElement | null>(null)
/** The highest intensity a plugin may set (ctx.session.intensity.set). */
const limitModel = computed({
  get: () => clampLimit(store.intensityMax),
  set: (v: number) => (store.intensityMax = clampLimit(v)),
})

type Tab = 'discover' | 'installed' | 'updates'
const tab = ref<Tab>(store.plugins.length ? 'installed' : 'discover')
const query = ref('')
const category = ref<'all' | PluginCategory>('all')
const detailKey = ref<string | null>(null)

const entries = computed(() => buildEntries(store.sourceList, store.sources, store.plugins))
const byInstalledId = computed(() => new Map(entries.value.filter(e => e.installed).map(e => [e.installed!.manifest.id, e])))
const updates = computed(() => entries.value.filter(e => e.update))
const detail = computed(() => entries.value.find(e => e.key === detailKey.value) ?? null)

const searchable = (e: StoreEntry) => ({ name: e.name, repo: e.repo, description: e.description, author: e.author, category: e.category ?? undefined, keywords: e.manifest?.keywords })
const fits = (e: StoreEntry) => (category.value === 'all' || e.category === category.value) && matchesQuery(searchable(e), query.value)

/** Discover's own filter: where a plugin comes from. */
const origin = ref<'all' | SourceOrigin>('all')
const ORIGINS: { origin: SourceOrigin, label: string }[] = [
  { origin: 'official', label: 'Official' },
  { origin: 'community', label: 'Community' },
  { origin: 'yours', label: 'Added by you' },
]
const listedHere = computed(() => entries.value
  .filter(e => !e.key.startsWith('local:') && fits(e))
  // Ones that can't be had sink to the end.
  .sort((a, b) => Number(!a.release) - Number(!b.release) || a.name.localeCompare(b.name)))
const discover = computed(() => listedHere.value.filter(e => origin.value === 'all' || originOf(e.trust) === origin.value))
/** Discover in groups: under All, Official then Community then the ones added by hand, each with its heading. */
const discoverGroups = computed(() => ORIGINS
  .map(o => ({ ...o, entries: discover.value.filter(e => originOf(e.trust) === o.origin) }))
  .filter(g => g.entries.length))
const ORIGIN_OPTIONS = computed(() => {
  const count = (o: SourceOrigin) => listedHere.value.filter(e => originOf(e.trust) === o).length
  return [
    { value: 'all' as const, label: 'All' },
    ...ORIGINS
      // "Added by you" only once there is one; the others always, so Community is there to find.
      .filter(o => o.origin !== 'yours' || count('yours') || origin.value === 'yours')
      .map(o => ({ value: o.origin, label: `${o.label} · ${count(o.origin)}` })),
  ]
})
const COMMUNITY_LIST_URL = 'https://github.com/whatmekota/playhound/blob/master/store/community.json'
const installed = computed(() => store.plugins.filter((p) => {
  const e = byInstalledId.value.get(p.manifest.id)
  return e ? fits(e) : matchesQuery({ name: p.manifest.name, description: p.manifest.description }, query.value) && category.value === 'all'
}))
const filtering = computed(() => !!query.value.trim() || category.value !== 'all')

const TABS = computed(() => [
  { value: 'discover' as const, label: 'Discover', icon: 'i-carbon-apps' },
  { value: 'installed' as const, label: 'Installed', icon: 'i-carbon-checkmark-outline', badge: store.plugins.length || undefined },
  { value: 'updates' as const, label: 'Updates', icon: 'i-carbon-upgrade', badge: updates.value.length || undefined },
])
const CATEGORY_OPTIONS = [{ value: 'all' as const, label: 'All categories' }, ...CATEGORIES.map(c => ({ value: c.id, label: c.label }))]

// What's kept shows at once; a check runs if the last one is a while ago.
onMounted(() => void store.refreshSources().catch(() => {}))
async function checkNow() {
  await store.checkSources()
  if (!updates.value.length && tab.value === 'updates')
    toast('Everything is up to date', { icon: 'i-carbon-checkmark' })
}
// Shown in the Updates tab: re-reads the clock now and then.
const now = ref(Date.now())
const clock = setInterval(() => (now.value = Date.now()), 30_000)
onBeforeUnmount(() => clearInterval(clock))
const lastChecked = computed(() => (store.checkedAt ? ago(store.checkedAt, now.value) : 'never'))

// ─── Going places ────────────────────────────────────────────────────────────
// A plugin's page swaps in for the list and back (t-swap, out then in). Going
// in starts at the top; coming back puts the list where it was left.
/** What scrolls this page: the nearest ancestor that does. */
function scroller(): HTMLElement | null {
  for (let el = root.value?.parentElement ?? null; el; el = el.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY))
      return el
  }
  return null
}
let listScroll = 0
let backToList = false
function openDetail(key: string) {
  if (!detailKey.value)
    listScroll = scroller()?.scrollTop ?? 0
  backToList = false
  detailKey.value = key
}
function closeDetail() {
  backToList = true
  detailKey.value = null
}
/** The page or the list that swapped in is in the document now. */
function arrived() {
  if (detailKey.value) {
    root.value?.scrollIntoView({ block: 'start' })
  }
  else if (backToList) {
    backToList = false
    const el = scroller()
    if (el)
      el.scrollTop = listScroll
  }
}
watch(tab, () => (detailKey.value = null))
/** An element of this page, once the swap that brings it has put it there. */
async function shown(selector: string): Promise<Element | null> {
  for (let i = 0; i < 40; i++) {
    const el = root.value?.querySelector(selector)
    if (el)
      return el
    await new Promise(r => setTimeout(r, 25))
  }
  return null
}

/** Which installed plugins are open. Collapsed by default, so a long list stays a list. */
const open = ref<Set<string>>(new Set())
function toggle(id: string) {
  const next = new Set(open.value)
  if (!next.delete(id))
    next.add(id)
  open.value = next
}
async function reveal(id: string) {
  open.value = new Set([...open.value, id])
  tab.value = 'installed'
  backToList = false
  detailKey.value = null
  query.value = ''
  category.value = 'all'
  await nextTick()
  ;(await shown(`[data-plugin="${CSS.escape(id)}"]`))?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}
// A plugin's own "Settings" link: open its card.
watch(() => store.focusSettings, (id) => {
  if (id) {
    void reveal(id)
    store.focusSettings = null
  }
}, { immediate: true })
watch(() => store.focusTab, (t) => {
  if (t) {
    tab.value = t
    store.focusTab = null
  }
}, { immediate: true })

// ─── Install and update ──────────────────────────────────────────────────────
// An install waiting for a yes is shown at the top; leaving the page says no.
const confirmEl = ref<HTMLElement | null>(null)
watch(() => store.pendingInstall, async (p) => {
  if (p) {
    await nextTick()
    confirmEl.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
})
onBeforeUnmount(() => store.answerInstall(false))
const pendingEntry = computed(() => {
  const m = store.pendingInstall?.manifest
  return m ? entries.value.find(e => e.manifest?.id === m.id) ?? null : null
})

const busy = ref<string | null>(null)
/**
 * Installs or updates one. `quiet` (Update all) leaves the toasts to the
 * caller and gives back what happened: true, false when the user said no to
 * what it asks for, or the error's text.
 */
async function get(e: StoreEntry, quiet = false): Promise<boolean | string> {
  if (!e.repo)
    return false
  busy.value = e.key
  const was = !!e.installed
  try {
    const p = await store.installFromSource(e.repo)
    if (!p)
      return false
    if (quiet)
      return true
    toast.success(was ? `Updated ${p.manifest.name} to ${p.manifest.version}` : `Installed ${p.manifest.name} ${p.manifest.version}`, {
      icon: 'i-carbon-application',
      detail: p.enabled ? undefined : 'Switch it on to use it',
      action: p.enabled ? undefined : { label: 'Switch on', run: () => void store.setEnabled(p.manifest.id, true) },
    })
    return true
  }
  catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    if (!quiet)
      toast.error(`Couldn't get ${e.name}`, { detail: why })
    return why || 'It failed.'
  }
  finally {
    busy.value = null
  }
}

/** Update all, while it runs: which one it is on, of how many. One toast at the end says how it went. */
const allProgress = ref<{ at: number, total: number } | null>(null)
async function updateAll() {
  const list = updates.value.filter(u => !u.problem)
  if (!list.length || allProgress.value || busy.value)
    return
  const done: string[] = []
  const failed: string[] = []
  try {
    for (const [i, e] of list.entries()) {
      allProgress.value = { at: i + 1, total: list.length }
      const r = await get(e, true)
      if (r === true)
        done.push(e.name)
      else if (typeof r === 'string')
        failed.push(`${e.name}: ${r}`)
    }
  }
  finally {
    allProgress.value = null
  }
  const n = (k: number) => `${k} plugin${k === 1 ? '' : 's'}`
  if (failed.length)
    toast.error(done.length ? `Updated ${done.length} of ${n(list.length)}` : `Couldn't update ${n(failed.length)}`, { detail: failed.join(' · ') })
  else if (done.length)
    toast.success(done.length === list.length ? `Updated ${n(done.length)}` : `Updated ${done.length} of ${n(list.length)}`, { icon: 'i-carbon-application', detail: done.join(', ') })
}

// ─── Following a repository ─────────────────────────────────────────────────
const addOpen = ref(false)
const addInput = ref('')
const addError = ref('')
const adding = ref(false)
const addEl = ref<InstanceType<typeof UiInput> | null>(null)
async function showAdd() {
  addOpen.value = true
  tab.value = 'discover'
  detailKey.value = null
  await nextTick()
  addEl.value?.focus()
}
// The box may only arrive once Discover has swapped in.
watch(addEl, el => addOpen.value && el?.focus())
watch(addInput, () => (addError.value = ''))
async function add() {
  adding.value = true
  addError.value = ''
  try {
    const repo = await store.addSource(addInput.value)
    addInput.value = ''
    addOpen.value = false
    openDetail(repo)
  }
  catch (err) {
    addError.value = err instanceof Error ? err.message : String(err)
  }
  finally {
    adding.value = false
  }
}

// ─── From a file ─────────────────────────────────────────────────────────────
const fileEl = ref<HTMLInputElement | null>(null)
const installing = ref(false)
const dragging = ref(false)
async function installFile(file: File | undefined) {
  if (!file)
    return
  installing.value = true
  try {
    const p = await store.install(file)
    if (!p)
      return
    void reveal(p.manifest.id)
    toast.success(`Installed ${p.manifest.name} ${p.manifest.version}`, {
      icon: 'i-carbon-application',
      detail: p.enabled ? undefined : 'Switch it on to use it',
    })
  }
  catch (err) {
    toast.error(`Couldn't install ${file.name}`, { detail: err instanceof Error ? err.message : String(err) })
  }
  finally {
    installing.value = false
    if (fileEl.value)
      fileEl.value.value = ''
  }
}
function onDrop(e: DragEvent) {
  dragging.value = false
  const f = [...(e.dataTransfer?.files ?? [])].find(f => /\.zip$/i.test(f.name))
  void installFile(f)
}

// ─── Dev mode ────────────────────────────────────────────────────────────────
const loadingFolder = ref(false)
async function loadFolder() {
  loadingFolder.value = true
  try {
    const p = await store.loadFromFolder()
    if (p) {
      void reveal(p.manifest.id)
      toast.success(`Loaded ${p.manifest.name} from its folder`, { icon: 'i-carbon-folder', detail: 'It reloads when you save a file in it' })
    }
  }
  catch (err) {
    toast.error('Couldn\'t load that folder', { detail: err instanceof Error ? err.message : String(err) })
  }
  finally {
    loadingFolder.value = false
  }
}
async function retry(key: string) {
  try {
    const p = await store.retryDev(key)
    void reveal(p.manifest.id)
  }
  catch (err) {
    toast.error('Couldn\'t load that folder', { detail: err instanceof Error ? err.message : String(err) })
  }
}
</script>

<template>
  <div ref="root" class="flex flex-col gap-4 scroll-mt-5">
    <!-- An install waiting for the user's yes -->
    <div v-if="store.pendingInstall" ref="confirmEl" class="p-4 card flex flex-col gap-3 ring-1 ring-accent/50" role="group" aria-label="Confirm install">
      <div class="flex gap-3 items-start">
        <PluginIcon
          :id="store.pendingInstall.manifest.id"
          :name="store.pendingInstall.manifest.name"
          :image="pendingEntry ? iconRef(pendingEntry, store.pluginFile) : null"
          :official="pendingEntry?.trust === 'official'"
          :size="40"
        />
        <div class="flex flex-1 flex-col gap-0.5 min-w-0">
          <span class="text-[14px] text-fg font-medium">
            {{ store.pendingInstall.was ? `Update ${store.pendingInstall.manifest.name} to ${store.pendingInstall.manifest.version}?` : `Install ${store.pendingInstall.manifest.name} ${store.pendingInstall.manifest.version}?` }}
          </span>
          <span v-if="store.pendingInstall.manifest.description" class="hint">{{ store.pendingInstall.manifest.description }}</span>
          <span v-if="store.pendingInstall.was" class="hint">This version asks for more than the one installed.</span>
        </div>
      </div>
      <PluginPermissions :manifest="store.pendingInstall.manifest" :added="store.pendingInstall.was ? store.pendingInstall.added : undefined" />
      <p v-if="!pendingEntry?.trust" class="text-[12px] text-warn m-0 flex gap-1.5 items-start">
        <span class="i-carbon-warning-alt text-[14px] mt-px shrink-0" />
        Not reviewed by playhound. A plugin runs inside playhound, with access to your device; install only ones you trust.
      </p>
      <div class="flex gap-2 justify-end">
        <UiButton @click="store.answerInstall(false)">
          Cancel
        </UiButton>
        <UiButton variant="primary" :icon="store.pendingInstall.was ? 'i-carbon-upgrade' : 'i-carbon-download'" @click="store.answerInstall(true)">
          {{ store.pendingInstall.was ? 'Update' : 'Install' }}
        </UiButton>
      </div>
    </div>

    <!-- One plugin, or the list -->
    <Transition name="t-swap" mode="out-in" @enter="arrived">
      <StoreDetail
        v-if="detail"
        :key="`detail:${detail.key}`"
        :entry="detail"
        :busy="busy === detail.key"
        :disabled="!!busy"
        @back="closeDetail"
        @get="get(detail)"
        @settings="reveal"
      />

      <div v-else key="list" class="flex flex-col gap-4">
        <div class="flex flex-wrap gap-x-3 gap-y-2 items-end">
          <UiTabs v-model="tab" :tabs="TABS" class="flex-1 min-w-[280px]" />
        </div>

        <!-- Search and filter, for the store and the installed list -->
        <div v-if="tab !== 'updates'" class="flex flex-wrap gap-2 items-center">
          <div class="flex-1 min-w-[200px]">
            <UiInput v-model="query" placeholder="Search plugins" icon="i-carbon-search" clearable size="sm" />
          </div>
          <UiSelect v-model="category" :options="CATEGORY_OPTIONS" />
          <template v-if="tab === 'discover'">
            <UiIconButton :icon="store.checking ? 'i-carbon-renew animate-spin' : 'i-carbon-renew'" label="Check again" :disabled="store.checking" @click="store.checkSources()" />
            <UiButton icon="i-carbon-logo-github" :active="addOpen" @click="addOpen ? (addOpen = false) : showAdd()">
              Add from GitHub
            </UiButton>
          </template>
        </div>

        <UiSwap :id="tab">
          <div class="flex flex-col gap-4">
            <!-- Discover -->
            <template v-if="tab === 'discover'">
              <form v-if="addOpen" class="p-3.5 card flex flex-col gap-2 animate-rise" @submit.prevent="add">
                <div class="flex flex-col gap-0.5">
                  <span class="text-[13px] text-fg font-medium">Add a plugin from GitHub</span>
                  <span class="hint">Any repository whose releases carry a playhound plugin: paste <code class="num">owner/repo</code> or its github.com link. Its latest release shows here, and updates with it.</span>
                </div>
                <div class="flex gap-2 items-center">
                  <UiInput ref="addEl" v-model="addInput" class="flex-1" placeholder="owner/repo or https://github.com/owner/repo" size="sm" icon="i-carbon-logo-github" @escape="addOpen = false" />
                  <UiButton type="submit" variant="primary" :loading="adding" :disabled="!addInput.trim()">
                    Add
                  </UiButton>
                </div>
                <p v-if="addError" class="text-[12px] text-danger m-0 flex gap-1.5 items-start" role="alert">
                  <span class="i-carbon-warning-alt text-[14px] mt-px shrink-0" />{{ addError }}
                </p>
              </form>

              <UiSegmented v-if="listedHere.length" v-model="origin" :options="ORIGIN_OPTIONS" size="sm" class="max-w-full self-start" />

              <template v-if="discover.length">
                <section v-for="(g, gi) in discoverGroups" :key="g.origin" class="flex flex-col gap-2">
                  <div v-if="origin === 'all' || g.origin === 'community'" class="flex flex-wrap gap-x-2 gap-y-0.5 items-baseline">
                    <h5 v-if="origin === 'all'" class="eyebrow m-0">
                      {{ g.label }}
                    </h5>
                    <span v-if="g.origin === 'community'" class="hint">
                      Made by other people and listed here. Releases aren't reviewed.
                      <a :href="COMMUNITY_LIST_URL" target="_blank" rel="noopener" class="text-accent-300 hover:underline">Get yours listed</a>
                    </span>
                  </div>
                  <div class="store-grid gap-3 grid">
                    <StoreCard
                      v-for="e in g.entries"
                      :key="e.key"
                      :entry="e"
                      :busy="busy === e.key"
                      :disabled="!!busy"
                      @open="openDetail(e.key)"
                      @get="get(e)"
                    />
                    <button
                      v-if="gi === discoverGroups.length - 1 && !filtering && !addOpen && origin !== 'official'"
                      type="button"
                      class="text-fg-muted p-4 focusable border border-edge-strong rounded-[var(--radius-lg)] border-dashed flex flex-col gap-1.5 min-h-[132px] transition-colors items-center justify-center hover:text-fg hover:border-accent/60 hover:bg-accent-soft"
                      @click="showAdd"
                    >
                      <span class="i-carbon-add text-[20px]" />
                      <span class="text-[12.5px] font-medium">Add from GitHub</span>
                      <span class="hint text-center">A plugin someone else made</span>
                    </button>
                  </div>
                </section>
              </template>
              <UiEmpty v-else-if="filtering" size="sm" icon="i-carbon-search" title="Nothing matches" description="Try other words, or all categories." />
              <UiEmpty v-else-if="origin === 'community'" size="sm" icon="i-carbon-user-multiple" title="No community plugins here" description="You may have removed them. Add one from GitHub, or see the list.">
                <a :href="COMMUNITY_LIST_URL" target="_blank" rel="noopener" class="text-[12.5px] text-accent-300 hover:underline">The community list</a>
              </UiEmpty>
              <UiEmpty v-else-if="origin !== 'all'" size="sm" icon="i-carbon-apps" title="Nothing here" description="Nothing from here is in your list right now." />
              <UiEmpty v-else size="sm" icon="i-carbon-apps" title="No plugin sources" description="Follow a GitHub repository that publishes a playhound plugin, and it shows here.">
                <UiButton variant="primary" icon="i-carbon-logo-github" @click="showAdd">
                  Add from GitHub
                </UiButton>
              </UiEmpty>

              <p class="hint m-0 flex gap-1.5 items-start">
                <span class="i-carbon-warning-alt text-[13px] text-warn mt-px shrink-0" />
                A plugin runs inside playhound with the access it asks for, and there is no sandbox. The check marks playhound's own; community plugins and anything you add aren't reviewed.
              </p>
            </template>

            <!-- Installed -->
            <template v-else-if="tab === 'installed'">
              <InstalledPlugin
                v-for="p in installed"
                :key="p.manifest.id"
                :data-plugin="p.manifest.id"
                :plugin="p"
                :expanded="open.has(p.manifest.id)"
                :icon="byInstalledId.get(p.manifest.id) ? iconRef(byInstalledId.get(p.manifest.id)!, store.pluginFile) : null"
                :has-details="!!byInstalledId.get(p.manifest.id)?.repo"
                @toggle="toggle(p.manifest.id)"
                @details="openDetail(byInstalledId.get(p.manifest.id)!.key)"
              />

              <!-- Folders loaded before that didn't come back -->
              <div v-for="f in store.devFailed" :key="f.key" class="px-4 py-3 card flex gap-3 items-center">
                <span class="i-carbon-folder text-[16px] text-fg-faint shrink-0" />
                <div class="flex flex-1 flex-col gap-0.5 min-w-0">
                  <span class="text-[13px] text-fg truncate">{{ f.label }}</span>
                  <span class="text-[11.5px] text-warn">{{ f.error }}</span>
                </div>
                <UiButton size="sm" icon="i-carbon-renew" @click="retry(f.key)">
                  Load again
                </UiButton>
                <UiButton size="sm" variant="ghost" @click="store.forgetFailedDev(f.key)">
                  Forget
                </UiButton>
              </div>

              <UiEmpty v-if="!store.plugins.length" size="sm" icon="i-carbon-application" title="No plugins installed" description="Find one under Discover, or install a zip below.">
                <UiButton variant="primary" icon="i-carbon-apps" @click="tab = 'discover'">
                  Discover plugins
                </UiButton>
              </UiEmpty>
              <UiEmpty v-else-if="!installed.length" size="sm" icon="i-carbon-search" title="Nothing matches" />

              <!-- Yours, not theirs: no plugin can set the knob past this. -->
              <div class="px-4 flex flex-wrap gap-3 items-center">
                <div class="flex flex-1 flex-col gap-0.5 min-w-[180px]">
                  <span class="text-[13px] text-fg">Plugins may set intensity up to</span>
                  <span class="hint">For plugins that change the intensity knob (a partner's, or the board game's). They move it a little at a time and you see when they do. Past 100% the strokes stretch, as with your own knob, for plugins updated for it.</span>
                </div>
                <UiSlider v-model="limitModel" class="w-32" :min="0.1" :max="2" :step="0.05" :reset="0.8" hide-value />
                <span class="text-[12.5px] text-fg num text-right w-10">{{ Math.round(limitModel * 100) }}%</span>
              </div>

              <div
                class="p-4 border rounded-[var(--radius-lg)] border-dashed flex flex-wrap gap-3 transition-colors items-center"
                :class="dragging ? 'border-accent bg-accent-soft' : 'border-edge-strong'"
                @dragover.prevent="dragging = true"
                @dragleave="dragging = false"
                @drop.prevent="onDrop"
              >
                <span class="text-accent-300 rounded-[var(--radius-md)] bg-accent-soft center shrink-0 h-10 w-10">
                  <span class="i-carbon-application text-[19px]" />
                </span>
                <div class="flex flex-1 flex-col gap-0.5 min-w-[180px]">
                  <span class="text-[13.5px] text-fg font-medium">Install from a file</span>
                  <span class="hint">A plugin .zip from anywhere else: drop it here, or pick it. Installing one that is already here updates it.</span>
                </div>
                <UiButton variant="primary" icon="i-carbon-upload" :loading="installing" @click="fileEl?.click()">
                  Install from zip
                </UiButton>
                <input ref="fileEl" type="file" accept=".zip,application/zip" class="hidden" @change="installFile(($event.target as HTMLInputElement).files?.[0])">
              </div>

              <div class="px-4 flex flex-wrap gap-3 items-center">
                <div class="flex flex-1 flex-col gap-0.5 min-w-[180px]">
                  <span class="text-[13px] text-fg">Writing a plugin?</span>
                  <span class="hint">Load it straight from its folder. It reloads each time you save, and isn't installed.</span>
                </div>
                <UiButton icon="i-carbon-folder" :loading="loadingFolder" @click="loadFolder">
                  Load from folder…
                </UiButton>
              </div>
            </template>

            <!-- Updates -->
            <template v-else>
              <div class="flex flex-wrap gap-2 items-center">
                <span class="hint flex-1 min-w-[160px]">
                  {{ store.checking ? 'Checking…' : `Checked ${lastChecked}. playhound looks once a day, and when this page opens.` }}
                </span>
                <UiButton icon="i-carbon-renew" :loading="store.checking" @click="checkNow">
                  Check now
                </UiButton>
                <UiButton v-if="updates.length > 1 || allProgress" variant="primary" icon="i-carbon-upgrade" class="num" :loading="!!allProgress" :disabled="!!busy" @click="updateAll">
                  {{ allProgress ? `Updating ${allProgress.at} of ${allProgress.total}` : 'Update all' }}
                </UiButton>
              </div>

              <div v-for="e in updates" :key="e.key" class="p-3.5 card flex flex-col gap-2.5">
                <div class="flex gap-3 items-center">
                  <PluginIcon :id="e.id" :name="e.name" :image="iconRef(e, store.pluginFile)" :official="e.trust === 'official'" :size="36" />
                  <button type="button" class="text-left focusable rounded-[var(--radius-sm)] flex flex-1 flex-col gap-0.5 min-w-0" @click="openDetail(e.key)">
                    <span class="text-[13.5px] text-fg font-medium truncate">{{ e.name }}</span>
                    <span class="text-[11.5px] text-fg-faint num">{{ e.installed!.manifest.version }} → {{ e.update!.version }} · {{ ago(e.update!.publishedAt, now) }}</span>
                  </button>
                  <span v-if="e.problem" v-tip="e.problem" class="text-[11.5px] text-warn flex shrink-0 gap-1 items-center">
                    <span class="i-carbon-warning-alt text-[13px]" /> Can't update yet
                  </span>
                  <UiButton v-else variant="primary" icon="i-carbon-upgrade" :loading="busy === e.key" :disabled="!!busy" @click="get(e)">
                    Update
                  </UiButton>
                </div>
                <div v-if="e.update!.notes.trim()" class="pl-3 border-l-2 border-edge-strong max-h-[140px] relative overflow-hidden" :class="e.update!.notes.length > 360 && 'notes-fold'">
                  <StoreMarkdown :source="e.update!.notes" :repo="e.repo" />
                </div>
              </div>

              <UiEmpty v-if="!updates.length" size="sm" icon="i-carbon-checkmark-outline" title="Everything is up to date" :description="store.plugins.length ? 'Your plugins are on their latest releases.' : 'Install a plugin and its updates show here.'" />

              <!-- Sources that couldn't be checked -->
              <div v-for="e in entries.filter(x => x.source?.status === 'error')" :key="`err:${e.key}`" class="text-[12px] px-3 py-2 rounded-[var(--radius-md)] bg-danger/8 flex gap-2 items-start">
                <span class="i-carbon-warning-alt text-[14px] text-danger mt-px shrink-0" />
                <span class="text-fg-muted"><span class="text-fg font-medium">{{ e.repo }}</span>: {{ e.source!.error }}</span>
              </div>
            </template>
          </div>
        </UiSwap>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.store-grid {
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
}
.notes-fold {
  mask-image: linear-gradient(to bottom, #000 60%, transparent);
}
</style>
