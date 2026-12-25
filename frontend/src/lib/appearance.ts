import { computed, ref } from 'vue'

/** 'system' follows the OS preference and tracks its changes as they
 *  happen. */
export type ThemeMode = 'light' | 'dark' | 'system'

const KEY = 'relvia.theme'
const appearanceListeners = new Set<() => void>()

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    // storage unavailable — keep the in-memory preference
  }
}

function notifyAppearanceChange(): void {
  for (const listener of appearanceListeners) listener()
}

export function onAppearanceChange(listener: () => void): () => void {
  appearanceListeners.add(listener)
  return () => appearanceListeners.delete(listener)
}

function initial(): ThemeMode {
  const saved = readStorage(KEY)
  if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
  return 'system'
}

const mode = ref<ThemeMode>(initial())

const media =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null

/** Resolves 'system' against the current OS preference. */
export function resolved(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'system') return media?.matches ? 'dark' : 'light'
  return mode
}

function apply(): void {
  // A theme pack owns the dark class and the chrome while it is on;
  // the light/dark/system pick only rules under the default pack.
  const dark = pack.value === 'default' ? resolved(mode.value) === 'dark' : PACKS[pack.value].dark
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', dark)
  }
  writeStorage(KEY, mode.value)
  applyPack()
}

media?.addEventListener('change', () => {
  if (mode.value === 'system') apply()
})

export function useTheme() {
  apply()
  return {
    mode,
    setMode: (next: ThemeMode) => {
      mode.value = next
      apply()
      notifyAppearanceChange()
    },
  }
}

/** Root font-size percentage: Tailwind's rem-based tokens (text and
 *  spacing alike) make this a uniform UI zoom. */
export type UiScale = '80' | '85' | '90' | '95' | '100' | '105' | '110' | '115' | '120' | '125' | '130' | '135' | '140' | '145' | '150'

const SCALE_KEY = 'relvia.uiScale'
/** The zoom's base font size — surfaces that must mirror the scale in
 *  px arithmetic (the schema tree's row geometry) derive from it. */
export const SCALE_BASE_PX = 16
const SCALE_MIN = 80
const SCALE_MAX = 150
const SCALE_STEP = 5

function initialScale(): UiScale {
  const raw = readStorage(SCALE_KEY)
  if (raw === null || raw.trim() === '') return '100'
  const saved = Number(raw)
  if (saved >= SCALE_MIN && saved <= SCALE_MAX && saved % SCALE_STEP === 0) {
    return String(saved) as UiScale
  }
  return '100'
}

const scale = ref<UiScale>(initialScale())

function applyScale(): void {
  if (typeof document !== 'undefined') {
    document.documentElement.style.fontSize = `${(Number(scale.value) / 100) * SCALE_BASE_PX}px`
  }
  writeStorage(SCALE_KEY, scale.value)
}

/** Discrete steps from min to max — a menu commits once per pick. */
const scaleValues: number[] = []
for (let value = SCALE_MIN; value <= SCALE_MAX; value += SCALE_STEP) scaleValues.push(value)

export function useUiScale() {
  applyScale()
  return {
    scale,
    scaleRange: { values: scaleValues },
    setScale: (next: UiScale) => {
      scale.value = next
      applyScale()
      notifyAppearanceChange()
    },
  }
}

/** Font preferences: the mono and sans typefaces (empty string = the
 *  default stack) and the data text step. Applied by writing the theme
 *  variables on :root — the utilities reference them, not the inline
 *  values (see the plain @theme block in style.css). */
const FONT_KEY = 'relvia.fontPrefs'

export interface FontPrefs {
  mono: string
  sans: string
  dataFontSize: number
}

const FONT_MIN = 10
const FONT_MAX = 14
const FONT_STEPS = Array.from({ length: FONT_MAX - FONT_MIN + 1 }, (_, i) => FONT_MIN + i)

export function sanitizeFontFace(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed === '' || Array.from(trimmed).length > 100) return ''
  for (let i = 0; i < Array.from(trimmed).length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || `"';{}\\`.includes(trimmed[i]!)) return ''
  }
  return trimmed
}

