/**
 * App-wide behavior preferences. Consumers (table paging, the grid
 * renderer) read directly; the settings dialog and the grid's corner
 * menu write. Persisted to localStorage.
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

const PAGE_SIZES = [200, 500, 1000] as const

export type FilterMode = 'visual' | 'sql'

interface PersistedState {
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
  /** The export window's last-used directory (desktop); empty falls
   *  back to the OS documents dir prefill. */
  exportDir: string
}

function defaults(): PersistedState {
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
    exportDir: '',
  }
}

/** One stored field outside the contract drops the whole record — the
 *  window's own defaults are the only sane recovery. */
function parseExportOptions(value: unknown): ExportOptionsMemory | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as Partial<ExportOptionsMemory>
  const valid =
    (candidate.format === 'csv' || candidate.format === 'xlsx' || candidate.format === 'sql' || candidate.format === 'json') &&
    (candidate.delimiter === ',' || candidate.delimiter === ';' || candidate.delimiter === '\t') &&
    (candidate.nullLiteral === '\\N' || candidate.nullLiteral === 'NULL' || candidate.nullLiteral === 'EMPTY') &&
    typeof candidate.header === 'boolean' &&
    typeof candidate.bom === 'boolean' &&
    typeof candidate.formulaGuard === 'boolean' &&
    (candidate.encoding === 'utf-8' || candidate.encoding === 'gbk') &&
    (candidate.records === 'compact' || candidate.records === 'indented') &&
    typeof candidate.escapeNonAscii === 'boolean' &&
    (candidate.cellType === 'numeric' || candidate.cellType === 'text') &&
    (candidate.insertVerb === 'insert' || candidate.insertVerb === 'insert_ignore' || candidate.insertVerb === 'replace') &&
    (candidate.batchRows === null || (typeof candidate.batchRows === 'number' && candidate.batchRows >= 1 && candidate.batchRows <= 1000)) &&
    typeof candidate.ddl === 'boolean'
  return valid ? (candidate as ExportOptionsMemory) : null
}

function loadPersisted(): PersistedState {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '') as Partial<PersistedState>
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
      exportOptions: parseExportOptions(parsed.exportOptions),
      exportDir: typeof parsed.exportDir === 'string' ? parsed.exportDir : '',
    }
  } catch {
    return defaults()
  }
}

export const useSettingsStore = defineStore('settings', {
  state: (): PersistedState => loadPersisted(),

  actions: {
    persist(): void {
      // Same guard as the workspace store: a failed write must not
      // break the action calling this.
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...this.$state }))
      } catch {
        // storage unavailable — the session state stands in
      }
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
      this.persist()
    },
  },
})
