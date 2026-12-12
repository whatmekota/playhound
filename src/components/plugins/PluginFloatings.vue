<script setup lang="ts">
import PluginFloating from '~/components/plugins/PluginFloating.vue'
import { pluginFloatingId } from '~/lib/views'
import { usePluginStore } from '~/stores/pluginStore'
import { useUiStore } from '~/stores/uiStore'

/**
 * Every plugin's floating window that is open (API 15): the plugin is on, has
 * registered one, and the user (or the plugin) opened it. One left open at
 * the last reload comes back once its plugin has started and registered it.
 */
const store = usePluginStore()
const ui = useUiStore()

// A plugin that registers a new window gets it mounted afresh, not the old one's element with new props.
const keys = new WeakMap<object, number>()
let seq = 0
function keyOf(o: object): number {
  let k = keys.get(o)
  if (k === undefined) {
    k = ++seq
    keys.set(o, k)
  }
  return k
}
</script>

<template>
  <template v-for="p in store.floatings" :key="p.manifest.id">
    <PluginFloating
      v-if="ui.isFloatingOpen(pluginFloatingId(p.manifest.id))"
      :key="keyOf(p.floating!)"
      :def="p.floating!"
      :plugin-id="p.manifest.id"
      :name="p.manifest.name"
    />
  </template>
</template>