function initialFontPrefs(): FontPrefs {
  try {
    const saved = JSON.parse(readStorage(FONT_KEY) ?? '') as Partial<FontPrefs>
    return {
      mono: sanitizeFontFace(saved.mono),
      sans: sanitizeFontFace(saved.sans),
      dataFontSize:
        typeof saved.dataFontSize === 'number' &&
        saved.dataFontSize >= FONT_MIN &&
        saved.dataFontSize <= FONT_MAX
          ? saved.dataFontSize
          : 13,
    }
  } catch {
    return { mono: '', sans: '', dataFontSize: 13 }
  }
}

const fontPrefs = ref<FontPrefs>(initialFontPrefs())

function applyFontPrefs(): void {
  fontPrefs.value.mono = sanitizeFontFace(fontPrefs.value.mono)
  fontPrefs.value.sans = sanitizeFontFace(fontPrefs.value.sans)
  if (typeof document !== 'undefined') {
    const root = document.documentElement.style
    // Empty pref = fall back to the stack in the stylesheet: remove the
    // override instead of writing an empty value.
    if (fontPrefs.value.mono) root.setProperty('--font-mono', `"${fontPrefs.value.mono}", monospace`)
    else root.removeProperty('--font-mono')
    if (fontPrefs.value.mono) root.setProperty('--font-data', 'var(--font-mono)')
    else root.removeProperty('--font-data')
    if (fontPrefs.value.sans) root.setProperty('--font-sans', `"${fontPrefs.value.sans}", sans-serif`)
    else root.removeProperty('--font-sans')
    // Data surfaces only (the text-data utility) — the chrome keeps its
    // fixed steps; writing --text-2xs here used to resize the whole UI.
    // Rem, not px: the pref is the size at 100% zoom, and the root
    // font-size's scale carries it — the grid follows the zoom like every
    // other surface.
    root.setProperty('--data-font-size', `${(fontPrefs.value.dataFontSize / 16).toFixed(4)}rem`)
  }
  writeStorage(FONT_KEY, JSON.stringify(fontPrefs.value))
}

/** A typeface is offered only when the machine really has it. */
export function fontAvailable(face: string): boolean {
  return document.fonts.check(`12px "${face}"`)
}

export function useFontPrefs() {
  applyFontPrefs()
  return {
    fontPrefs,
    fontSteps: FONT_STEPS,
    setFontPrefs: (patch: Partial<FontPrefs>) => {
      fontPrefs.value = { ...fontPrefs.value, ...patch }
      applyFontPrefs()
      notifyAppearanceChange()
    },
  }
}

/** Grid line strength: how visible the data grid's row rules are
 *  (0 = none, 100 = full border weight). The color derives from
 *  --border, so themes and packs retune it for free — the knob owns
 *  only the share. Global on purpose: an alpha percent reads the same
 *  in both themes, unlike tone/shadow whose palettes differ. Default
 *  writes no override, so stylesheet retunes keep reaching users who
 *  never touched the slider. */
const GRID_LINE_KEY = 'relvia.gridLine'
const GRID_LINE_DEFAULT = 100

function initialGridLine(): number {
  const raw = readStorage(GRID_LINE_KEY)
  if (raw === null || raw.trim() === '') return GRID_LINE_DEFAULT
  const saved = Number(raw)
  return Number.isInteger(saved) && saved >= 0 && saved <= 100 ? saved : GRID_LINE_DEFAULT
}

const gridLine = ref(initialGridLine())

function applyGridLine(): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement.style
    if (gridLine.value === GRID_LINE_DEFAULT) root.removeProperty('--grid-line-strength')
    else root.setProperty('--grid-line-strength', `${gridLine.value}%`)
  }
  writeStorage(GRID_LINE_KEY, String(gridLine.value))
}

export function useGridLine() {
  applyGridLine()
  return {
    gridLine,
    setGridLine: (next: number) => {
      gridLine.value = next
      applyGridLine()
      notifyAppearanceChange()
    },
  }
}

