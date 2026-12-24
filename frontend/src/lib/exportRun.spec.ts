// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The wire contract of the per-format options: only the
// non-default choices cross the wire — the server defaults cover the
// rest.

vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  })
})

vi.mock('@/api/query', () => ({
  exportRows: vi.fn().mockResolvedValue({ rows_written: 3, path: 'p' }),
}))
vi.mock('@/api/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/rpc')>()
  return { ...actual, isDesktop: vi.fn(() => true) }
})

import { exportRows } from '@/api/query'
import { exportToPath } from '@/lib/exportRun'
import type { QueryLease } from '@/lib/queryLease'

const exportRowsMock = vi.mocked(exportRows)
const lease: QueryLease = { run: (_id, call) => call() }

function runExport(format: 'xlsx' | 'sql', options?: Parameters<typeof exportToPath>[3]): Promise<unknown> {
  return exportToPath(
    lease,
    { conn_id: 'c1', schema: 'app', table: 'users', filename: 'app_users.xlsx' },
    format,
    options,
  )
}

describe('export wire options', () => {
  beforeEach(() => {
    exportRowsMock.mockClear()
  })

  it('exports the structured filter with the complete order of the table result', async () => {
    const filter = { kind: 'is_null', column: 'channel', negate: false } as const
    const order = [{ column: 'id', dir: 'asc' as const }]
    await exportToPath(lease, { conn_id: 'c', schema: 's', table: 't', filter, order }, 'xlsx')
    expect(exportRowsMock.mock.calls[0][0]).toMatchObject({ filter, order })
    expect(exportRowsMock.mock.calls[0][0].where).toBeUndefined()
  })

  it('the xlsx axis sends only the non-default cell typing', async () => {
    await runExport('xlsx', { xlsx: { cellType: 'text' } })
    expect(exportRowsMock.mock.calls[0][0].options).toEqual({ cell_type: 'text' })

    await runExport('xlsx')
    expect(exportRowsMock.mock.calls[1][0].options).toEqual({})
  })

  it('the sql axis sends only the non-default INSERT semantics', async () => {
    await runExport('sql', { sql: { insertVerb: 'replace', batchRows: 500, ddl: true } })
    expect(exportRowsMock.mock.calls[0][0].options).toEqual({
      insert_verb: 'replace',
      batch_rows: 500,
      ddl: true,
    })

    // The defaults (insert verb, no batch, no DDL) cross as an empty
    // set — the server defaults cover them.
    await runExport('sql', { sql: { insertVerb: 'insert', ddl: false } })
    expect(exportRowsMock.mock.calls[1][0].options).toEqual({})
  })
})
