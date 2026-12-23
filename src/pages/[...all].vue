<script setup lang="ts">
import { useRouter } from 'vue-router'
import UiButton from '~/components/ui/UiButton.vue'
import UiEmpty from '~/components/ui/UiEmpty.vue'

/** Any address that is not a page of the app (the web build, with a wrong or old link). */
const router = useRouter()
</script>

<template>
  <main class="text-fg bg-surface-950 center h-full w-full">
    <UiEmpty
      icon="i-carbon-compass"
      title="Nothing at this address"
      description="The link may be old or mistyped. playhound itself is one click away."
      size="lg"
    >
      <UiButton variant="primary" icon="i-carbon-arrow-left" @click="router.replace('/')">
        Open playhound
      </UiButton>
    </UiEmpty>
  </main>
</template>
