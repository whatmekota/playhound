<script setup lang="ts">
import type { Backup, BackupFiles, PluginSize, RestoreResult, StorageInventory } from '~/lib/backup'
import { computed, onMounted, ref, shallowRef } from 'vue'
import { countMoment } from '~/composables/achievementEvents'
import { useSectionOpen } from '~/composables/useSectionOpen'
import { toast } from '~/composables/useToast'
import { isAndroidApp } from '~/lib/android/detect'
import { backupErrorMessage, buildBackup, inventory, LARGE_PLUGIN_VALUE, LEAVE_OUT_ABOVE, leftOutOf, openBackup, pluginSizes, restoreBackup, saveBackup, summarize } from '~/lib/backup'
import { desktop, onAndroid } from '~/lib/browserApi'

const detailsOpen = useSectionOpen('backup', 'details', false)
const notCoveredOpen = useSectionOpen('backup', 'notCovered', false)

const inv = ref<StorageInventory | null>(null)
const refreshing = ref(false)
const exporting = ref(false)
const error = ref<string | null>(null)
const result = ref<RestoreResult | null>(null)

const origin = typeof location === 'undefined' ? '' : location.origin
/** An installed app (desktop or Android) keeps one store per install; a browser, one per address. */
const installed = !!desktop || isAndroidApp

/** Named entries the player keeps, so a missing one is obvious at a glance. */
const EXPECTED: { key: string, label: string, icon: string }[] = [
  { key: 'ph:playlists', label: 'Playlists', icon: 'i-carbon-list' },
  { key: 'ph:stats', label: 'Stats', icon: 'i-carbon-chart-bar' },
  { key: 'ph:bookmarks', label: 'Bookmarks', icon: 'i-carbon-bookmark' },
  { key: 'ph:clips', label: 'Clips', icon: 'i-carbon-cut' },
  { key: 'ph:library.starred', label: 'Starred', icon: 'i-carbon-star' },
  { key: 'ph:device.config', label: 'Device settings', icon: 'i-carbon-plug' },
  { key: 'ph:editor.patterns', label: 'Script patterns', icon: 'i-carbon-chart-line-smooth' },
  { key: 'ph:rules', label: 'Rules', icon: 'i-carbon-rule' },
]

const IDB_LABEL: Record<string, string> = {
  meta: 'Folder cache',
  playlists: 'Playlists',
  vidmeta: 'Video notes & tags',
  summaries: 'Script summaries',
  topics: 'EroScripts topics',
  thumbs: 'Previews picked from a picture',
  plugins: 'Plugin settings & data',
}

const found = computed(() => {
  const map = new Map((inv.value?.local ?? []).map(e => [e.key, e.bytes]))
  return EXPECTED.map(e => ({ ...e, bytes: map.get(e.key) ?? 0 }))
})
const records = computed(() => inv.value?.idb.reduce((s, x) => s + x.records, 0) ?? 0)
const hasData = computed(() => !!inv.value && (inv.value.local.length > 0 || records.value > 0))

async function refresh() {
  refreshing.value = true
  try {
    inv.value = await inventory()
  }
  catch (e: any) {
    error.value = e?.message ?? 'Could not read storage'
  }
  finally {
    refreshing.value = false
  }
  void measurePlugins()
}
onMounted(refresh)

// ─── Plugins' sizes, and leaving their large files out ───────────────────────
/** How much each plugin keeps; measured after the rest is up (it reads every value). */
const sizes = ref<PluginSize[] | null>(null)
/** Leave plugin values over 5 MB out of the backup. */
const leaveOut = ref(false)
/** The user flipped it: their choice stands from then on. */
const leaveOutChosen = ref(false)
function chooseLeaveOut(on: boolean) {
  leaveOut.value = on
  leaveOutChosen.value = true
}

async function measurePlugins() {
  let list: PluginSize[] = []
  try {
    list = await pluginSizes()
  }
  catch {}
  sizes.value = list
  // Until the user picks, on only when they add up to a lot.
  if (!leaveOutChosen.value)
    leaveOut.value = list.reduce((n, p) => n + p.largeBytes, 0) > LEAVE_OUT_ABOVE
}

