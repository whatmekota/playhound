<script setup lang="ts">
import type { DnsMode, RouteProfile, RouteRow } from '~/composables/useNetRoutes'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import UiBadge from '~/components/ui/UiBadge.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { installSingbox, installXray, netRoutes, netRoutesError, netRoutesState, newProfileId, parseProfiles, refreshNetRoutes, testRoutes } from '~/composables/useNetRoutes'
import { isAndroidApp } from '~/lib/platform'

/**
 * Settings → Network, the ways out: how names are looked up, Direct and the
 * proxy profiles (each provider picks its own way among them), the speed of
 * each way, and the way each provider uses now. useNetRoutes.ts keeps the
 * local proxy in step; server/routes.mjs does the rest.
 */

const android = isAndroidApp
const state = netRoutesState

const DNS_OPTIONS: { value: DnsMode, label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'fallback', label: 'System, then DoH' },
  { value: 'doh', label: 'DoH only' },
]
const dns = computed<DnsMode>({
  get: () => netRoutes.value.dns,
  set: v => update({ dns: v }),
})

const direct = computed<boolean>({
  get: () => netRoutes.value.direct,
  set: v => update({ direct: v }),
})

function update(patch: Partial<typeof netRoutes.value>) {
  netRoutes.value = { ...netRoutes.value, ...patch }
}

function setProfile(id: string, patch: Partial<RouteProfile>) {
  update({ profiles: netRoutes.value.profiles.map(p => (p.id === id ? { ...p, ...patch } : p)) })
}

function move(id: string, by: -1 | 1) {
  const list = [...netRoutes.value.profiles]
  const i = list.findIndex(p => p.id === id)
  const j = i + by
  if (i < 0 || j < 0 || j >= list.length) {
    return
  }[list[i], list[j]] = [list[j], list[i]]
  update({ profiles: list })
}

function remove(id: string) {
  update({ profiles: netRoutes.value.profiles.filter(p => p.id !== id) })
}

/** What the proxy says of a way. */
const rowOf = (id: string): RouteRow | undefined => state.value?.routes.find(r => r.id === id)

