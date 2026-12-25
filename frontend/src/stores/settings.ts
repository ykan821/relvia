/**
 * App-wide behavior preferences. Consumers (table paging, the grid
 * renderer) read directly; the settings dialog and the grid's corner
 * menu write. Portable preferences mirror to localStorage and sync to
 * the desktop backend via settingsSync; machine-local exportDir stays
 * in its own localStorage key.
 */
import { defineStore } from 'pinia'

export type NullStyle = 'italic-gray' | 'plain' | 'empty'

/** The export window's last-used options, restored at the next mount;
 *  the axes of every format are remembered together. */
export interface ExportOptionsMemory {
  format: 'csv' | 'xlsx' | 'sql' | 'json'
  delimiter: ',' | ';' | '\t'
  nullLiteral: '\\N' | 'NULL' | 'EMPTY'
  header: boolean
  bom: boolean
  formulaGuard: boolean
  encoding: 'utf-8' | 'gbk'
  records: 'compact' | 'indented'
  escapeNonAscii: boolean
  cellType: 'numeric' | 'text'
  insertVerb: 'insert' | 'insert_ignore' | 'replace'
  batchRows: number | null
  ddl: boolean
}

const STORAGE_KEY = 'relvia.settings'
const EXPORT_DIR_KEY = 'relvia.exportDir'

const PAGE_SIZES = [200, 500, 1000] as const

export type FilterMode = 'visual' | 'sql'

export interface PortableSettings {
  filterMode: FilterMode
  /** Rows per load; the server clamps at MaxPageLimit (1000). */
  pageSize: number
  nullStyle: NullStyle
  /** Zebra stripe on the grid's odd rows (a view-only pass, under the
   *  deleted/focused row states in rank). */
  rowStripe: boolean
  /** Row numbers in the grid's gutter. The gutter itself stays — it
   *  is the whole-row selection's handle; this only shows the count. */
  rowNumbers: boolean
  /** Grid header extra lines: the type and the comment, toggled apart. */
  headerTypeIcons: boolean
  headerTypes: boolean
  headerComments: boolean
  /** The export window's options; null falls back to its defaults. */
  exportOptions: ExportOptionsMemory | null
}

interface PersistedState extends PortableSettings {
  /** The export window's last-used directory (desktop); machine-local
   *  and stored separately from portable preferences. */
  exportDir: string
}

const settingsListeners = new Set<() => void>()

export function onSettingsChange(listener: () => void): () => void {
  settingsListeners.add(listener)
  return () => settingsListeners.delete(listener)
}

function notifySettingsChange(): void {
  for (const listener of settingsListeners) listener()
}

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
    // storage unavailable — the session state stands in
  }
}

function defaultPortable(): PortableSettings {
  return {
    filterMode: 'visual',
    pageSize: 1000,
    nullStyle: 'italic-gray',
    rowStripe: false,
    rowNumbers: false,
    headerTypeIcons: true,
    headerTypes: true,
    headerComments: true,
    exportOptions: null,
  }
}

function clampBatchRows(value: unknown): number | null {
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(1, Math.min(Math.round(value), 1000))
  }
  return 100
}

/** Per-field normalization so one deprecated or malformed option does not
 *  discard valid sibling export options. */
export function normalizeExportOptions(value: unknown): ExportOptionsMemory | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const encoding: 'utf-8' | 'gbk' = raw.encoding === 'gbk' ? 'gbk' : 'utf-8'
  const bom = encoding === 'gbk' ? false : typeof raw.bom === 'boolean' ? raw.bom : true
  return {
    format:
      raw.format === 'xlsx' || raw.format === 'sql' || raw.format === 'json' ? raw.format : 'csv',
    delimiter: raw.delimiter === ';' || raw.delimiter === '\t' ? raw.delimiter : ',',
    nullLiteral:
      raw.nullLiteral === 'NULL' || raw.nullLiteral === 'EMPTY' ? raw.nullLiteral : '\\N',
    header: typeof raw.header === 'boolean' ? raw.header : true,
    bom,
    formulaGuard: typeof raw.formulaGuard === 'boolean' ? raw.formulaGuard : true,
    encoding,
    records: raw.records === 'compact' ? 'compact' : 'indented',
    escapeNonAscii: typeof raw.escapeNonAscii === 'boolean' ? raw.escapeNonAscii : false,
    cellType: raw.cellType === 'text' ? 'text' : 'numeric',
    insertVerb:
      raw.insertVerb === 'insert_ignore' || raw.insertVerb === 'replace'
        ? raw.insertVerb
        : 'insert',
    batchRows: clampBatchRows(raw.batchRows),
    ddl: typeof raw.ddl === 'boolean' ? raw.ddl : false,
  }
}

