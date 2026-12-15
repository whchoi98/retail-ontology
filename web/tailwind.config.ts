import type { Config } from 'tailwindcss';

/*
  Design tokens. The chrome is one graphite ramp (`ink`), one accent and three
  status colours; hue belongs to the graph and the maps (lib/ontology-meta.ts,
  components/map). `colors` replaces the Tailwind palette on purpose: a class
  like `text-emerald-400` compiles to nothing, and tests/test_web_design_tokens.py
  fails on it.

    surfaces  ink-975 sidebar, canvas · ink-950 page · ink-900 card · ink-800 raised
    hairline  ink-700 (hover: ink-600)
    text      ink-100 primary · ink-400 secondary · ink-500 muted
    accent    selection, links, focus ring — never a surface or a button fill
    status    ok / warn / bad — only where the colour carries a state

  The same values are CSS variables in app/globals.css for the component classes.
*/
const config: Config = {
  content: [
    './app/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
    './lib/**/*.{ts,tsx}',
  ],
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      white: '#ffffff',
      black: '#000000',
      ink: {
        50: '#f5f5f6',
        100: '#ededed',
        200: '#dadadd',
        300: '#bcbcc1',
        400: '#a1a1a6',
        500: '#85858b',
        600: '#3a3a3e',
        700: '#2b2b2e',
        800: '#232325',
        900: '#19191b',
        950: '#141415',
        975: '#0f0f10',
      },
      accent: {
        100: '#dbe7fb',
        200: '#bcd3f7',
        300: '#95b9f1',
        400: '#6c9ce8',
        500: '#4a80dc',
        600: '#3567c2',
        700: '#2a52a0',
      },
      ok: '#4cc38a',
      warn: '#e0a53a',
      bad: '#f0676a',
    },
    extend: {
      fontFamily: {
        sans: ['var(--font-ui)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-code)', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        // 11px — the smallest step: ids, counts and meta.
        '2xs': ['0.6875rem', { lineHeight: '1rem' }],
      },
      // Radius by role: sm tag · md control · lg card · xl panel.
      borderRadius: {
        sm: '0.25rem',
        md: '0.5rem',
        lg: '0.75rem',
        xl: '1rem',
      },
      // A bare `border` is the hairline.
      borderColor: {
        DEFAULT: '#2b2b2e',
      },
      // One easing curve; `transition-colors` etc. pick these up.
      transitionDuration: {
        DEFAULT: '150ms',
      },
      transitionTimingFunction: {
        DEFAULT: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      keyframes: {
        pulse_soft: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.5' },
        },
      },
      animation: {
        // Only for something that is live right now (a stream in progress).
        'pulse-soft': 'pulse_soft 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
    },
  },
  plugins: [],
};

export default config;
