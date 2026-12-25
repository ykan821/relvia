/**
 * Synchronization and JSON backup/restore for portable user preferences.
 *
 * Desktop mode treats the backend SQLite user_settings table as the
 * authority, keeping localStorage as a synchronous first-frame mirror:
 * startup hydrates once (migrating existing localStorage when the server
 * has no record yet), and user edits debounce-save back to the server.
 * Unauthenticated browser mode stays strictly on localStorage so multiple
 * browser clients connected to one server never overwrite each other.
 */
import { isDesktop } from '@/api/rpc'
import {
  fetchAppSettings,
  saveAppSettings,
  type AppSettings,
  type ExportOptionsSettings,
} from '@/api/settings'
import {
  applyAppearanceSnapshot,
  onAppearanceChange,
  sanitizeFontFace,
  snapshotAppearance,
  type Density,
  type RadiusMode,
  type ThemeMode,
  type ThemePack,
} from '@/lib/appearance'
import { applyLocale, currentLocale, onLocaleChange } from '@/lib/i18n'
import {
  normalizeExportOptions,
  onSettingsChange,
  useSettingsStore,
  type ExportOptionsMemory,
  type FilterMode,
  type NullStyle,
} from '@/stores/settings'

const SETTINGS_VERSION = 1
const SAVE_DEBOUNCE_MS = 150
const BACKUP_FILENAME = 'relvia-settings.json'

const VALID_THEMES = new Set<ThemeMode>(['light', 'dark', 'system'])
const VALID_PACKS = new Set<ThemePack>([
  'default',
  'monokai',
  'oneDark',
  'dracula',
  'solarizedLight',
  'solarizedDark',
])
const VALID_RADII = new Set<RadiusMode>(['standard', 'compact'])
const VALID_DENSITIES = new Set<Density>(['compact', 'standard', 'comfortable'])
const VALID_FILTER_MODES = new Set<FilterMode>(['visual', 'sql'])
const VALID_PAGE_SIZES = new Set([200, 500, 1000])
const VALID_NULL_STYLES = new Set<NullStyle>(['italic-gray', 'plain', 'empty'])

const PREFERENCE_KEYS = new Set([
  'locale',
  'theme',
  'theme_pack',
  'ui_scale',
  'font_mono',
  'font_sans',
  'data_font_size',
  'grid_line',
  'radius',
  'density',
  'filter_mode',
  'page_size',
  'null_style',
  'row_stripe',
  'row_numbers',
  'header_type_icons',
  'header_types',
  'header_comments',
  'export_options',
])

let pendingTimer: ReturnType<typeof setTimeout> | null = null
const pendingKey = 'relvia.settings.pending'
let pending: AppSettings | null = null
let saving: Promise<void> | null = null
let syncing = false
let mutationGen = 0

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.round(value)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

function normalizeUiScale(value: unknown): number {
  const clamped = clampInt(value, 80, 150, 100)
  return 80 + Math.round((clamped - 80) / 5) * 5
}

function toWireExportOptions(memory: ExportOptionsMemory | null): ExportOptionsSettings | null {
  if (!memory) return null
  return {
    format: memory.format,
    delimiter: memory.delimiter,
    null_literal: memory.nullLiteral,
    header: memory.header,
    bom: memory.bom,
    formula_guard: memory.formulaGuard,
    encoding: memory.encoding,
    records: memory.records,
    escape_non_ascii: memory.escapeNonAscii,
    cell_type: memory.cellType,
    insert_verb: memory.insertVerb,
    batch_rows: memory.batchRows,
    ddl: memory.ddl,
  }
}

function fromWireExportOptions(raw: unknown): ExportOptionsMemory | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const wire = raw as Record<string, unknown>
  return normalizeExportOptions({
    format: wire.format,
    delimiter: wire.delimiter,
    nullLiteral: wire.null_literal,
    header: wire.header,
    bom: wire.bom,
    formulaGuard: wire.formula_guard,
    encoding: wire.encoding,
    records: wire.records,
    escapeNonAscii: wire.escape_non_ascii,
    cellType: wire.cell_type,
    insertVerb: wire.insert_verb,
    batchRows: wire.batch_rows,
    ddl: wire.ddl,
  })
}

