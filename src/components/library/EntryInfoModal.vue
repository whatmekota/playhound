<script setup lang="ts">
import type { VideoMeta } from '~/lib/idb'
import type { ScriptProfile } from '~/lib/scriptIntensity'
import type { ThreadRef } from '~/lib/threadThanks'
import type { VideoEntry } from '~/stores/libraryStore'
import { computed, ref, shallowRef, watch } from 'vue'
import ThanksButtons from '~/components/thanks/ThanksButtons.vue'
import UiBadge from '~/components/ui/UiBadge.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import UiModal from '~/components/ui/UiModal.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import UiStat from '~/components/ui/UiStat.vue'
import { eroScriptsBrowserHere, openInEroScripts } from '~/composables/useEroScriptsLink'
import { toast } from '~/composables/useToast'
import { formatDate, formatSize, scriptBadge } from '~/lib/entryInfo'
import { topicOfUrl } from '~/lib/eroscripts'
import { parseFunscriptContent } from '~/lib/funscriptParser'
import { videoMetaDb } from '~/lib/idb'
import { scriptProfile, speedUnits } from '~/lib/scriptIntensity'
import { autoTags, normalizeTags, splitTagInput } from '~/lib/tags'
import { threadOfUrl } from '~/lib/threadThanks'
import { autoThumb, canPickFrame, pickThumbImage, retakeThumb, thumbIsPicked } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import IntensityMeter from './IntensityMeter.vue'
import SpeedSparkline from './SpeedSparkline.vue'
import TagPill from './TagPill.vue'
import ThumbPicker from './ThumbPicker.vue'
import { useLibraryTags } from './useLibraryTags'
import { useScriptSummaries } from './useScriptSummaries'

/** Info & tags for one video: facts, a script profile, and the editable metadata. */
const entry = defineModel<VideoEntry | null>({ default: null })

const scripts = useScriptSummaries()
const tagView = useLibraryTags()

const draft = ref<VideoMeta | null>(null)
const tagInput = ref('')

/** Choosing a preview frame (ThumbPicker, in place of the picture). */
const choosing = ref(false)
const retaking = ref(false)
/** The preview was picked by hand: it can go back to the automatic one. */
const picked = ref(false)
const imageEl = ref<HTMLInputElement | null>(null)

const open = computed({
  get: () => !!entry.value && !!draft.value,
  set: (v) => {
    if (!v)
      close()
  },
})

function close() {
  entry.value = null
  draft.value = null
}

/**
 * The thread the saved source link points to, for its like and Say thanks.
 * The link as the dialog opened with it, not as it is being typed: each digit
 * of a half-typed one would be another thread to read.
 */
const savedThread = shallowRef<ThreadRef | null>(null)
const thanksThread = computed(() => (savedThread.value && threadOfUrl(draft.value?.url)?.id === savedThread.value.id ? savedThread.value : null))

/** The source link is an EroScripts post that playhound's own browser can open. */
const forumPost = computed(() => eroScriptsBrowserHere && !!draft.value?.url && !!topicOfUrl(draft.value.url))
/** Open the source post in the EroScripts view; what's typed here is saved first, as Save would. */
function openSourceHere() {
  const url = draft.value?.url ?? ''
  void save()
  openInEroScripts(url)
}

// ─── Script profile ───────────────────────────────────────────────────────
// Worked out fresh from the file: one script parses in a few milliseconds,
// and the stroke count and busiest stretch are not in the cached summary.
const profile = shallowRef<ScriptProfile | null>(null)
const profiling = ref(false)

watch(entry, async (e) => {
  draft.value = null
  profile.value = null
  profiling.value = false
  choosing.value = false
  picked.value = false
  if (!e)
    return
  void thumbIsPicked(e).then(p => entry.value === e && (picked.value = p))
  let stored: VideoMeta = {}
  try {
    stored = await videoMetaDb.get(e.name) ?? {}
  }
  catch {}
  if (entry.value !== e)
    return
  const d: VideoMeta = { ...(e.scriptMeta ?? {}), ...stored }
  d.tags = normalizeTags(d.tags)
  tagInput.value = ''
  savedThread.value = threadOfUrl(d.url)
  draft.value = d
  void loadProfile(e)
})

