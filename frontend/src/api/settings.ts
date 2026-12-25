/** Portable user preferences API (mirror of the Go settings service). */

import { rpc } from '@/api/rpc'

export interface ExportOptionsSettings {
  format: 'csv' | 'xlsx' | 'sql' | 'json'
  delimiter: ',' | ';' | '\t'
  null_literal: '\\N' | 'NULL' | 'EMPTY'
  header: boolean
  bom: boolean
  formula_guard: boolean
  encoding: 'utf-8' | 'gbk'
  records: 'compact' | 'indented'
  escape_non_ascii: boolean
  cell_type: 'numeric' | 'text'
  insert_verb: 'insert' | 'insert_ignore' | 'replace'
  batch_rows: number | null
  ddl: boolean
}

export interface AppSettings {
  version: number
  locale: '' | 'en' | 'zh'
  theme: 'light' | 'dark' | 'system'
  theme_pack: 'default' | 'monokai' | 'oneDark' | 'dracula' | 'solarizedLight' | 'solarizedDark'
  ui_scale: number
  font_mono: string
  font_sans: string
  data_font_size: number
  grid_line: number
  radius: 'standard' | 'compact'
  density: 'compact' | 'standard' | 'comfortable'
  filter_mode: 'visual' | 'sql'
  page_size: number
  null_style: 'italic-gray' | 'plain' | 'empty'
  row_stripe: boolean
  row_numbers: boolean
  header_type_icons: boolean
  header_types: boolean
  header_comments: boolean
  export_options: ExportOptionsSettings | null
}

export interface AppSettingsResult {
  exists: boolean
  settings: AppSettings
}

export function fetchAppSettings(): Promise<AppSettingsResult> {
  return rpc<AppSettingsResult>('settings.get')
}

export function saveAppSettings(settings: AppSettings): Promise<AppSettings> {
  return rpc<AppSettings>('settings.save', settings)
}