/** Theme packs: a named whole-app palette — chrome, primary, and the
 *  editor colors in one table (the IDEA-theme model). 'default' is
 *  the shipped look and writes nothing: the light/dark pick and tone
 *  dial all stay active. Every other pack brings its
 *  own brightness (it drives the dark class) and replaces the full
 *  token set while it is on, and those default-look controls stand
 *  down until the pack is switched off — a pack is its official
 *  palette, nothing re-tunes it. Palettes are the official ones
 *  (One Dark, Dracula, Solarized); where a scheme ships only editor
 *  colors (Monokai), the chrome steps are blends of its own grays.
 *  Semantic colors (success/warning/error/info) stay with the app —
 *  information coding must not shift under a palette swap. */
export type ThemePack =
  | 'default'
  | 'monokai'
  | 'oneDark'
  | 'dracula'
  | 'solarizedLight'
  | 'solarizedDark'

const PACK_KEY = 'relvia.themePack'

// The roles a pack may carry: the chrome + primary set, the raised
// header tier and the object-icon tones, plus the SQL syntax palette.
const PACK_PROPS = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--border',
  '--input',
  '--primary',
  '--primary-foreground',
  '--primary-fill',
  '--ring',
  '--head',
  '--label-accent',
  '--icon-table',
  '--icon-db',
  '--icon-view',
  '--syntax-keyword',
  '--syntax-string',
  '--syntax-number',
  '--syntax-comment',
  '--syntax-name',
  '--syntax-operator',
] as const

type PackToken = (typeof PACK_PROPS)[number]

interface PackDef {
  /** The pack's own brightness — it drives the .dark class. */
  dark: boolean
  tokens: Partial<Record<PackToken, string>>
}

const PACKS: Record<Exclude<ThemePack, 'default'>, PackDef> = {
  monokai: {
    dark: true,
    tokens: {
      '--background': '#1d1e1a',
      '--foreground': '#f8f8f2',
      '--card': '#272822',
      '--card-foreground': '#f8f8f2',
      '--popover': '#2b2c25',
      '--popover-foreground': '#f8f8f2',
      '--muted': '#3e3d32',
      '--muted-foreground': '#9a9a94',
      '--accent': '#49483e',
      '--accent-foreground': '#f8f8f2',
      '--border': '#434238',
      '--input': '#434238',
      // Green — the classic Monokai selection/highlight accent; the
      // icon pink lives on in the syntax roles.
      '--primary': '#a6e22e',
      '--primary-foreground': '#272822',
      '--ring': '#a6e22e',
      '--syntax-keyword': '#f92672',
      '--syntax-string': '#e6db74',
      '--syntax-number': '#ae81ff',
      '--syntax-comment': '#75715e',
      '--syntax-name': '#66d9ef',
      '--syntax-operator': '#f8f8f2',
    },
  },
  oneDark: {
    dark: true,
    tokens: {
      '--background': '#21252b',
      '--foreground': '#abb2bf',
      '--card': '#282c34',
      '--card-foreground': '#abb2bf',
      '--popover': '#2c313a',
      '--popover-foreground': '#abb2bf',
      '--muted': '#2c313a',
      '--muted-foreground': '#828997',
      '--accent': '#3a3f4b',
      '--accent-foreground': '#abb2bf',
      '--border': '#3e4451',
      '--input': '#3e4451',
      '--primary': '#61afef',
      '--primary-foreground': '#282c34',
      '--ring': '#61afef',
      '--syntax-keyword': '#c678dd',
      '--syntax-string': '#98c379',
      '--syntax-number': '#d19a66',
      '--syntax-comment': '#5c6370',
      '--syntax-name': '#61afef',
      '--syntax-operator': '#56b6c2',
    },
  },
  dracula: {
    dark: true,
    tokens: {
      '--background': '#21222c',
      '--foreground': '#f8f8f2',
      '--card': '#282a36',
      '--card-foreground': '#f8f8f2',
      '--popover': '#282a36',
      '--popover-foreground': '#f8f8f2',
      '--muted': '#343746',
      '--muted-foreground': '#949cc0',
      '--accent': '#44475a',
      '--accent-foreground': '#f8f8f2',
      '--border': '#3a3d4c',
      '--input': '#3a3d4c',
      '--primary': '#bd93f9',
      '--primary-foreground': '#282a36',
      '--ring': '#bd93f9',
      '--syntax-keyword': '#ff79c6',
      '--syntax-string': '#f1fa8c',
      '--syntax-number': '#bd93f9',
      '--syntax-comment': '#6272a4',
      '--syntax-name': '#8be9fd',
      '--syntax-operator': '#f8f8f2',
    },
  },
  solarizedLight: {
    dark: false,
    tokens: {
      // base2/base3 chrome-to-content, base01/base00 text steps; the
      // border/accent steps are blends of the two bases.
      '--background': '#eee8d5',
      '--foreground': '#586e75',
      '--card': '#fdf6e3',
      '--card-foreground': '#586e75',
      '--popover': '#fdf6e3',
      '--popover-foreground': '#586e75',
      '--muted': '#eee8d5',
      '--muted-foreground': '#657b83',
      '--accent': '#e8e2d1',
      '--accent-foreground': '#586e75',
      '--border': '#e0ddce',
      '--input': '#e0ddce',
      '--primary': '#268bd2',
      '--primary-foreground': '#fdf6e3',
      '--ring': '#268bd2',
      '--syntax-keyword': '#859900',
      '--syntax-string': '#2aa198',
      '--syntax-number': '#d33682',
      '--syntax-comment': '#93a1a1',
      '--syntax-name': '#268bd2',
      '--syntax-operator': '#657b83',
    },
  },
  solarizedDark: {
    dark: true,
    tokens: {
      // base03/base02 chrome-to-content; the bar/border steps blend
      // base02 toward the blue accent.
      '--background': '#002b36',
      '--foreground': '#93a1a1',
      '--card': '#073642',
      '--card-foreground': '#93a1a1',
      '--popover': '#073642',
      '--popover-foreground': '#93a1a1',
      '--muted': '#0c4458',
      '--muted-foreground': '#657b83',
      '--accent': '#0f4c66',
      '--accent-foreground': '#93a1a1',
      '--border': '#0f4c66',
      '--input': '#0f4c66',
      '--primary': '#268bd2',
      '--primary-foreground': '#eee8d5',
      '--ring': '#268bd2',
      '--syntax-keyword': '#859900',
      '--syntax-string': '#2aa198',
      '--syntax-number': '#d33682',
      '--syntax-comment': '#586e75',
      '--syntax-name': '#268bd2',
      '--syntax-operator': '#839496',
    },
  },
}

