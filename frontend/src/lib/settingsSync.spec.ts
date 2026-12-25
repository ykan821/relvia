import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const desktopFlag = vi.hoisted(() => ({ value: true }))
const fetchMock = vi.hoisted(() => vi.fn())
const saveMock = vi.hoisted(() => vi.fn())

vi.mock('@/api/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/rpc')>()
  return { ...actual, isDesktop: () => desktopFlag.value }
})

vi.mock('@/api/settings', () => ({
  fetchAppSettings: (...args: unknown[]) => fetchMock(...args),
  saveAppSettings: (...args: unknown[]) => saveMock(...args),
}))

import type { AppSettings } from '@/api/settings'
import { setThemeChoice, snapshotAppearance, useFontPrefs, useGridLine, useUiScale } from '@/lib/appearance'
import { currentLocale, setLocale } from '@/lib/i18n'
import {
  collectAppSettings,
  initSettingsSync,
  parseSettingsBackup,
  restoreSettingsBackup,
} from '@/lib/settingsSync'
import { useSettingsStore } from '@/stores/settings'

function makeMemoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, String(value))
      },
      removeItem: (key: string) => {
        map.delete(key)
      },
    },
  }
}

function serverSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    version: 1,
    locale: 'en',
    theme: 'dark',
    theme_pack: 'dracula',
    ui_scale: 120,
    font_mono: 'JetBrains Mono',
    font_sans: '',
    data_font_size: 14,
    grid_line: 0,
    radius: 'compact',
    density: 'compact',
    filter_mode: 'sql',
    page_size: 200,
    null_style: 'empty',
    row_stripe: true,
    row_numbers: true,
    header_type_icons: false,
    header_types: false,
    header_comments: false,
    export_options: {
      format: 'json',
      delimiter: ';',
      null_literal: 'NULL',
      header: false,
      bom: false,
      formula_guard: false,
      encoding: 'gbk',
      records: 'compact',
      escape_non_ascii: true,
      cell_type: 'text',
      insert_verb: 'replace',
      batch_rows: null,
      ddl: true,
    },
    ...overrides,
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('settingsSync', () => {
  let mem: ReturnType<typeof makeMemoryStorage>
  let stopSync: (() => void) | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    mem = makeMemoryStorage()
    vi.stubGlobal('localStorage', mem.storage)
    setActivePinia(createPinia())
    desktopFlag.value = true
    fetchMock.mockReset()
    saveMock.mockReset()
    saveMock.mockImplementation((payload: AppSettings) => Promise.resolve(payload))
    // Reset module-level singletons to known baseline before each case.
    setLocale('zh')
    setThemeChoice('system')
    useUiScale().setScale('100')
    useGridLine().setGridLine(100)
  })

  afterEach(async () => {
    stopSync?.()
    await vi.advanceTimersByTimeAsync(0)
    stopSync = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('migrates existing localStorage preferences once on desktop when server has no record and excludes exportDir', async () => {
    const store = useSettingsStore()
    store.setPageSize(500)
    store.setExportDir('D:\\exports')
    setThemeChoice('dark')
    fetchMock.mockResolvedValue({ exists: false, settings: serverSettings() })

    stopSync = initSettingsSync()
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(saveMock).toHaveBeenCalledTimes(1)
    const saved = saveMock.mock.calls[0]![0] as AppSettings
    expect(saved.theme).toBe('dark')
    expect(saved.page_size).toBe(500)
    expect(saved.locale).toBe('zh')
    expect('exportDir' in saved).toBe(false)
    expect('export_dir' in saved).toBe(false)
    expect(mem.map.get('relvia.exportDir')).toBe('D:\\exports')
    expect(mem.map.get('relvia.settings')).not.toContain('D:\\\\exports')
  })

  it('hydrates from server without echoing save, keeps exportDir, and ignores exportDir edits for backend sync', async () => {
    const store = useSettingsStore()
    store.setExportDir('C:\\local-exports')
    fetchMock.mockResolvedValue({ exists: true, settings: serverSettings() })

    stopSync = initSettingsSync()
    await flushMicrotasks()

    expect(currentLocale()).toBe('en')
    expect(snapshotAppearance()).toMatchObject({
      theme: 'dark',
      themePack: 'dracula',
      uiScale: 120,
      fontMono: 'JetBrains Mono',
      dataFontSize: 14,
      gridLine: 0,
      radius: 'compact',
      density: 'compact',
    })
    expect(store.pageSize).toBe(200)
    expect(store.headerTypes).toBe(false)
    expect(store.exportOptions?.batchRows).toBeNull()
    expect(store.exportDir).toBe('C:\\local-exports')

    // Hydration must not schedule a bounce-back save.
    vi.advanceTimersByTime(500)
    expect(saveMock).not.toHaveBeenCalled()

    // Machine-local exportDir updates stay in localStorage only.
    store.setExportDir('C:\\other-dir')
    vi.advanceTimersByTime(500)
    expect(saveMock).not.toHaveBeenCalled()
    expect(mem.map.get('relvia.exportDir')).toBe('C:\\other-dir')

    // Portable edits debounce into one backend save.
    store.setRowStripe(false)
    store.setPageSize(500)
    vi.advanceTimersByTime(200)
    expect(saveMock).toHaveBeenCalledTimes(1)
    expect((saveMock.mock.calls[0]![0] as AppSettings).page_size).toBe(500)
  })

  it('does not let a slow startup hydration overwrite a newer user edit', async () => {
    let resolveFetch!: (value: { exists: boolean; settings: AppSettings }) => void
    fetchMock.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve
      }),
    )

    stopSync = initSettingsSync()
    const store = useSettingsStore()
    store.setPageSize(500)

    resolveFetch({ exists: true, settings: serverSettings({ page_size: 200 }) })
    await flushMicrotasks()

    expect(store.pageSize).toBe(500)
  })

  it('retries a failed save and clears the pending snapshot only after success', async () => {
    fetchMock.mockResolvedValue({ exists: true, settings: serverSettings() })
    saveMock.mockRejectedValueOnce(new Error('offline'))
    stopSync = initSettingsSync()
    await flushMicrotasks()
    useSettingsStore().setPageSize(500)
    await vi.advanceTimersByTimeAsync(150)
    expect(mem.map.has('relvia.settings.pending')).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(saveMock).toHaveBeenCalledTimes(2)
    expect(saveMock).toHaveBeenLastCalledWith(expect.objectContaining({ page_size: 500 }))
    expect(mem.map.has('relvia.settings.pending')).toBe(false)
  })

  it('replays an unacknowledged snapshot on startup before accepting server state', async () => {
    mem.map.set('relvia.settings.pending', JSON.stringify(serverSettings({ page_size: 500 })))
    fetchMock.mockResolvedValue({ exists: true, settings: serverSettings() })
    stopSync = initSettingsSync()
    await vi.advanceTimersByTimeAsync(0)
    expect(useSettingsStore().pageSize).toBe(500)
    expect(saveMock).toHaveBeenCalledWith(expect.objectContaining({ page_size: 500 }))
    expect(mem.map.has('relvia.settings.pending')).toBe(false)
  })

  it('serializes backup restore behind an in-flight save', async () => {
    fetchMock.mockResolvedValue({ exists: true, settings: serverSettings() })
    let finish!: () => void
    saveMock.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    stopSync = initSettingsSync()
    await flushMicrotasks()
    useSettingsStore().setPageSize(500)
    vi.advanceTimersByTime(150)
    const restored = restoreSettingsBackup('{"page_size":200}')
    expect(saveMock).toHaveBeenCalledTimes(1)
    finish()
    await restored
    expect(saveMock).toHaveBeenCalledTimes(2)
    expect(saveMock).toHaveBeenLastCalledWith(expect.objectContaining({ page_size: 200 }))
  })

  it('flushes a debounced change on teardown', async () => {
    fetchMock.mockResolvedValue({ exists: true, settings: serverSettings() })
    stopSync = initSettingsSync()
    await flushMicrotasks()
    useSettingsStore().setPageSize(500)
    expect(mem.map.has('relvia.settings.pending')).toBe(true)
    stopSync()
    stopSync = null
    expect(saveMock).toHaveBeenCalledWith(expect.objectContaining({ page_size: 500 }))
  })

  it('validates font names before applying them and counts Unicode code points', () => {
    const name = '𠀀'.repeat(100)
    const { setFontPrefs } = useFontPrefs()
    setFontPrefs({ mono: name, sans: name + '字' })
    expect(snapshotAppearance()).toMatchObject({ fontMono: name, fontSans: '' })
    setFontPrefs({ mono: 'Bad";' })
    expect(snapshotAppearance().fontMono).toBe('')
  })

  it('never calls backend RPCs in unauthenticated browser mode', async () => {
    desktopFlag.value = false
    stopSync = initSettingsSync()

    const store = useSettingsStore()
    store.setPageSize(200)
    setThemeChoice('dark')
    setLocale('en')
    vi.advanceTimersByTime(500)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(saveMock).not.toHaveBeenCalled()
    expect(mem.map.get('relvia.theme')).toBe('dark')
    expect(mem.map.get('relvia.locale')).toBe('en')
  })

  it('rejects malformed or unrelated JSON backups and clamps/recovers valid backups per field', async () => {
    const store = useSettingsStore()
    store.setExportDir('E:\\keep-me')

    for (const invalid of [
      '',
      '{bad',
      'null',
      '[]',
      '{"name":"relvia","version":"1.0.0"}',
      '{"id":1,"email":"user@example.com"}',
    ]) {
      expect(parseSettingsBackup(invalid)).toBeNull()
      expect(await restoreSettingsBackup(invalid)).toBe(false)
    }
    expect(saveMock).not.toHaveBeenCalled()

    const messyBackup = JSON.stringify({
      version: 1,
      unknown_old_field: 'ignored',
      locale: 'en',
      theme: 'dark',
      theme_pack: 'retired',
      ui_scale: 240,
      font_mono: 'Bad"; color: red',
      font_sans: 'Inter',
      data_font_size: 4,
      grid_line: -10,
      page_size: 'huge',
      header_types: false,
      export_options: {
        format: 'sql',
        encoding: 'gbk',
        bom: true,
        batch_rows: 5000,
      },
    })

    expect(await restoreSettingsBackup(messyBackup)).toBe(true)
    expect(currentLocale()).toBe('en')
    expect(snapshotAppearance()).toMatchObject({
      theme: 'dark',
      themePack: 'default',
      uiScale: 150,
      fontMono: '',
      fontSans: 'Inter',
      dataFontSize: 10,
      gridLine: 0,
    })
    expect(store.pageSize).toBe(1000)
    expect(store.headerTypes).toBe(false)
    expect(store.headerComments).toBe(true)
    expect(store.exportOptions).toMatchObject({
      format: 'sql',
      encoding: 'gbk',
      bom: false,
      batchRows: 1000,
    })
    expect(store.exportDir).toBe('E:\\keep-me')
    expect(saveMock).toHaveBeenCalledTimes(1)
    expect(collectAppSettings().theme).toBe('dark')
  })

  it('migrates legacy exportDir out of relvia.settings into relvia.exportDir once', () => {
    mem.map.set(
      'relvia.settings',
      JSON.stringify({ pageSize: 500, exportDir: 'C:\\legacy-exports' }),
    )
    setActivePinia(createPinia())
    const store = useSettingsStore()

    expect(store.pageSize).toBe(500)
    expect(store.exportDir).toBe('C:\\legacy-exports')
    expect(mem.map.get('relvia.exportDir')).toBe('C:\\legacy-exports')

    store.setRowStripe(true)
    expect(mem.map.get('relvia.settings')).not.toContain('legacy-exports')
    expect(mem.map.get('relvia.exportDir')).toBe('C:\\legacy-exports')
  })
})