const large = computed(() => {
  const list = (sizes.value ?? []).filter(p => p.large)
  return { list, files: list.reduce((n, p) => n + p.large, 0), bytes: list.reduce((n, p) => n + p.largeBytes, 0) }
})
const largeLabel = computed(() => {
  const l = large.value.list
  const who = l.length === 1 ? l[0].name : l.length === 2 ? `${l[0].name} and ${l[1].name}` : `${l.length} plugins`
  return `Leave out large plugin files (${who}, ${fmtBytes(large.value.bytes)})`
})
const largeHint = computed(() => {
  const what = `Files over ${LARGE_PLUGIN_VALUE / 1024 / 1024} MB each, such as a 3D model.`
  return large.value.bytes > LEAVE_OUT_ABOVE
    ? `${what} Together they're over ${LEAVE_OUT_ABOVE / 1024 / 1024} MB, so they start left out: a file that big is slow to save and may not fit on a phone.`
    : `${what} The rest of the plugin's data still goes in; add those files again in the plugin after a restore.`
})

async function doExport() {
  exporting.value = true
  error.value = null
  try {
    const asked = leaveOut.value && large.value.files > 0
    const file = await buildBackup({ leaveOutLarge: asked })
    const r = await saveBackup(file)
    if (r.kind === 'cancelled')
      return
    const detail = `${r.name} · ${fmtBytes(file.blob.size)}`
    if (r.kind === 'saved')
      toast.success('Backup saved', { detail, icon: 'i-carbon-save' })
    else if (r.kind === 'download')
      toast.success('Backup downloaded', { detail, icon: 'i-carbon-download' })
    countMoment('backup')
    // Left out without being asked: a value too big for this device to write down.
    if (!asked && file.leftOut.length)
      toast.warn(`${file.leftOut.length} large plugin ${file.leftOut.length === 1 ? 'file was' : 'files were'} too big to go in`, { detail: 'Add them again in the plugin after a restore.' })
  }
  catch (e) {
    error.value = backupErrorMessage(e, 'export')
  }
  finally {
    exporting.value = false
  }
}

// ─── Import: pick, inspect, confirm, restore ─────────────────────────────────
// Shallow: a deep ref would hand restoreBackup reactive proxies, which IndexedDB cannot store.
const pending = shallowRef<{ name: string, data: Backup, files: BackupFiles | null } | null>(null)
const confirmOpen = ref(false)
const mode = ref<'merge' | 'replace'>('merge')
const restoring = ref(false)

const pendingSummary = computed(() => {
  const b = pending.value?.data
  if (!b)
    return null
  return {
    ...summarize(b),
    when: b._exportedAt ? new Date(b._exportedAt).toLocaleString() : 'unknown',
    from: b._origin ?? 'unknown',
    sameOrigin: b._origin === origin,
    leftOut: leftOutOf(b),
  }
})

/** Plugins whose large files the restored backup was made without. */
const restoredLeftOut = ref<string[]>([])

function pickImport() {
  const input = document.createElement('input')
  input.type = 'file'
  // Android greys out files whose type it does not know; the file is checked once read.
  // A .zip since 2.4.7, a .json before: both restore.
  if (!onAndroid())
    input.accept = '.zip,.json,application/zip,application/json'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file)
      return
    error.value = null
    result.value = null
    try {
      const { data, files } = await openBackup(file)
      pending.value = { name: file.name, data, files }
      mode.value = 'merge'
      confirmOpen.value = true
    }
    catch (e) {
      error.value = backupErrorMessage(e, 'import')
    }
  }
  input.click()
}

async function confirmRestore() {
  if (!pending.value)
    return
  restoring.value = true
  try {
    restoredLeftOut.value = leftOutOf(pending.value.data).map(p => p.name)
    result.value = await restoreBackup(pending.value.data, mode.value, pending.value.files)
    confirmOpen.value = false
    pending.value = null
    await refresh()
  }
  catch (e) {
    error.value = backupErrorMessage(e, 'import')
    confirmOpen.value = false
  }
  finally {
    restoring.value = false
  }
}

function reload() {
  location.reload()
}

/** Plugins to get again after a restore: from the store, or from their zip. */
const toGet = computed(() => {
  const list = result.value?.pluginsToGet ?? []
  return {
    store: list.filter(p => p.source).map(p => p.name),
    zip: list.filter(p => !p.source).map(p => p.name),
  }
})