function initialPack(): ThemePack {
  const saved = readStorage(PACK_KEY)
  return saved !== null && saved in PACKS ? (saved as Exclude<ThemePack, 'default'>) : 'default'
}

const pack = ref<ThemePack>(initialPack())

/** Writes the pack's tokens, or clears every one of them under the
 *  default pack so the stylesheet (and the default-look controls
 *  layered over it) owns the values again. */
function applyPack(): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement.style
    const def = pack.value === 'default' ? undefined : PACKS[pack.value]
    for (const prop of PACK_PROPS) {
      const value = def?.tokens[prop]
      if (value) root.setProperty(prop, value)
      else root.removeProperty(prop)
    }
  }
  writeStorage(PACK_KEY, pack.value)
}

/** The one theme pick every switcher shares (the settings menu, the
 *  menubar submenu, the search panel): the default palette's
 *  brightness picks and the packs form one namespace. Writing a pack
 *  switches to it; writing a brightness hands the chrome back to the
 *  default palette first. */
export const PACK_KEYS = Object.keys(PACKS) as Exclude<ThemePack, 'default'>[]

export type ThemeChoice = 'system' | 'light' | 'dark' | Exclude<ThemePack, 'default'>

export const themeChoice = computed<ThemeChoice>(() =>
  pack.value !== 'default' ? pack.value : mode.value,
)

export function isThemeChoice(key: string): key is ThemeChoice {
  return (
    key === 'system' || key === 'light' || key === 'dark' || (PACK_KEYS as string[]).includes(key)
  )
}

function isPackKey(key: string): key is Exclude<ThemePack, 'default'> {
  return (PACK_KEYS as string[]).includes(key)
}