/** The Android app goes a profile's way only when it is an http proxy without a login. */
function androidWhy(p: RouteProfile): string | null {
  if (!android)
    return null
  if (p.kind !== 'http')
    return 'Needs the desktop app (sing-box).'
  if (!/^http:\/\//i.test(p.url ?? '') || /\/\/[^/@]*@/.test(p.url ?? ''))
    return 'Not in the Android app: it takes http proxies without a login only.'
  return null
}

// ── Adding ───────────────────────────────────────────────────────────────────

/** The empty slots shown below the profiles, so there are always three rows to fill. */
const slots = computed(() => Math.max(0, 3 - netRoutes.value.profiles.length))
const slotDrafts = ref<string[]>(['', '', ''])
const pasted = ref('')
const adding = ref(false)
const addErrors = ref<string[]>([])

async function add(text: string): Promise<boolean> {
  if (!text.trim())
    return false
  adding.value = true
  addErrors.value = []
  try {
    const read = await parseProfiles(text)
    addErrors.value = read.errors
    if (!read.profiles.length) {
      if (!read.errors.length)
        addErrors.value = ['Nothing in that looks like a proxy or a profile.']
      return false
    }
    const taken = netRoutes.value.profiles.map(p => p.id)
    const fresh: RouteProfile[] = read.profiles.map((p) => {
      const id = newProfileId(taken)
      taken.push(id)
      const n = /^proxy(\d)$/.exec(id)?.[1]
      return { ...p, id, enabled: true, name: p.name || (n ? `Proxy ${n}` : 'Proxy') }
    })
    update({ profiles: [...netRoutes.value.profiles, ...fresh] })
    return true
  }
  catch (e: any) {
    addErrors.value = [e instanceof TypeError ? 'The local proxy is not running, so nothing can be read.' : (e?.message ?? 'That could not be read')]
    return false
  }
  finally {
    adding.value = false
  }
}

async function addSlot(i: number) {
  if (await add(slotDrafts.value[i]))
    slotDrafts.value[i] = ''
}

async function addPasted() {
  if (await add(pasted.value))
    pasted.value = ''
}

// ── sing-box and Xray ────────────────────────────────────────────────────────

/** The programs that run the profiles playhound can't use by itself, each with its install button. */
const ENGINES = [
  {
    id: 'singbox' as const,
    label: 'sing-box',
    icon: 'i-carbon-network-4',
    install: installSingbox,
    about: 'sing-box is a free, open-source program (sing-box.sagernet.org) that speaks these protocols. playhound fetches the official release from GitHub only when you click Get sing-box, and keeps it with the app\'s data.',
  },
  {
    id: 'xray' as const,
    label: 'Xray',
    icon: 'i-carbon-network-3',
    install: installXray,
    about: 'Xray-core is a free, open-source program (github.com/XTLS/Xray-core) for what sing-box can\'t do, such as the XHTTP transport. playhound fetches the official release from GitHub only when you click Get Xray, checks it against the release\'s checksum, and keeps it with the app\'s data.',
  },
]
const engines = computed(() => ENGINES.map(e => ({ ...e, state: state.value?.[e.id] ?? null })).filter(e => e.state?.needed))

const installing = ref<string | null>(null)
const installError = ref<{ id: string, message: string } | null>(null)
async function getEngine(e: typeof ENGINES[number]) {
  installing.value = e.id
  installError.value = null
  try {
    await e.install()
  }
  catch (err: any) {
    installError.value = { id: e.id, message: err?.message ?? `Could not get ${e.label}` }
  }
  finally {
    installing.value = null
  }
}
const engineError = (id: string) => (installError.value?.id === id ? installError.value.message : null)

// ── Speed ────────────────────────────────────────────────────────────────────

const testingOne = ref<string | null>(null)
const testError = ref<string | null>(null)
async function test(route?: string) {
  testingOne.value = route ?? 'all'
  testError.value = null
  try {
    await testRoutes(route)
  }
  catch (e: any) {
    testError.value = e instanceof TypeError ? 'The local proxy is not running.' : (e?.message ?? 'The test failed')
  }
  finally {
    testingOne.value = null
  }
}

const ms = (v?: number) => (v == null ? '–' : `${v} ms`)
function speed(bps?: number) {
  if (bps == null)
    return '–'
  if (bps >= 1024 * 1024)
    return `${(bps / 1024 / 1024).toFixed(1)} MB/s`
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`
}
function ago(t?: number | null) {
  if (!t)
    return '–'
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 45)
    return 'just now'
  if (s < 3600)
    return `${Math.round(s / 60)} min ago`
  if (s < 86400)
    return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

const providerLabel = (id: string) => state.value?.providers.find(p => p.id === id)?.label ?? id
const routeName = (id: string | null) => (id ? state.value?.routes.find(r => r.id === id)?.label ?? id : null)

/** The table's rows: the ways that are on and usable, in the order of the list. */
const speedRows = computed(() => (state.value?.routes ?? []).filter(r => r.enabled && r.available))

// The proxy changes by itself (a way failing, a background test): ask now and then while this is open.
let poll: ReturnType<typeof setInterval> | null = null
const androidState = ref<{ route: string | null, chosenAt: number | null, routes: { id: string, label: string }[] } | null>(null)
async function readAndroid() {
  const { forumRouteState } = await import('~/lib/android/net')
  androidState.value = forumRouteState()
}
onMounted(() => {
  if (android) {
    void readAndroid()
    poll = setInterval(() => void readAndroid(), 3000)
    return
  }
  void refreshNetRoutes()
  poll = setInterval(() => {
    if (!testingOne.value)
      void refreshNetRoutes()
  }, 4000)
})
onBeforeUnmount(() => {
  if (poll)
    clearInterval(poll)
})
</script>

<template>
  <!-- DNS -->
  <div class="p-4 card flex flex-col gap-3" data-testid="net-dns">
    <div class="flex flex-col gap-1">
      <span class="text-[13px] text-fg font-medium">DNS</span>
      <span class="hint">
        How site names are looked up. Some networks hide MEGA, the forum or a file host by answering with an
        address that goes nowhere, and the site then looks offline although it is up. DNS over HTTPS (DoH) asks
        Cloudflare, Google or Quad9 instead, over an encrypted connection. "System, then DoH" covers MEGA, the file
        hosts, streams and downloads; "DoH only" covers the EroScripts browser too.
      </span>
    </div>
    <p v-if="android" class="text-[12px] text-fg-faint flex gap-1.5 items-start">
      <span class="i-carbon-information text-[14px] mt-px shrink-0" />
      The Android app uses the phone's own DNS. Android's Private DNS setting does the same job there.
    </p>
    <UiSegmented v-else v-model="dns" :options="DNS_OPTIONS" block />
  </div>

  <!-- The ways out -->
  <div class="p-4 card flex flex-col gap-3" data-testid="net-routes">
    <div class="flex flex-col gap-1">
      <span class="text-[13px] text-fg font-medium">Ways out</span>
      <span class="hint">
        Direct, and as many proxy profiles as you like: an HTTP proxy, or a SOCKS, VLESS, VMess, Trojan,
        Shadowsocks, Hysteria 2, TUIC or WireGuard server, which the desktop app runs with sing-box (and with
        Xray for what only Xray does, such as XHTTP). Each site
        (the forum, MEGA, Gofile…) picks its own way: Direct first, then the fastest profile that works for it.
        When a way fails, the next one is tried, and the one that works is kept for a few minutes. With no
        profile, everything uses the proxy above, as before.
      </span>
    </div>

    <!-- Direct -->
    <div class="py-1 flex gap-3 items-center" data-testid="route-direct">
      <span class="i-carbon-arrow-right text-[16px] text-fg-muted shrink-0" />
      <div class="flex flex-1 flex-col min-w-0">
        <span class="text-[12.5px] text-fg font-medium">Direct</span>
        <span class="text-[11.5px] text-fg-faint truncate">
          {{ rowOf('direct')?.test ? (rowOf('direct')!.test!.ok ? `${ms(rowOf('direct')!.test!.latencyMs)} · ${speed(rowOf('direct')!.test!.speedBps)}` : rowOf('direct')!.test!.error ?? 'Did not get through') : 'Straight to the site, no proxy' }}
        </span>
      </div>
      <UiSwitch v-model="direct" size="sm" aria-label="Direct" />
    </div>

    <!-- Profiles -->
    <div
      v-for="(p, i) in netRoutes.profiles"
      :key="p.id"
      class="py-1 border-t border-edge flex gap-3 items-center"
      :data-testid="`route-${p.id}`"
    >
      <div class="flex shrink-0 flex-col">
        <UiIconButton icon="i-carbon-chevron-up" label="Earlier" size="xs" :disabled="i === 0" @click="move(p.id, -1)" />
        <UiIconButton icon="i-carbon-chevron-down" label="Later" size="xs" :disabled="i === netRoutes.profiles.length - 1" @click="move(p.id, 1)" />
      </div>
      <div class="flex flex-1 flex-col gap-0.5 min-w-0">
        <div class="flex gap-2 min-w-0 items-center">
          <input
            :value="p.name"
            class="text-[12.5px] text-fg font-medium px-1 py-0.5 rounded bg-transparent min-w-0 w-40 focus:outline-none hover:bg-fg/5 focus:ring-1 focus:ring-accent/60"
            :aria-label="`Name of ${p.name}`"
            @change="setProfile(p.id, { name: ($event.target as HTMLInputElement).value.trim() || p.name })"
          >
          <UiBadge size="xs">
            {{ rowOf(p.id)?.protocolLabel ?? p.protocol.toUpperCase() }}
          </UiBadge>
          <UiBadge v-if="rowOf(p.id)?.bestFor.length" size="xs" tone="accent">
            In use
          </UiBadge>
        </div>
        <span v-if="p.kind === 'http'" class="text-[11.5px] text-fg-faint font-mono truncate">{{ rowOf(p.id)?.address ?? p.url?.replace(/\/\/([^:/@]*):[^@/]*@/, '//$1:•••@') }}</span>
        <span v-if="androidWhy(p)" class="text-[11.5px] text-warn">{{ androidWhy(p) }}</span>
        <span v-else-if="rowOf(p.id) && !rowOf(p.id)!.available && p.enabled" class="text-[11.5px] text-warn">{{ rowOf(p.id)!.why }}</span>
        <span v-else-if="rowOf(p.id)?.test" class="text-[11.5px]" :class="rowOf(p.id)!.test!.ok ? 'text-fg-muted' : 'text-danger'">
          {{ rowOf(p.id)!.test!.ok ? `${ms(rowOf(p.id)!.test!.latencyMs)} · ${speed(rowOf(p.id)!.test!.speedBps)} · tested ${ago(rowOf(p.id)!.test!.testedAt)}` : (rowOf(p.id)!.test!.error ?? 'Did not get through') }}
        </span>
      </div>
      <UiIconButton v-if="!android" icon="i-carbon-meter" label="Test this way" size="xs" :disabled="!!testingOne || !rowOf(p.id)?.available || !p.enabled" @click="test(p.id)" />
      <UiIconButton icon="i-carbon-trash-can" label="Remove" size="xs" @click="remove(p.id)" />
      <UiSwitch :model-value="p.enabled" size="sm" :aria-label="p.name" @update:model-value="setProfile(p.id, { enabled: $event })" />
    </div>

    <!-- Empty slots -->
    <div v-for="n in slots" :key="`slot-${n}`" class="pt-2 border-t border-edge flex gap-2 items-center">
      <span class="text-[12px] text-fg-faint shrink-0 w-16">Proxy {{ netRoutes.profiles.length + n }}</span>
      <UiInput v-model="slotDrafts[n - 1]" class="flex-1" placeholder="http://127.0.0.1:8080, socks5://…, vless://…" mono clearable @enter="addSlot(n - 1)" />
      <UiButton size="sm" :disabled="!slotDrafts[n - 1]?.trim() || adding" @click="addSlot(n - 1)">
        Add
      </UiButton>
    </div>

    <!-- Paste many -->
    <div class="pt-2 border-t border-edge flex flex-col gap-1.5">
      <span class="text-[12px] text-fg-muted">Add several at once</span>
      <textarea
        v-model="pasted"
        aria-label="Add several at once"
        rows="3"
        spellcheck="false"
        class="text-[12px] text-fg font-mono px-2.5 py-2 rounded-[var(--radius-md)] bg-surface-900 w-full resize-y ring-1 ring-edge transition-shadow placeholder:text-fg-faint focus:outline-none focus:ring-accent/60"
        :placeholder="android ? 'Proxy addresses or share links, one per line' : 'Share links one per line, a subscription address, or sing-box JSON'"
        data-testid="routes-paste"
      />
      <div>
        <UiButton size="sm" icon="i-carbon-add" :loading="adding" :disabled="!pasted.trim()" @click="addPasted">
          Add profiles
        </UiButton>
      </div>
    </div>

    <ul v-if="addErrors.length" class="text-[12px] text-danger flex flex-col gap-0.5">
      <li v-for="(e, i) in addErrors" :key="i" class="flex gap-1.5 items-start">
        <span class="i-carbon-warning-alt text-[14px] mt-px shrink-0" />{{ e }}
      </li>
    </ul>
    <p v-if="netRoutesError" class="text-[12px] text-danger flex gap-1.5 items-start">
      <span class="i-carbon-warning-alt text-[14px] mt-px shrink-0" />{{ netRoutesError }}
    </p>

    <!-- sing-box and Xray -->
    <template v-for="e in android ? [] : engines" :key="e.id">
      <div class="p-3 rounded-[var(--radius-md)] bg-fg/4 flex gap-3 items-center" :data-testid="`routes-${e.id}`">
        <span :class="e.icon" class="text-[18px] text-fg-muted shrink-0" />
        <div class="flex flex-1 flex-col gap-0.5 min-w-0">
          <span class="text-[12.5px] text-fg font-medium">{{ e.label }}</span>
          <span class="text-[11.5px]" :class="e.state!.error || engineError(e.id) ? 'text-warn' : 'text-fg-muted'">
            {{ engineError(e.id) ?? e.state!.error ?? (e.state!.status?.running ? `Running${e.state!.status.version ? `, ${e.state!.status.version}` : ''}` : 'Starting…') }}
          </span>
        </div>
        <UiButton
          v-if="e.state!.supported && !e.state!.status?.installed"
          size="sm"
          variant="primary"
          icon="i-carbon-download"
          :loading="installing === e.id"
          :disabled="!!installing && installing !== e.id"
          @click="getEngine(e)"
        >
          Get {{ e.label }}
        </UiButton>
      </div>
      <p v-if="!e.state!.status?.installed" class="text-[12px] text-fg-faint">
        {{ e.about }}
      </p>
    </template>
  </div>

  <!-- Android: the forum's way -->
  <div v-if="android" class="p-4 card flex flex-col gap-2">
    <span class="text-[13px] text-fg font-medium">EroScripts</span>
    <span class="hint">
      In the Android app the ways above are used for the EroScripts browser. Speed tests, sing-box and the
      other sites need the desktop app.
    </span>
    <span class="text-[12.5px] text-fg-muted">
      Uses now: <span class="text-fg">{{ androidState?.route === 'default' ? 'the proxy above' : androidState?.route ? (androidState.routes.find(r => r.id === androidState!.route)?.label ?? androidState.route) : 'none yet' }}</span>
    </span>
  </div>

  <!-- Speed, and who uses which way -->
  <div v-else class="p-4 card flex flex-col gap-3" data-testid="net-speed">
    <div class="flex gap-3 items-start justify-between">
      <div class="flex flex-col gap-1">
        <span class="text-[13px] text-fg font-medium">Speed</span>
        <span class="hint">
          Each way's time to a first byte, from a neutral host and from each site, and how fast a few MB come
          down from Cloudflare's speed test. Sites prefer the fastest way that works for them. It also runs in
          the background, at most every half hour while playhound is in use.
        </span>
      </div>
      <UiButton size="sm" icon="i-carbon-meter" :loading="testingOne === 'all' || (!!state?.testing && !testingOne)" :disabled="!!testingOne || !speedRows.length" @click="test()">
        Test speed
      </UiButton>
    </div>
    <p v-if="!state" class="text-[12px] text-fg-faint flex gap-1.5 items-start">
      <span class="i-carbon-information text-[14px] mt-px shrink-0" />
      The local proxy is not running, so there is nothing to test. It runs with the desktop app, start.bat or pnpm dev:proxy.
    </p>
    <p v-if="testError" class="text-[12px] text-danger">
      {{ testError }}
    </p>
    <div v-if="state && speedRows.length" class="overflow-x-auto">
      <table class="text-[12px] w-full" data-testid="routes-speed-table">
        <thead>
          <tr class="text-[10.5px] text-fg-faint tracking-[0.06em] text-left uppercase">
            <th class="font-semibold py-1 pr-3">
              Way
            </th>
            <th class="font-semibold py-1 pr-3">
              Protocol
            </th>
            <th class="font-semibold py-1 pr-3 text-right">
              Latency
            </th>
            <th class="font-semibold py-1 pr-3 text-right">
              Speed
            </th>
            <th class="font-semibold py-1 pr-3">
              Tested
            </th>
            <th class="font-semibold py-1">
              Used for
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in speedRows" :key="r.id" class="border-t border-edge">
            <td class="text-fg py-1.5 pr-3">
              {{ r.label }}
            </td>
            <td class="text-fg-muted py-1.5 pr-3">
              {{ r.protocolLabel }}
            </td>
            <td class="num py-1.5 pr-3 text-right" :class="r.test && !r.test.ok ? 'text-danger' : 'text-fg-muted'">
              {{ r.test ? (r.test.ok ? ms(r.test.latencyMs) : 'failed') : '–' }}
            </td>
            <td class="text-fg-muted num py-1.5 pr-3 text-right">
              {{ speed(r.test?.speedBps) }}
            </td>
            <td class="text-fg-faint py-1.5 pr-3">
              {{ ago(r.test?.testedAt) }}
            </td>
            <td class="text-fg-muted py-1.5">
              {{ r.bestFor.map(providerLabel).join(', ') || '–' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="state" class="flex flex-col gap-1.5" data-testid="routes-providers">
      <span class="text-[12px] text-fg-muted">Each site's way now</span>
      <div class="gap-x-4 gap-y-1 grid grid-cols-[auto_1fr_auto]">
        <template v-for="p in state.providers" :key="p.id">
          <span class="text-[12px] text-fg">{{ p.label }}</span>
          <span class="text-[12px] text-fg-muted truncate">
            {{ p.routeLabel ?? (p.next ? `${routeName(p.next)} first, not used yet` : 'Not used yet') }}
            <span v-if="p.chosenAt" class="text-fg-faint"> · since {{ ago(p.chosenAt) }}</span>
          </span>
          <span class="text-[11.5px] text-fg-faint num text-right">
            {{ p.latencyMs != null ? ms(p.latencyMs) : '' }}{{ p.speedBps != null ? ` · ${speed(p.speedBps)}` : '' }}
          </span>
        </template>
      </div>
    </div>
  </div>
</template>
