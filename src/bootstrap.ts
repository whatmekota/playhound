import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { routes } from 'vue-router/auto-routes'
import App from './App.vue'
import { vTip } from './directives/tip'
import { devPhoneLayout } from './lib/android/detect'
import { pinPage } from './lib/android/pinPage'
import { isAndroidApp } from './lib/platform'

export function mount() {
  // Development: the phone layout in a desktop browser (?phone), styled the same.
  // Its page errors are kept the same way too, to reproduce what a phone reports.
  if (devPhoneLayout) {
    document.documentElement.classList.add('ph-android')
    void import('./lib/android/crashReport').then(m => m.installErrorLog())
    // Where the page sits, for the same report: a page that shifts on a tester's phone.
    void import('./lib/android/layoutLog').then(m => m.startLayoutLog())
  }
  if (isAndroidApp) {
    // Phone styles (styles/android.css) key off this, from the first paint.
    document.documentElement.classList.add('ph-android')
    // The page's errors, kept for a crash report (Settings → Android app).
    void import('./lib/android/crashReport').then(m => m.installErrorLog())
    // The media server streams library files; start it before the library
    // folders come back, so the first thumbnails need not wait for it.
    void import('./lib/android/folders')
      .then(m => m.ensureMediaServer())
      .catch(err => console.error('[android] media server', err))
  }
  // There the page itself never scrolls, only panels in it.
  if (devPhoneLayout || isAndroidApp)
    pinPage()

  const app = createApp(App)
  const router = createRouter({
    routes,
    history: createWebHistory(import.meta.env.BASE_URL),
  })

  app.use(createPinia())
  app.use(router)
  app.directive('tip', vTip)
  app.mount('#app')
}