export function setThemeChoice(choice: ThemeChoice): void {
  if (isPackKey(choice)) pack.value = choice
  else {
    pack.value = 'default'
    mode.value = choice
  }
  apply()
  notifyAppearanceChange()
}

/** Corner radius tiers: standard (0/4/8, default) and compact (0/2/4).
 *  Tabs stay square-cut in both modes. */
export type RadiusMode = 'standard' | 'compact'

const RADIUS_KEY = 'relvia.radius'

function initialRadius(): RadiusMode {
  const saved = readStorage(RADIUS_KEY)
  return saved === 'compact' ? 'compact' : 'standard'
}

const radiusMode = ref<RadiusMode>(initialRadius())

function applyRadius(): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement.style
    if (radiusMode.value === 'compact') {
      root.setProperty('--radius', '0.125rem')
      root.setProperty('--radius-md', '0.25rem')
      root.setProperty('--radius-lg', '0.25rem')
    } else {
      root.removeProperty('--radius')
      root.removeProperty('--radius-md')
      root.removeProperty('--radius-lg')
    }
  }
  writeStorage(RADIUS_KEY, radiusMode.value)
}

export function useRadiusMode() {
  applyRadius()
  return {
    radiusMode,
    setRadiusMode: (next: RadiusMode) => {
      radiusMode.value = next
      applyRadius()
      notifyAppearanceChange()
    },
  }
}

/** Interface density tiers: 24 / 28 (default) / 32px. Moves row height
 *  and chrome rhythm together without changing font sizes. */
export type Density = 'compact' | 'standard' | 'comfortable'

export const DENSITY_ROW_HEIGHT: Record<Density, number> = {
  compact: 24,
  standard: 28,
  comfortable: 32,
}

const DENSITY_CHROME_REM: Record<Density, string | null> = {
  compact: '1.5rem',
  standard: null,
  comfortable: '2rem',
}

const DENSITY_KEY = 'relvia.density'

function initialDensity(): Density {
  const saved = readStorage(DENSITY_KEY)
  if (saved === 'compact' || saved === 'standard' || saved === 'comfortable') return saved
  return 'standard'
}

const density = ref<Density>(initialDensity())

export const densityRowHeight = computed(() => DENSITY_ROW_HEIGHT[density.value])

function applyDensity(): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement.style
    const rem = DENSITY_CHROME_REM[density.value]
    if (rem) root.setProperty('--chrome-height', rem)
    else root.removeProperty('--chrome-height')
  }
  writeStorage(DENSITY_KEY, density.value)
}

export function useDensity() {
  applyDensity()
  return {
    density,
    densityRowHeight,
    setDensity: (next: Density) => {
      density.value = next
      applyDensity()
      notifyAppearanceChange()
    },
  }
}

export interface AppearanceSnapshot {
  theme: ThemeMode
  themePack: ThemePack
  uiScale: number
  fontMono: string
  fontSans: string
  dataFontSize: number
  gridLine: number
  radius: RadiusMode
  density: Density
}

export function snapshotAppearance(): AppearanceSnapshot {
  return {
    theme: mode.value,
    themePack: pack.value,
    uiScale: Number(scale.value),
    fontMono: fontPrefs.value.mono,
    fontSans: fontPrefs.value.sans,
    dataFontSize: fontPrefs.value.dataFontSize,
    gridLine: gridLine.value,
    radius: radiusMode.value,
    density: density.value,
  }
}

/** Applies a normalized appearance snapshot from server hydration or backup
 *  restore, updating DOM and localStorage mirrors without notifying sync listeners. */
export function applyAppearanceSnapshot(snapshot: AppearanceSnapshot): void {
  mode.value = snapshot.theme
  pack.value = snapshot.themePack
  scale.value = String(snapshot.uiScale) as UiScale
  fontPrefs.value = {
    mono: snapshot.fontMono,
    sans: snapshot.fontSans,
    dataFontSize: snapshot.dataFontSize,
  }
  gridLine.value = snapshot.gridLine
  radiusMode.value = snapshot.radius
  density.value = snapshot.density
  apply()
  applyScale()
  applyFontPrefs()
  applyGridLine()
  applyRadius()
  applyDensity()
}