function normalizeAppSettings(raw: Record<string, unknown>): AppSettings {
  const locale = raw.locale === 'en' || raw.locale === 'zh' ? raw.locale : ''
  const theme = VALID_THEMES.has(raw.theme as ThemeMode) ? (raw.theme as ThemeMode) : 'system'
  const themePack = VALID_PACKS.has(raw.theme_pack as ThemePack)
    ? (raw.theme_pack as ThemePack)
    : 'default'
  const radius = VALID_RADII.has(raw.radius as RadiusMode) ? (raw.radius as RadiusMode) : 'standard'
  const density = VALID_DENSITIES.has(raw.density as Density)
    ? (raw.density as Density)
    : 'standard'
  const filterMode = VALID_FILTER_MODES.has(raw.filter_mode as FilterMode)
    ? (raw.filter_mode as FilterMode)
    : 'visual'
  const pageSize =
    typeof raw.page_size === 'number' && VALID_PAGE_SIZES.has(raw.page_size) ? raw.page_size : 1000
  const nullStyle = VALID_NULL_STYLES.has(raw.null_style as NullStyle)
    ? (raw.null_style as NullStyle)
    : 'italic-gray'

  return {
    version: SETTINGS_VERSION,
    locale,
    theme,
    theme_pack: themePack,
    ui_scale: normalizeUiScale(raw.ui_scale),
    font_mono: sanitizeFontFace(raw.font_mono),
    font_sans: sanitizeFontFace(raw.font_sans),
    data_font_size: clampInt(raw.data_font_size, 10, 14, 13),
    grid_line: clampInt(raw.grid_line, 0, 100, 100),
    radius,
    density,
    filter_mode: filterMode,
    page_size: pageSize,
    null_style: nullStyle,
    row_stripe: typeof raw.row_stripe === 'boolean' ? raw.row_stripe : false,
    row_numbers: typeof raw.row_numbers === 'boolean' ? raw.row_numbers : false,
    header_type_icons: typeof raw.header_type_icons === 'boolean' ? raw.header_type_icons : true,
    header_types: typeof raw.header_types === 'boolean' ? raw.header_types : true,
    header_comments: typeof raw.header_comments === 'boolean' ? raw.header_comments : true,
    export_options: toWireExportOptions(fromWireExportOptions(raw.export_options)),
  }
}

/** Parses and validates a JSON backup string. Rejects malformed JSON, non-object
 *  roots, and unrelated JSON files that share none of Relvia's setting keys. */
export function parseSettingsBackup(raw: string): AppSettings | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const hasVersion =
    typeof record.version === 'number' && Number.isInteger(record.version) && record.version >= 1
  const hasKnownKey = Object.keys(record).some((key) => PREFERENCE_KEYS.has(key))
  if (!hasVersion && !hasKnownKey) return null
  return normalizeAppSettings(record)
}

/** Snapshots all portable preferences in wire format (excluding machine-local
 *  keys such as exportDir). */
export function collectAppSettings(): AppSettings {
  const appearance = snapshotAppearance()
  const settings = useSettingsStore()
  return normalizeAppSettings({
    version: SETTINGS_VERSION,
    locale: currentLocale(),
    theme: appearance.theme,
    theme_pack: appearance.themePack,
    ui_scale: appearance.uiScale,
    font_mono: appearance.fontMono,
    font_sans: appearance.fontSans,
    data_font_size: appearance.dataFontSize,
    grid_line: appearance.gridLine,
    radius: appearance.radius,
    density: appearance.density,
    filter_mode: settings.filterMode,
    page_size: settings.pageSize,
    null_style: settings.nullStyle,
    row_stripe: settings.rowStripe,
    row_numbers: settings.rowNumbers,
    header_type_icons: settings.headerTypeIcons,
    header_types: settings.headerTypes,
    header_comments: settings.headerComments,
    export_options: toWireExportOptions(settings.exportOptions),
  })
}