async function loadProfile(e: VideoEntry) {
  const match = e.scriptMatches.find(m => !m.isAlt) ?? e.scriptMatches[0]
  if (!match)
    return
  profiling.value = true
  try {
    const parsed = parseFunscriptContent(await match.file.text(), match.file.name, e.name)
    const axis = parsed.axes.find(a => a.channel === 'L0') ?? parsed.axes[0]
    if (entry.value !== e || !axis || axis.actions.length < 4)
      return
    const p = scriptProfile(axis.actions)
    profile.value = p
    // Same numbers the director would work out, so the card's marker can have them now.
    if (!scripts.summaryOf(e))
      scripts.remember(e, { meanSpeed: p.meanSpeed, peakSpeed: p.peakSpeed, meanSpm: p.meanSpm, durationMs: p.durationMs, actionCount: axis.actions.length })
  }
  catch {}
  finally {
    if (entry.value === e)
      profiling.value = false
  }
}

const busiest = computed(() => {
  const b = profile.value?.busiest
  if (!b)
    return null
  const secs = (b.endMs - b.startMs) / 1000
  return {
    length: secs >= 60 ? formatTime(secs) : `${Math.round(secs)} s`,
    at: formatTime(b.startMs / 1000),
    speed: speedUnits(b.speed),
  }
})

// ─── Preview picture ──────────────────────────────────────────────────────
async function retake() {
  const e = entry.value
  if (!e || retaking.value)
    return
  retaking.value = true
  try {
    if (await retakeThumb(e))
      picked.value = true
    else
      toast.error('Could not take a new preview', { detail: e.basename })
  }
  finally {
    retaking.value = false
  }
}

function onPicked() {
  choosing.value = false
  picked.value = true
}

async function backToAuto() {
  const e = entry.value
  if (!e)
    return
  picked.value = false
  retaking.value = true
  try {
    await autoThumb(e)
  }
  finally {
    retaking.value = false
  }
}

/** A sound has no frames: its preview can be a picture from a file instead of its cover or script tile. */
async function onImage(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const e = entry.value
  if (!file || !e)
    return
  if (await pickThumbImage(e, file)) {
    picked.value = true
    toast.success('Preview set', { detail: file.name, icon: 'i-carbon-image', key: 'thumb' })
  }
  else {
    toast.error('Could not read that picture', { detail: file.name })
  }
}

// ─── Tags ─────────────────────────────────────────────────────────────────
function addTag() {
  if (!draft.value)
    return
  for (const t of splitTagInput(tagInput.value)) {
    if (!draft.value.tags!.includes(t))
      draft.value.tags!.push(t)
  }
  tagInput.value = ''
}

function onTagKey(e: KeyboardEvent) {
  if (e.key === ',' || e.key === 'Enter') {
    e.preventDefault()
    addTag()
  }
  else if (e.key === 'Backspace' && !tagInput.value && draft.value?.tags?.length) {
    draft.value.tags.pop()
  }
}

/** Tags used elsewhere in the library, for the autocomplete. */
const allTags = computed(() => entry.value ? tagView.manualNames.value.filter(t => !draft.value?.tags?.includes(t)) : [])

/** Worked out from the video, so shown but not editable; the ones also given by hand are left out. */
const derived = computed(() => {
  const e = entry.value
  if (!e || !tagView.showAuto.value)
    return []
  return autoTags(e, scripts.summaryOf(e)).filter(t => !draft.value?.tags?.includes(t))
})

async function save() {
  const e = entry.value
  if (!e || !draft.value)
    return
  addTag()
  const clean: VideoMeta = JSON.parse(JSON.stringify(draft.value))
  clean.tags = normalizeTags(clean.tags)
  clean.artist = clean.artist?.replace(/\s+/g, ' ').trim()
  if (!clean.artist)
    delete clean.artist
  try {
    // Script tweaks and the take choice live in the same record but are not
    // edited here: keep whatever they are now, not what they were when the
    // dialog opened (the Scripts panel may have changed them meanwhile).
    const now = await videoMetaDb.get(e.name).catch(() => undefined)
    for (const k of ['scriptTweaks', 'mainTake', 'takeNames'] as const) {
      if (now?.[k] !== undefined)
        (clean as Record<string, unknown>)[k] = now[k]
      else
        delete clean[k]
    }
    await videoMetaDb.set(e.name, clean)
    e.userMeta = clean
    toast.success('Info saved', { detail: e.basename, key: 'meta' })
    close()
  }
  catch {
    toast.error('Could not save info')
  }
}

const listId = `ph-tags-${Math.random().toString(36).slice(2, 8)}`
</script>

