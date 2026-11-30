<script setup lang="ts">
import { computed } from 'vue'

/**
 * The like count of a post, which likes (or unlikes) it when pressed. The slot is the count as
 * shown. `nested` is for a place inside another button, where a second button would be invalid:
 * it draws a span with the button role instead.
 */
const props = defineProps<{
  liked: boolean
  count: number
  /** Why liking is not possible now (signed out, your own post), or null. */
  blocked: string | null
  nested?: boolean
}>()
const emit = defineEmits<{ like: [] }>()

const action = computed(() => (props.liked ? 'Unlike' : 'Like'))
const label = computed(() => `${action.value}, ${props.count} ${props.count === 1 ? 'like' : 'likes'}`)
const tip = computed(() => props.blocked ?? (props.liked ? 'Liked · click to unlike' : 'Like'))

/** A span has no Enter or Space behaviour of its own. */
function onKey(e: KeyboardEvent) {
  if (!props.nested || (e.key !== 'Enter' && e.key !== ' '))
    return
  e.stopPropagation()
  e.preventDefault()
  emit('like')
}
</script>

<template>
  <component
    :is="nested ? 'span' : 'button'"
    v-tip="tip"
    :type="nested ? undefined : 'button'"
    :role="nested ? 'button' : undefined"
    :tabindex="nested ? 0 : undefined"
    :aria-label="label"
    :aria-pressed="liked"
    :aria-disabled="!!blocked"
    class="focusable flex gap-1 items-center hover:text-fg aria-disabled:opacity-60"
    @click.stop="emit('like')"
    @keydown="onKey"
  >
    <span :class="liked ? 'i-carbon-favorite-filled text-danger' : 'i-carbon-favorite'" /><slot />
  </component>
</template>