function applyAppSettings(raw: AppSettings): void {
  const normalized = normalizeAppSettings(raw as unknown as Record<string, unknown>)
  if (normalized.locale === 'en' || normalized.locale === 'zh') {
    applyLocale(normalized.locale)
  }
  applyAppearanceSnapshot({
    theme: normalized.theme,
    themePack: normalized.theme_pack,
    uiScale: normalized.ui_scale,
    fontMono: normalized.font_mono,
    fontSans: normalized.font_sans,
    dataFontSize: normalized.data_font_size,
    gridLine: normalized.grid_line,
    radius: normalized.radius,
    density: normalized.density,
  })
  useSettingsStore().hydrate({
    filterMode: normalized.filter_mode,
    pageSize: normalized.page_size,
    nullStyle: normalized.null_style,
    rowStripe: normalized.row_stripe,
    rowNumbers: normalized.row_numbers,
    headerTypeIcons: normalized.header_type_icons,
    headerTypes: normalized.header_types,
    headerComments: normalized.header_comments,
    exportOptions: fromWireExportOptions(normalized.export_options),
  })
}

function clearPendingSave(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer)
    pendingTimer = null
  }
}

function flushDesktopSave(): Promise<void> {
  clearPendingSave()
  const snapshot = pending
  if (!snapshot) return Promise.resolve()
  if (saving) return saving.then(() => pending === snapshot ? flushDesktopSave() : undefined)

  saving = saveAppSettings(snapshot)
    .then(() => {
      // A completed write only acknowledges the snapshot it actually sent.
      if (pending !== snapshot) return
      pending = null
      try {
        localStorage.removeItem(pendingKey)
      } catch {
        // The next launch may replay the same idempotent write.
      }
    })
    .catch(() => {
      if (syncing && pending === snapshot) {
        pendingTimer = setTimeout(flushDesktopSave, 5000)
      }
    })
    .finally(() => {
      saving = null
    })
  return saving
}

function scheduleDesktopSave(immediate = false): Promise<void> {
  mutationGen++
  clearPendingSave()
  pending = collectAppSettings()
  try {
    // Persist before debounce so even a hard exit can resume the write.
    localStorage.setItem(pendingKey, JSON.stringify(pending))
  } catch {
    // Keep the snapshot in memory when storage is unavailable.
  }
  if (immediate) return flushDesktopSave()
  pendingTimer = setTimeout(flushDesktopSave, SAVE_DEBOUNCE_MS)
  return Promise.resolve()
}

export function initSettingsSync(): () => void {
  if (!isDesktop()) return () => {}

  let disposed = false
  const startGen = mutationGen
  const unsubLocale = onLocaleChange(scheduleDesktopSave)
  const unsubAppearance = onAppearanceChange(scheduleDesktopSave)
  const unsubSettings = onSettingsChange(scheduleDesktopSave)

  syncing = true
  const flush = () => {
    if (pendingTimer !== null) void flushDesktopSave()
  }
  globalThis.addEventListener?.('pagehide', flush)

  try {
    pending ??= parseSettingsBackup(localStorage.getItem(pendingKey) ?? '')
  } catch {
    // Continue with the in-memory preferences.
  }
  if (pending) {
    applyAppSettings(pending)
    void flushDesktopSave()
  } else {
    void fetchAppSettings()
      .then((result) => {
        if (disposed || mutationGen !== startGen) return
        if (result.exists) applyAppSettings(result.settings)
        else void scheduleDesktopSave(true)
      })
      .catch(() => {
        // Keep the local mirror when the backend cannot be reached.
      })
  }

  return () => {
    disposed = true
    syncing = false
    globalThis.removeEventListener?.('pagehide', flush)
    flush()
    unsubLocale()
    unsubAppearance()
    unsubSettings()
  }
}

/** Triggers a browser/WebView download of the current portable preferences. */
export function downloadSettingsBackup(): void {
  const payload = `${JSON.stringify(collectAppSettings(), null, 2)}\n`
  const blob = new Blob([payload], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = BACKUP_FILENAME
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Validates and applies a JSON backup string, persisting immediately to the
 *  desktop backend when running in desktop mode. */
export async function restoreSettingsBackup(raw: string): Promise<boolean> {
  const parsed = parseSettingsBackup(raw)
  if (!parsed) return false
  applyAppSettings(parsed)
  if (isDesktop()) await scheduleDesktopSave(true)
  return true
}
