<script setup lang="ts">
import type { SetupActions, SetupRow } from '~/composables/useMediaSetups'
import { computed, nextTick, ref } from 'vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiInput from '~/components/ui/UiInput.vue'
import { ago } from '~/plugins/storeMeta'

/**
 * Saved media walls or slideshows: save this one under a name, and load,
 * rename, save over or delete the ones kept. Drawn inside the view's own
 * settings sheet (not teleported), so it works in the slideshow's fullscreen.
 * The buttons stay visible rather than showing on hover: a phone has none.
 */
const props = defineProps<{ actions: SetupActions }>()

const name = ref('')
const editing = ref<string | null>(null)
const draft = ref('')
const renameInput = ref<InstanceType<typeof UiInput>[] | null>(null)

const placeholder = computed(() => `${props.actions.noun === 'wall' ? 'Wall' : 'Slideshow'} ${props.actions.rows.value.length + 1}`)

function save() {
  props.actions.save(name.value.trim() || placeholder.value)
  name.value = ''
}

function startRename(row: SetupRow) {
  editing.value = row.id
  draft.value = row.name
  void nextTick(() => {
    renameInput.value?.[0]?.focus()
    renameInput.value?.[0]?.select()
  })
}

function commit() {
  if (editing.value)
    props.actions.rename(editing.value, draft.value)
  editing.value = null
}

function meta(row: SetupRow) {
  const parts = [`${row.count} ${props.actions.unit}${row.count === 1 ? '' : 's'}`, ago(row.savedAt)]
  return parts.join(' · ')
}
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <div class="flex gap-1.5 items-center">
      <UiInput
        v-model="name"
        class="flex-1"
        icon="i-carbon-bookmark"
        :placeholder="placeholder"
        :disabled="!actions.canSave.value"
        @enter="actions.canSave.value && save()"
      />
      <UiButton size="sm" icon="i-carbon-save" :disabled="!actions.canSave.value" @click="save">
        Save
      </UiButton>
    </div>
    <p v-if="!actions.rows.value.length" class="hint">
      Save this {{ actions.noun }} to come back to it later. Videos from your library and YouTube are kept for good; files from your disk only until playhound closes.
    </p>
    <TransitionGroup v-else tag="ul" name="t-list" class="flex flex-col gap-0.5 relative">
      <li
        v-for="row in actions.rows.value"
        :key="row.id"
        class="pl-2 pr-1 rounded-[var(--radius-sm)] flex gap-1.5 min-h-10 items-center hover:bg-fg/6"
      >
        <div v-if="editing === row.id" class="flex-1 min-w-0" @focusout="commit">
          <UiInput ref="renameInput" v-model="draft" @enter="commit" @escape="editing = null" />
        </div>
        <button
          v-else
          type="button"
          class="py-1 text-left focusable rounded-[var(--radius-xs)] flex-1 min-w-0"
          :aria-label="`Load ${row.name}`"
          @click="actions.load(row.id)"
        >
          <span class="text-[12.5px] text-fg block truncate">{{ row.name }}</span>
          <span class="text-[11px] text-fg-faint num flex gap-1 items-center">
            {{ meta(row) }}
            <span v-if="row.disk" v-tip="'Files from your disk only stay until playhound closes'" class="flex gap-0.5 items-center">
              · <span class="i-carbon-document text-[10px]" />{{ row.disk }}
            </span>
          </span>
        </button>
        <UiButton size="xs" variant="subtle" @click="actions.load(row.id)">
          Load
        </UiButton>
        <UiIconButton icon="i-carbon-edit" label="Rename" size="xs" tip="left" @click="startRename(row)" />
        <UiIconButton
          icon="i-carbon-save"
          :label="`Save this ${actions.noun} over it`"
          size="xs"
          tip="left"
          :disabled="!actions.canSave.value"
          @click="actions.overwrite(row.id)"
        />
        <UiIconButton icon="i-carbon-trash-can" label="Delete" size="xs" tip="left" class="hover:!text-danger" @click="actions.remove(row.id)" />
      </li>
    </TransitionGroup>
  </div>
</template>