function fmtBytes(n: number) {
  if (n >= 1024 * 1024 * 1024)
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
  if (n >= 1024 * 1024)
    return `${(n / 1024 / 1024).toFixed(1)} MB`
  return n >= 1024 ? `${(n / 1024).toFixed(1)} kB` : `${n} B`
}
</script>

<template>
  <UiPanel gap="sm">
    <!-- What is actually here -->
    <UiSection title="Stored here" icon="i-carbon-data-base">
      <template #actions>
        <UiIconButton icon="i-carbon-renew" label="Refresh" size="xs" :disabled="refreshing" @click="refresh" />
      </template>

      <p v-tip="'Storage belongs to this exact address'" class="text-[11.5px] text-fg-muted font-mono px-2 py-1.5 well break-all">
        {{ origin }}
      </p>

      <div v-if="inv" class="gap-3 grid grid-cols-3">
        <UiStat label="Keys" :value="inv.local.length" size="sm" />
        <UiStat label="Settings" :value="fmtBytes(inv.totalBytes)" size="sm" />
        <UiStat label="Records" :value="records" size="sm" />
      </div>
      <div v-else class="gap-3 grid grid-cols-3">
        <div v-for="i in 3" :key="i" class="skeleton rounded h-9" />
      </div>

      <ul class="flex flex-col gap-0.5">
        <li v-for="f in found" :key="f.key" class="text-[12.5px] flex gap-2 h-7 items-center">
          <span :class="[f.icon, f.bytes ? 'text-fg-muted' : 'text-fg-faint']" class="text-[14px] shrink-0" />
          <span :class="f.bytes ? 'text-fg' : 'text-fg-faint'" class="flex-1">{{ f.label }}</span>
          <span v-if="!inv" class="skeleton rounded h-3 w-10" />
          <UiBadge v-else-if="f.bytes" tone="ok" size="xs" dot>
            {{ fmtBytes(f.bytes) }}
          </UiBadge>
          <UiBadge v-else size="xs">
            none
          </UiBadge>
        </li>
        <li class="text-[12.5px] flex gap-2 h-7 items-center">
          <span :class="inv?.tagged ? 'text-fg-muted' : 'text-fg-faint'" class="i-carbon-tag text-[14px] shrink-0" />
          <span :class="inv?.tagged ? 'text-fg' : 'text-fg-faint'" class="flex-1">Tags</span>
          <span v-if="!inv" class="skeleton rounded h-3 w-10" />
          <UiBadge v-else-if="inv.tagged" tone="ok" size="xs" dot>
            {{ inv.tagged.toLocaleString() }} {{ inv.tagged === 1 ? 'video' : 'videos' }}
          </UiBadge>
          <UiBadge v-else size="xs">
            none
          </UiBadge>
        </li>
        <li class="text-[12.5px] flex gap-2 h-7 items-center">
          <span :class="inv?.plugins ? 'text-fg-muted' : 'text-fg-faint'" class="i-carbon-application text-[14px] shrink-0" />
          <span :class="inv?.plugins ? 'text-fg' : 'text-fg-faint'" class="flex-1">Plugin settings & data</span>
          <span v-if="!inv" class="skeleton rounded h-3 w-10" />
          <UiBadge v-else-if="inv.plugins" tone="ok" size="xs" dot>
            {{ inv.plugins }} {{ inv.plugins === 1 ? 'plugin' : 'plugins' }}
          </UiBadge>
          <UiBadge v-else size="xs">
            none
          </UiBadge>
        </li>
        <!-- How much each plugin keeps: what it adds to a backup -->
        <template v-if="inv?.plugins">
          <li v-if="!sizes" class="pl-6 flex h-6 items-center">
            <span class="skeleton rounded h-3 w-32" />
          </li>
          <li v-for="p in sizes ?? []" :key="p.id" class="text-[12px] pl-6 flex gap-2 h-6 items-center">
            <span class="text-fg-muted flex-1 truncate">{{ p.name }}</span>
            <span v-if="p.large" class="text-[11px] text-fg-faint">{{ p.large }} large {{ p.large === 1 ? 'file' : 'files' }}</span>
            <span class="text-fg-faint num">{{ fmtBytes(p.bytes) }}</span>
          </li>
        </template>
      </ul>
    </UiSection>

    <UiSection v-if="inv" v-model:open="detailsOpen" title="Details" icon="i-carbon-catalog" collapsible :summary="`${inv.local.length + inv.idb.length} entries`">
      <div class="flex flex-col gap-2">
        <p class="eyebrow">
          Browser storage
        </p>
        <ul class="flex flex-col">
          <li v-for="e in inv.local" :key="e.key" class="text-[11.5px] flex gap-2 h-6 items-center">
            <span class="text-fg-muted font-mono flex-1 truncate">{{ e.key }}</span>
            <span class="text-fg-faint num">{{ fmtBytes(e.bytes) }}</span>
          </li>
        </ul>
        <p class="eyebrow mt-1">
          Database
        </p>
        <ul class="flex flex-col">
          <li v-for="s in inv.idb" :key="s.store" class="text-[11.5px] flex gap-2 h-6 items-center">
            <span class="text-fg-muted flex-1 truncate">{{ IDB_LABEL[s.store] ?? s.store }}</span>
            <span class="text-fg-faint num">{{ s.records }}</span>
          </li>
        </ul>
      </div>
    </UiSection>

    <!-- Nothing here: the usual cause is a different address -->
    <div v-if="inv && !hasData" class="p-3 border border-warn/25 rounded-[var(--radius-lg)] bg-warn/8 flex flex-col gap-2 animate-rise">
      <p class="text-[13px] text-warn font-medium flex gap-2 items-center">
        <span class="i-carbon-warning-alt" />
        Nothing stored here yet
      </p>
      <p v-if="installed" class="hint">
        What playhound keeps belongs to this install, on this {{ isAndroidApp ? 'phone' : 'computer' }}. If you used
        playhound somewhere else before (another {{ isAndroidApp ? 'phone, a computer' : 'computer' }}, or the web
        version in a browser), export a backup there and import it here.
      </p>
      <template v-else>
        <p class="hint">
          A browser keeps what playhound stores per address, and per browser: the same page opened under another
          address, or in another browser, starts empty.
        </p>
        <p class="hint">
          If your things are missing, open playhound the way you did before, export a backup there, then import it
          here.
        </p>
      </template>
    </div>

    <!-- Back up / restore -->
    <UiSection title="Back up" icon="i-carbon-data-backup">
      <p class="hint">
        One file (a .zip) with settings, playlists, bookmarks, clips, stats, tags, video notes, script patterns, and your
        plugins' settings and data. Keep a copy before moving to another computer, phone or browser.
      </p>
      <p class="hint">
        It holds your keys and sign-ins too (Handy, EroScripts, plugins), so keep it to yourself.
      </p>
      <UiSwitch v-if="large.files" :model-value="leaveOut" size="sm" :label="largeLabel" :hint="largeHint" :disabled="exporting" @update:model-value="chooseLeaveOut" />
      <div class="gap-2 grid grid-cols-2">
        <UiButton variant="primary" icon="i-carbon-download" :loading="exporting" :disabled="!hasData" @click="doExport">
          Export
        </UiButton>
        <UiButton icon="i-carbon-upload" :disabled="restoring" @click="pickImport">
          Import…
        </UiButton>
      </div>

      <Transition name="t-fade">
        <p v-if="error" class="text-[12px] text-danger flex gap-1.5 items-start">
          <span class="i-carbon-warning-filled mt-0.5 shrink-0" />
          {{ error }}
        </p>
      </Transition>

      <Transition name="t-slide-up">
        <div v-if="result" class="p-3 border border-ok/25 rounded-[var(--radius-md)] bg-ok/8 flex flex-col gap-2">
          <p class="text-[13px] text-ok font-medium flex gap-2 items-center">
            <span class="i-carbon-checkmark-filled" />
            Restored {{ result.localKeys }} settings and {{ result.idbRecords }} records
          </p>
          <p v-if="result.plugins" class="hint">
            With the settings and data of {{ result.plugins }} {{ result.plugins === 1 ? 'plugin' : 'plugins' }}.
          </p>
          <p v-if="restoredLeftOut.length" class="hint">
            Large files of {{ restoredLeftOut.join(', ') }} were left out of this backup: add them again in the plugin.
          </p>
          <p v-if="toGet.store.length" class="hint">
            Get {{ toGet.store.join(', ') }} again from Settings → Plugins after the reload: {{ toGet.store.length === 1 ? 'its' : 'their' }}
            settings and data are back already.
          </p>
          <p v-if="toGet.zip.length" class="hint">
            {{ toGet.zip.join(', ') }} came from a zip: install {{ toGet.zip.length === 1 ? 'it' : 'them' }} the same way again.
          </p>
          <p v-if="result.skipped.length" class="hint">
            Skipped: {{ result.skipped.join(', ') }}
          </p>
          <div class="flex gap-2 items-center">
            <span class="hint flex-1">Reload for everything to take effect.</span>
            <UiButton size="xs" variant="primary" icon="i-carbon-renew" @click="reload">
              Reload
            </UiButton>
          </div>
        </div>
      </Transition>
    </UiSection>

    <UiSection v-model:open="notCoveredOpen" title="Not covered" icon="i-carbon-information" collapsible>
      <p class="hint">
        Saved folder permissions cannot move between addresses, and browsers drop them between
        sessions — if the library is empty but the numbers above are not zero, re-pick the folder
        rather than restoring anything. Thumbnails are a cache and regenerate on their own (a preview
        you picked comes back with the backup).
      </p>
      <p class="hint">
        Plugins themselves aren't in the file, only their settings and data: get them again from
        Settings → Plugins and they pick up where they were. The app lock's PIN stays out too.
      </p>
    </UiSection>

    <!-- Confirm import -->
    <UiModal
      v-model:open="confirmOpen"
      title="Import backup"
      :subtitle="pending?.name"
      icon="i-carbon-upload"
      width="440px"
      :persistent="restoring"
    >
      <div v-if="pendingSummary" class="flex flex-col gap-4">
        <div class="p-3 well gap-3 grid grid-cols-2">
          <UiStat label="Settings" :value="pendingSummary.keys" size="sm" />
          <UiStat label="Records" :value="pendingSummary.records" size="sm" />
          <UiStat label="Tagged videos" :value="pendingSummary.tagged" size="sm" />
          <UiStat label="Plugins with data" :value="pendingSummary.plugins" size="sm" />
          <div class="flex flex-col gap-0.5 col-span-2">
            <span class="eyebrow">Exported</span>
            <span class="text-[12.5px] text-fg">{{ pendingSummary.when }}</span>
            <span class="text-[11.5px] text-fg-muted font-mono flex flex-wrap gap-2 break-all items-center">
              {{ pendingSummary.from }}
              <UiBadge v-if="pendingSummary.sameOrigin" size="xs">this address</UiBadge>
              <UiBadge v-else tone="info" size="xs">another address</UiBadge>
            </span>
          </div>
        </div>

        <p v-if="pendingSummary.leftOut.length" class="hint -mt-1">
          Made without large plugin files:
          {{ pendingSummary.leftOut.map(p => `${p.name} (${p.files} ${p.files === 1 ? 'file' : 'files'}, ${fmtBytes(p.bytes)})`).join(', ') }}.
        </p>

        <UiSegmented
          v-model="mode"
          block
          :options="[
            { value: 'merge', label: 'Merge', icon: 'i-carbon-add' },
            { value: 'replace', label: 'Replace', icon: 'i-carbon-renew' },
          ]"
        />
        <p class="hint -mt-2">
          <template v-if="mode === 'merge'">
            Entries in the backup overwrite the same entries here; everything else stays.
          </template>
          <template v-else>
            <span class="text-danger">Clears this app's settings on this address first</span>, so the result
            matches the backup exactly. Database records are still merged.
          </template>
        </p>
      </div>
      <template #footer>
        <UiButton variant="ghost" :disabled="restoring" @click="confirmOpen = false">
          Cancel
        </UiButton>
        <UiButton :variant="mode === 'replace' ? 'danger' : 'primary'" :loading="restoring" icon="i-carbon-upload" @click="confirmRestore">
          {{ mode === 'replace' ? 'Replace and import' : 'Import' }}
        </UiButton>
      </template>
    </UiModal>
  </UiPanel>
</template>
