import { readFileSync } from 'node:fs'
import {
  defineConfig,
  presetIcons,
  presetWebFonts,
  presetWind4,
  transformerDirectives,
  transformerVariantGroup,
} from 'unocss'
import { ALL_VIEWS } from './src/lib/views'

/**
 * No attributify preset: nothing here writes utilities as attributes, and its
 * extractor read compiled render code as attribute values. In 2.4.1 that put a
 * bare `{` into a declaration (from `'row-start-1 col-start-1'` in a :class),
 * the browser dropped every rule after it, and the app shipped unstyled.
 * Earlier it had turned SVG `opacity="1"` into `opacity: 0.01`.
 * vite.config.ts checks every emitted stylesheet for this kind of break.
 */

export default defineConfig({
  // Menus, registries and toasts name their icons in plain .ts files. Those go
  // through Vite's transform like any module, so letting the extractor see
  // them is enough; without it each such icon needed a safelist entry or a
  // comment in some .vue file to exist at all.
  content: {
    pipeline: {
      include: [
        /\.(?:vue|[jt]sx|html)(?:$|\?)/,
        /src[\\/].*\.ts(?:$|\?)/,
      ],
    },
  },

  // UnoCSS only extracts classes from files in the transform pipeline
  // (.vue/.jsx/.html), so icons named in a plain .ts registry are dropped
  // unless they are safelisted here.
  safelist: [
    ...ALL_VIEWS.map(v => v.icon),
    // Toast and menu icons are passed around as strings from .ts files.
    'i-carbon-checkmark-filled',
    'i-carbon-warning-filled',
    'i-carbon-error-filled',
    'i-carbon-information-filled',
    'i-carbon-play-filled-alt',
    'i-carbon-list-boxes',
    'i-carbon-list',
    'i-carbon-shuffle',
    'i-carbon-repeat',
    'i-carbon-repeat-one',
    'i-carbon-restart',
    'i-carbon-folder',
    'i-carbon-star',
    'i-carbon-star-filled',
    'i-carbon-bookmark',
    'i-carbon-add',
    'i-carbon-trash-can',
  ],

  // The safelist is computed when this config is evaluated, so a registry edit
  // needs the config to be re-read.
  configDeps: ['src/lib/views.ts'],

  theme: {
    // A bare `transition-*` utility (no duration-N, no ease-*) runs on the
    // motion tokens of src/styles/main.css, so it follows the animation level.
    default: {
      transition: {
        duration: 'var(--dur-fast)',
        timingFunction: 'var(--ease-out)',
      },
    },
    colors: {
      // Bound to the CSS custom properties in src/styles/main.css, so every
      // [data-theme] reskins these utilities without regenerating any CSS.
      surface: {
        50: 'var(--surface-50)',
        100: 'var(--surface-100)',
        200: 'var(--surface-200)',
        600: 'var(--bg-600)',
        700: 'var(--bg-700)',
        800: 'var(--bg-800)',
        850: 'var(--bg-850)',
        900: 'var(--bg-900)',
        950: 'var(--bg-base)',
      },
      accent: {
        DEFAULT: 'var(--accent)',
        300: 'var(--accent-light)',
        400: 'var(--accent-light)',
        500: 'var(--accent)',
        600: 'var(--accent-strong)',
        soft: 'var(--accent-soft)',
        contrast: 'var(--accent-contrast)',
        // Filled controls with text on them (primary button, solid badge).
        fill: 'var(--accent-fill)',
      },
      fg: {
        DEFAULT: 'var(--text)',
        muted: 'var(--text-muted)',
        faint: 'var(--text-faint)',
      },
      edge: {
        DEFAULT: 'var(--border)',
        strong: 'var(--border-strong)',
      },
      ok: 'var(--ok)',
      warn: 'var(--warn)',
      danger: 'var(--danger)',
      info: 'var(--info)',
      // The tint behind a dialog; and what is drawn over the picture, the same in every theme.
      scrim: 'var(--scrim)',
      onvideo: {
        DEFAULT: 'var(--on-video)',
        accent: 'var(--accent-on-video)',
      },
    },
  },

  rules: [
    // duration-200 and friends scale with the animation level (--motion: 1,
    // or 0.6 for "Subtle") like the --dur-* tokens do. Replaces the preset's
    // rule for plain numbers only; duration-[…] still goes to the preset.
    [/^(?:transition-)?duration-(\d+)$/, ([, n]) => {
      const v = `calc(${n}ms * var(--motion, 1))`
      return { '--un-duration': v, 'transition-duration': v }
    }],
    // One of a run of entrances: set --i to the item's index. Capped, so a
    // long list does not keep its last rows waiting.
    ['stagger', { 'animation-delay': 'calc(min(var(--i, 0), 12) * 35ms * var(--motion, 1))' }],
  ],

  shortcuts: [
    // ─── Surfaces ───────────────────────────────────────────────────────────
    // A raised card on the panel background.
    ['card', 'rounded-[var(--radius-lg)] border border-edge bg-surface-850'],
    // Slightly lifted inner well, for grouped controls inside a card.
    ['well', 'rounded-[var(--radius-md)] bg-surface-800/70'],
    // Floating layer: popovers, menus, toasts.
    ['pop', 'rounded-[var(--radius-md)] bg-surface-850 shadow-[var(--shadow-pop)]'],
    // Frosted overlay chrome over video (no blur in the Android app: styles/android.css).
    ['glass', 'bg-[var(--glass)] backdrop-blur-xl backdrop-saturate-150'],
    ['divider-x', 'w-px h-4 bg-edge-strong shrink-0'],
    ['divider-y', 'h-px w-full bg-edge shrink-0'],

    // ─── Typography ─────────────────────────────────────────────────────────
    ['eyebrow', 'text-[10.5px] font-semibold uppercase tracking-[0.08em] text-fg-faint'],
    ['label', 'text-[12px] font-medium text-fg-muted'],
    ['hint', 'text-[11.5px] text-fg-faint leading-snug'],
    ['num', 'font-mono tabular-nums'],
    ['h-view', 'text-[19px] font-semibold tracking-[-0.01em] text-fg'],

    // ─── Interaction ────────────────────────────────────────────────────────
    // The focus ring: full-strength accent with a gap, as an outline so it
    // survives a control that has its own box-shadow. `.focus-ring` in
    // main.css is the same for scoped styles.
    ['focusable', 'outline-none focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-1'],
    ['pressable', 'transition-[transform,background-color,color,box-shadow,opacity,filter] duration-150 active:scale-[0.97]'],
    ['hoverable', 'transition-colors duration-150 hover:bg-fg/6'],
    // An action that shows only while its `group` is hovered or holds the
    // focus. Always shown where nothing hovers (touch, the phone layout): main.css.
    ['reveal', 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'],

    // ─── Animation utilities (keyframes live in main.css) ──────────────────
    ['animate-fade-in', '[animation:ph-fade-in_var(--dur)_var(--ease-out)_both]'],
    ['animate-rise', '[animation:ph-rise_var(--dur-slow)_var(--ease-out)_both]'],
    ['animate-scale-in', '[animation:ph-scale-in_var(--dur)_var(--ease-out)_both]'],
    ['animate-pulse-dot', '[animation:ph-pulse-dot_1.8s_ease-out_infinite]'],

    // ─── Layout helpers ─────────────────────────────────────────────────────
    ['scroll-y', 'min-h-0 overflow-y-auto overscroll-contain'],
    ['center', 'flex items-center justify-center'],
  ],

  presets: [
    presetWind4(),
    presetIcons({
      scale: 1.2,
      warn: true,
      // Logos of the apps playhound connects to, in their own colours.
      collections: {
        brand: {
          intiface: () => readFileSync(new URL('./src/assets/brands/intiface.svg', import.meta.url), 'utf8'),
        },
        // playhound's own glyphs, drawn in currentColor like the carbon set.
        app: {
          kerfus: () => readFileSync(new URL('./src/assets/icons/kerfus.svg', import.meta.url), 'utf8'),
        },
      },
    }),
    presetWebFonts({
      fonts: {
        sans: 'Geist:400,500,600,700,800',
        mono: 'Geist Mono:400,500',
      },
    }),
  ],

  transformers: [
    transformerDirectives(),
    transformerVariantGroup(),
  ],
})