<template>
  <UiModal v-model:open="open" title="Info & tags" icon="i-carbon-tag-edit" width="520px" :subtitle="entry?.basename">
    <div v-if="entry && draft" class="flex flex-col gap-4">
      <!-- Read-only facts -->
      <ThumbPicker v-if="choosing" :entry="entry" @done="onPicked" @cancel="choosing = false" />
      <div v-else class="flex flex-col gap-2">
        <div class="flex gap-3">
          <div class="rounded-[var(--radius-md)] bg-surface-800 shrink-0 h-[90px] w-40 relative overflow-hidden">
            <img v-if="entry.thumbnailUrl" :src="entry.thumbnailUrl" class="h-full w-full object-cover" alt="">
            <div v-if="retaking" class="bg-black/45 center inset-0 absolute">
              <UiSpinner :size="16" />
            </div>
          </div>
          <dl class="text-[12px] gap-x-3 gap-y-1 grid grid-cols-[auto_1fr] min-w-0">
            <dt class="text-fg-faint">
              Length
            </dt>
            <dd class="num">
              {{ formatTime(entry.duration, '—') }}
            </dd>
            <template v-if="entry.remote">
              <dt class="text-fg-faint">
                From
              </dt>
              <dd class="truncate">
                {{ entry.remote.label }}, added by a plugin
              </dd>
            </template>
            <template v-else>
              <dt class="text-fg-faint">
                Size
              </dt>
              <dd class="num">
                {{ formatSize(entry.file.size) }}
              </dd>
              <dt class="text-fg-faint">
                Modified
              </dt>
              <dd>{{ formatDate(entry.file.lastModified) }}</dd>
            </template>
            <dt class="text-fg-faint">
              Script
            </dt>
            <dd class="truncate">
              {{ scriptBadge(entry).long }}<template v-if="entry.channels?.length">
                · <span class="num">{{ entry.channels.join(' ') }}</span>
              </template>
            </dd>
          </dl>
        </div>
        <!-- The preview: another moment, one picked by hand, or a picture from a file for a sound -->
        <div v-if="!entry.remote" class="flex flex-wrap gap-2 items-center">
          <template v-if="canPickFrame(entry)">
            <UiButton v-tip="'A new preview from another moment'" size="xs" icon="i-carbon-renew" :disabled="retaking" @click="retake">
              Retake
            </UiButton>
            <UiButton v-tip="'Pick the moment yourself'" size="xs" icon="i-carbon-image-search" :disabled="retaking" @click="choosing = true">
              Choose…
            </UiButton>
          </template>
          <template v-else>
            <UiButton size="xs" icon="i-carbon-image" :disabled="retaking" @click="imageEl?.click()">
              Picture from a file…
            </UiButton>
            <input ref="imageEl" type="file" accept="image/*" class="hidden" @change="onImage">
          </template>
          <UiButton v-if="picked" variant="ghost" size="xs" icon="i-carbon-reset" :disabled="retaking" @click="backToAuto">
            Back to automatic
          </UiButton>
        </div>
      </div>
      <div v-if="entry.scriptMatches.length" class="px-3 py-2 well flex flex-col gap-1">
        <div v-for="m in entry.scriptMatches" :key="m.file.name" class="text-[12px] flex gap-2 items-center">
          <span class="i-carbon-document text-fg-faint shrink-0" />
          <span class="text-fg-muted flex-1 truncate">{{ m.file.name }}</span>
          <UiBadge v-if="m.isAlt" size="xs" tone="info">
            alt · {{ m.altName }}
          </UiBadge>
        </div>
      </div>
      <div v-if="entry.subtitles?.length" class="px-3 py-2 well flex flex-col gap-1">
        <div v-for="s in entry.subtitles" :key="s.file.name" class="text-[12px] flex gap-2 items-center">
          <span class="i-carbon-closed-caption text-fg-faint shrink-0" />
          <span class="text-fg-muted flex-1 truncate">{{ s.file.name }}</span>
          <UiBadge v-if="s.name.lang" size="xs">
            {{ s.label }}
          </UiBadge>
        </div>
      </div>

      <!-- Script profile -->
      <Transition name="t-fade" mode="out-in">
        <div v-if="profile" class="px-3 pb-2.5 pt-2 well flex flex-col gap-2.5">
          <div class="flex gap-2 items-center">
            <span class="eyebrow">Script profile</span>
            <span class="flex-1" />
            <IntensityMeter :summary="profile" label />
          </div>
          <SpeedSparkline :curve="profile.curve" :duration-ms="profile.durationMs" :busiest="profile.busiest" />
          <div class="gap-3 grid grid-cols-4">
            <UiStat size="sm" label="Avg speed" :value="speedUnits(profile.meanSpeed)" unit="u/s" hint="Mean speed over the whole script, in funscript units per second" />
            <UiStat size="sm" label="Peak" :value="speedUnits(profile.peakSpeed)" unit="u/s" hint="Fastest three-second stretch" />
            <UiStat size="sm" label="Strokes" :value="profile.strokes.toLocaleString()" :hint="`About ${Math.round(profile.meanSpm)} a minute while moving`" />
            <UiStat
              size="sm"
              label="Busiest run"
              :value="busiest?.length ?? '—'"
              :hint="busiest ? `From ${busiest.at}, averaging ${busiest.speed} u/s (shaded above)` : 'No sustained busy section'"
            />
          </div>
        </div>
        <div v-else-if="profiling" class="text-[12px] text-fg-faint px-3 py-2.5 well flex gap-2 items-center">
          <UiSpinner :size="12" /> Reading the script…
        </div>
      </Transition>

      <div class="divider-y" />

      <div class="gap-3 grid grid-cols-2">
        <UiInput v-model="draft.artist" label="Video by" placeholder="Who made the video" />
        <UiInput v-model="draft.creator" label="Script by" placeholder="Who made the script" />
        <UiInput v-model="draft.date" label="Date" placeholder="2024-10-05" />
        <div class="flex flex-col gap-1">
          <span class="label">Rating</span>
          <div class="flex gap-0.5 h-7 items-center">
            <button
              v-for="n in 5"
              :key="n"
              type="button"
              class="text-[20px] focusable rounded center pressable"
              :class="(draft.rating ?? 0) >= n ? 'text-warn' : 'text-fg-faint hover:text-fg-muted'"
              :aria-label="`${n} star${n === 1 ? '' : 's'}`"
              @click="draft.rating = draft.rating === n ? 0 : n"
            >
              <span :class="(draft.rating ?? 0) >= n ? 'i-carbon-star-filled' : 'i-carbon-star'" />
            </button>
          </div>
        </div>
        <UiInput v-model="draft.url" label="Source URL" placeholder="https://…" class="col-span-2">
          <template #suffix>
            <button
              v-if="forumPost"
              v-tip="'Open in playhound’s EroScripts browser'"
              type="button"
              aria-label="Open in playhound’s EroScripts browser"
              class="text-fg-faint mr-0.5 rounded center h-5 w-5 hover:text-fg"
              @click="openSourceHere"
            >
              <span class="i-carbon-cloud-download text-[13px]" />
            </button>
            <a
              v-if="draft.url"
              v-tip="'Open link'"
              :href="draft.url"
              target="_blank"
              rel="noopener noreferrer"
              class="text-fg-faint mr-1.5 rounded center h-5 w-5 hover:text-fg"
            ><span class="i-carbon-launch text-[13px]" /></a>
          </template>
        </UiInput>
        <div v-if="thanksThread" class="flex flex-wrap gap-x-2 gap-y-1 col-span-2 items-center -mt-1.5">
          <span class="hint">Liked the script?</span>
          <ThanksButtons :thread="thanksThread" :creator="draft.creator?.trim() || null" :more="false" />
        </div>
      </div>

      <div class="flex flex-col gap-1">
        <span class="label">Tags</span>
        <div class="p-1.5 border border-edge-strong rounded-[var(--radius-sm)] bg-surface-900 flex flex-wrap gap-1 min-h-8 transition-[border-color,box-shadow] items-center focus-within:border-accent/70 focus-within:ring-3 focus-within:ring-accent-soft">
          <TransitionGroup name="t-pop">
            <TagPill v-for="tag in draft.tags" :key="tag" :tag="tag" removable @remove="draft.tags = draft.tags!.filter(t => t !== tag)" />
          </TransitionGroup>
          <input
            v-model="tagInput"
            :list="listId"
            class="text-[12.5px] text-fg px-1 outline-none bg-transparent flex-1 min-w-[120px] placeholder:text-fg-faint"
            placeholder="Add a tag, Enter or comma"
            @keydown="onTagKey"
            @blur="addTag"
          >
          <datalist :id="listId">
            <option v-for="t in allTags" :key="t" :value="t" />
          </datalist>
        </div>
        <div v-if="derived.length" class="flex flex-wrap gap-1 items-center">
          <span class="hint mr-1">Automatic</span>
          <TagPill v-for="t in derived" :key="t" :tag="t" auto />
        </div>
      </div>

      <label class="flex flex-col gap-1">
        <span class="label">Notes</span>
        <textarea
          v-model="draft.notes"
          rows="3"
          class="text-[12.5px] text-fg px-2.5 py-2 outline-none border border-edge-strong rounded-[var(--radius-sm)] bg-surface-900 resize-none transition-[border-color,box-shadow] placeholder:text-fg-faint focus:border-accent/70 focus:ring-3 focus:ring-accent-soft"
          placeholder="Personal notes…"
        />
      </label>
    </div>
    <template #footer>
      <UiButton variant="ghost" @click="close">
        Cancel
      </UiButton>
      <UiButton variant="primary" icon="i-carbon-checkmark" @click="save">
        Save
      </UiButton>
    </template>
  </UiModal>
</template>