function loadExportDir(legacyDir: unknown): string {
  const dedicated = readStorage(EXPORT_DIR_KEY)
  if (dedicated !== null) return dedicated
  if (typeof legacyDir === 'string' && legacyDir !== '') {
    // One-time migration from legacy relvia.settings so rewriting
    // portable preferences never drops the user's last export directory.
    writeStorage(EXPORT_DIR_KEY, legacyDir)
    return legacyDir
  }
  return ''
}

function loadPersisted(): PersistedState {
  let parsed: Record<string, unknown> | null = null
  try {
    const raw = JSON.parse(readStorage(STORAGE_KEY) ?? '') as unknown
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>
    }
  } catch {
    parsed = null
  }
  if (!parsed) {
    return {
      ...defaultPortable(),
      exportDir: loadExportDir(undefined),
    }
  }
  return {
    filterMode: parsed.filterMode === 'sql' ? 'sql' : 'visual',
    pageSize: PAGE_SIZES.includes(parsed.pageSize as (typeof PAGE_SIZES)[number])
      ? (parsed.pageSize as number)
      : 1000,
    nullStyle:
      parsed.nullStyle === 'plain' || parsed.nullStyle === 'empty'
        ? parsed.nullStyle
        : 'italic-gray',
    rowStripe: typeof parsed.rowStripe === 'boolean' ? parsed.rowStripe : false,
    rowNumbers: typeof parsed.rowNumbers === 'boolean' ? parsed.rowNumbers : false,
    headerTypeIcons: typeof parsed.headerTypeIcons === 'boolean' ? parsed.headerTypeIcons : true,
    headerTypes: typeof parsed.headerTypes === 'boolean' ? parsed.headerTypes : true,
    headerComments: typeof parsed.headerComments === 'boolean' ? parsed.headerComments : true,
    exportOptions: normalizeExportOptions(parsed.exportOptions),
    exportDir: loadExportDir(parsed.exportDir),
  }
}

function extractPortable(state: PersistedState): PortableSettings {
  return {
    filterMode: state.filterMode,
    pageSize: state.pageSize,
    nullStyle: state.nullStyle,
    rowStripe: state.rowStripe,
    rowNumbers: state.rowNumbers,
    headerTypeIcons: state.headerTypeIcons,
    headerTypes: state.headerTypes,
    headerComments: state.headerComments,
    exportOptions: state.exportOptions,
  }
}

export const useSettingsStore = defineStore('settings', {
  state: (): PersistedState => loadPersisted(),

  actions: {
    writePortableMirror(): void {
      writeStorage(STORAGE_KEY, JSON.stringify(extractPortable(this.$state)))
    },

    persist(): void {
      this.writePortableMirror()
      notifySettingsChange()
    },

    /** Applies hydrated or restored portable preferences without overwriting
     *  machine-local exportDir or firing sync listeners. */
    hydrate(next: PortableSettings): void {
      this.filterMode = next.filterMode
      this.pageSize = PAGE_SIZES.includes(next.pageSize as (typeof PAGE_SIZES)[number])
        ? next.pageSize
        : 1000
      this.nullStyle = next.nullStyle
      this.rowStripe = next.rowStripe
      this.rowNumbers = next.rowNumbers
      this.headerTypeIcons = next.headerTypeIcons
      this.headerTypes = next.headerTypes
      this.headerComments = next.headerComments
      this.exportOptions = next.exportOptions
      this.writePortableMirror()
    },

    setFilterMode(mode: FilterMode): void {
      this.filterMode = mode
      this.persist()
    },

    setPageSize(size: number): void {
      if (!PAGE_SIZES.includes(size as (typeof PAGE_SIZES)[number])) return
      this.pageSize = size
      this.persist()
    },

    setNullStyle(style: NullStyle): void {
      this.nullStyle = style
      this.persist()
    },

    setRowStripe(show: boolean): void {
      this.rowStripe = show
      this.persist()
    },

    setRowNumbers(show: boolean): void {
      this.rowNumbers = show
      this.persist()
    },

    setHeaderTypeIcons(show: boolean): void {
      this.headerTypeIcons = show
      this.persist()
    },

    setHeaderTypes(show: boolean): void {
      this.headerTypes = show
      this.persist()
    },

    setHeaderComments(show: boolean): void {
      this.headerComments = show
      this.persist()
    },

    setExportOptions(options: ExportOptionsMemory): void {
      this.exportOptions = options
      this.persist()
    },

    setExportDir(dir: string): void {
      this.exportDir = dir
      writeStorage(EXPORT_DIR_KEY, dir)
    },
  },
})
