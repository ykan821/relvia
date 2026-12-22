// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed, defineComponent, h, ref } from 'vue'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import type { StructureTab } from '@/stores/workspace'
import type { ColumnMeta } from '@/api/metadata'
import type { StructurePlan } from '@/api/structure'
import { invalidateColumns } from '@/api/metadata'
import { PLAN_DEBOUNCE_MS } from './useStructureEdit'

// happy-dom's localStorage clashes with the runner's file-backed one;
// the stub pins the locale and answers null for every other key (the
// workspace store's corrupted-state path must not trigger).
vi.stubGlobal('localStorage', {
  getItem: (key: string) => (key === 'relvia.locale' ? 'zh' : null),
  setItem: () => {},
  removeItem: () => {},
})

const { i18n } = await import('@/lib/i18n')
const { default: StructurePage } = await import('./StructurePage.vue')
const { useWorkspaceStore } = await import('@/stores/workspace')
const { isCheckboxEditor } = await import('@/components/grid/interaction/cellEditor')

/**
 * The structure page's write-verb wiring: UI entry → session action →
 * visible gate state. Coverage standard (three axes):
 *
 * 1. The write-verb inventory, one main-path anchor per verb — a
 *    proof the wire connects.
 * 2. Every entry guard each verb actually has, one case each,
 *    written first: a write verb's danger lives in its guards ("able
 *    when it should not be"). Guards shared by many verbs
 *    (editLocked, surfaceLocked) get one representative case.
 * 3. Bug sentinels: every fixed bug adds one case.
 *
 * Anchored here: the key toggle (order sentinel included), the null
 * toggle, the type cell's immediate publish, add column, delete selected
 * (both gates and the enabled path), apply (anchor, empty-draft
 * guard, plan-missing guard, plan-error guard, in-apply lock, the
 * stop click, the failure-keeps-buffer contract), discard, the unmount
 * stop path. The
 * indexes grid's block adds: the unique toggle (the current flag's
 * opposite), the kind's lowercase staging, the rename's wire form, the
 * parts text's parse-through, add index, delete selected (the gate
 * and the whole-grid drop).
 *
 * Known remainder, named: the grid's own template wiring (the real
 * click/input DOM bindings — machine specs cover the handlers, a
 * browser-level layer would cover the render; out of scope by the
 * project's no-browser-tooling ruling), the cell-menu verbs' run
 * wiring (their visible gate is anchored below), the
 * key-parts popover, fill/paste/clear wiring, the handle drag
 * reorder, the attribute form's staging wiring, the dock mirror, the
 * table comment. Their
 * semantics live in the headless specs; only their wiring is open.
 *
 * Not covered anywhere here: session semantics (the composable's
 * headless spec), server plan/apply semantics (the Go tests),
 * geometry (no layout engine in memory), read projections.
 *
 * The mocks: MSW intercepts /rpc at the HTTP boundary — the api
 * wrappers and the sessions run for real; the responses are typed
 * fixtures, and an unhandled request fails loudly. The Grid renders
 * as a stub whose expose carries the real host contract: editBlocked
 * derives from the real cellEditor/cellIcon mappings (not a
 * hand-rolled copy), and the selection accessors are wired to a
 * shared ref the tests drive.
 */

const currentColumns: ColumnMeta[] = [
  { name: 'id', type: 'int', nullable: false, is_primary: true, comment: '' },
  { name: 'label', type: 'varchar(50)', nullable: true, is_primary: false, comment: '' },
  { name: 'gen', type: 'int', nullable: true, is_primary: false, comment: '' },
]

const emptyPlan: StructurePlan = { statements: [], worst_tier: 'instant', confirm_hash: 'hash-1' }
const emptyApply = { statuses: [], applied: 0 }

/** The plan-grade base of the fixture table, mirroring what the
 *  metadata reads report for the display grids. */
const structureRead = {
  schema: 's',
  table: 't',
  options: {
    engine: 'InnoDB', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci',
    row_format: 'Dynamic', comment: 'the fixture',
  },
  primary_key: ['id'],
  columns: currentColumns.map((column) => ({
    name: column.name, type: column.type, nullable: column.nullable,
    comment: '', extra: (column as { extra?: string }).extra ?? '',
  })),
  indexes: [],
  foreign_keys: [],
  checks: [],
  triggers: [],
}

const captured = {
  plans: [] as Record<string, unknown>[],
  applies: [] as Record<string, unknown>[],
  cancels: [] as Record<string, unknown>[],
}

const rpcBody = async (request: Request): Promise<{ method: string; params: Record<string, unknown> }> =>
  (await request.json()) as { method: string; params: Record<string, unknown> }

const ok = (data: unknown) => HttpResponse.json({ ok: true, data })

const server = setupServer(
  http.post('*/rpc', async ({ request }) => {
    const body = await rpcBody(request)
    if (body.method === 'metadata.columns') {
      return ok(currentColumns)
    }
    if (body.method === 'metadata.table_info') {
      return ok({
        properties: [
          { name: 'Engine', value: 'InnoDB' },
          { name: 'Row format', value: 'Dynamic' },
          { name: 'Auto increment', value: '3' },
          { name: 'Charset', value: 'utf8mb4' },
          { name: 'Collation', value: 'utf8mb4_0900_ai_ci' },
          { name: 'Comment', value: 'the fixture' },
        ],
        indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
      })
    }
    if (body.method === 'structure.read') return ok(structureRead)
    if (body.method === 'structure.plan') {
      captured.plans.push(body.params)
      return ok(emptyPlan)
    }
    if (body.method === 'structure.apply') {
      captured.applies.push(body.params)
      return ok(emptyApply)
    }
    if (body.method === 'query.cancel') {
      captured.cancels.push(body.params)
      return ok({})
    }
    return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
  }),
)

const tab: StructureTab = {
  kind: 'structure',
  id: 'structure:c:s.t',
  connectionId: 'c',
  schema: 's',
  table: 't',
}

/** The Grid's stand-in: no scroller in memory, but the expose carries
 *  the host contract the machine reads through the engine. editBlocked
 *  reads the real editor/icon mappings (the same rule Grid.vue
 *  applies); the selection accessors answer from a shared ref the
 *  tests drive. */
const stubSelection = ref<{ row: number; column: number } | null>(null)

const GridStub = defineComponent({
  name: 'GridStub',
  props: {
    columns: { type: Array, default: () => [] },
    rows: { type: Array, default: () => [] },
    cellEditor: { type: Function, default: undefined },
    cellIcon: { type: Function, default: undefined },
  },
  setup(props, { expose }) {
    expose({
      viewport: null,
      headerHeight: '2rem',
      revealRow: () => {},
      slideRows: () => {},
      selectEditValue: () => {},
      clearFocus: () => {},
      stageEditValue: () => {},
      focusEditInput: () => {},
      focusViewport: () => {},
      scrollBy: () => {},
      scrollCellIntoView: () => {},
      editBlurExcused: () => false,
      resolveEdit: (_column: number, text: string) => text,
      ghostColumn: () => null,
      hoveredRow: () => -1,
      displayOrder: () => [],
      slotVisible: () => true,
      viewportRows: () => 0,
      viewportRect: () => null,
      topRenderedRow: () => -1,
      hitTest: () => null,
      selectedRows: computed(() => (stubSelection.value ? [stubSelection.value.row] : [])),
      focusedCell: computed(() => stubSelection.value),
      editBlocked: (column: number, row: number | null) => {
        const col = (props.columns as Array<{ name: string }> | undefined)?.[column]
        if (!col) return false
        if (row === null) {
          return isCheckboxEditor(props.cellEditor?.(col, null))
        }
        const value = (props.rows as unknown[][] | undefined)?.[row]?.[column] ?? null
        return (
          isCheckboxEditor(props.cellEditor?.(col, value as never)) ||
          props.cellIcon?.(col, value) != null
        )
      },
      focusDisplay: (row: number, column: number) =>
        String((props.rows as unknown[][] | undefined)?.[row]?.[column] ?? ''),
    })
    return () => h('div', { class: 'grid-stub' })
  },
})

const wrappers: VueWrapper[] = []

async function mountPage(): Promise<VueWrapper> {
  setActivePinia(createPinia())
  const wrapper = mount(StructurePage, {
    props: { tab },
    global: {
      plugins: [i18n],
      stubs: {
        Grid: GridStub,
        SqlTextView: { template: '<div class="sql-stub" />' },
      },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

interface Machine {
  clickCell(event: MouseEvent, row: number, column: number): void
  cellKeydown(event: KeyboardEvent): void
  editInput(event: Event): void
  contextMenuCell(
    event: MouseEvent,
    column: string,
    columnIndex: number,
    value: unknown,
    rowIndex: number,
  ): void
}

/** The fields grid's machine, through the page's setup state: the
 *  driving surface its own spec uses. */
function machineOf(wrapper: VueWrapper): Machine {
  return (wrapper.vm.$ as unknown as { setupState: { fieldsGrid: { handlers: Machine } } })
    .setupState.fieldsGrid.handlers
}

/** The column index by name — the tests never hardcode positions, so
 *  a column insertion cannot silently re-target the verbs. */
function columnIndex(wrapper: VueWrapper, name: string): number {
  const columns = (wrapper.vm.$ as unknown as { setupState: { structureColumns: Array<{ name: string }> } })
    .setupState.structureColumns
  const index = columns.findIndex((column) => column.name === name)
  if (index === -1) throw new Error(`column ${name} not found`)
  return index
}

/** The indexes grid's machine, through the page's setup state. */
function indexMachineOf(wrapper: VueWrapper): Machine {
  return (wrapper.vm.$ as unknown as { setupState: { indexGrid: { handlers: Machine } } })
    .setupState.indexGrid.handlers
}

/** The indexes grid's column slot by name — the verbs never hardcode
 *  positions. */
function indexOfColumn(wrapper: VueWrapper, name: string): number {
  const columns = (wrapper.vm.$ as unknown as { setupState: { indexColumns: Array<{ name: string }> } })
    .setupState.indexColumns
  const index = columns.findIndex((column) => column.name === name)
  if (index === -1) throw new Error(`column ${name} not found`)
  return index
}

function mouse(): MouseEvent {
  return {
    button: 0,
    buttons: 1,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    target: { closest: () => null },
    preventDefault: () => {},
  } as unknown as MouseEvent
}

function key(keyName: string): KeyboardEvent {
  return { key: keyName, preventDefault: () => {} } as unknown as KeyboardEvent
}

function textInput(value: string): Event {
  return { target: { value } } as unknown as Event
}

function verbButton(wrapper: VueWrapper, label: string) {
  // Portal surfaces (the Reka dialog, the cell menu) live in the real
  // document, outside the wrapper's subtree — the lookup spans both.
  const inWrapper = wrapper.findAll('button').find((button) => button.text().includes(label))
  if (inWrapper) return inWrapper
  const el = [...document.querySelectorAll('button')].find(
    (button) => button.textContent?.includes(label),
  )
  return el ? new DOMWrapper(el) : undefined
}

/** The dialog copy is portal'd to body — the wrapper never sees it. */
function bodyText(): string {
  return document.body.textContent ?? ''
}

function staged(wrapper: VueWrapper): boolean {
  // The commit verb's primary form is the staged state's one face:
  // the variant keys on the pending count directly — not on the
  // plan's landing (apply's own gate) — so it flips the moment
  // staging does. The variant reads the solid-fill token (--primary-fill).
  const apply = verbButton(wrapper, '提交')
  return apply !== undefined && apply.classes().includes('bg-(--primary-fill)/85')
}

async function settlePlan(): Promise<void> {
  // The staged edit's plan round trip, awaited on its own landing: the
  // captured plan count grows, or the debounce window closes with no
  // session ever arming a request (a guard's staging reached nothing).
  // A condition, not a sleep — the fixed-beat waits dominated this
  // file's wall time.
  const before = captured.plans.length
  const start = Date.now()
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    await flushPromises()
    if (captured.plans.length > before) return
    const elapsed = Date.now() - start
    if (elapsed > PLAN_DEBOUNCE_MS + 100 && !anyPlanning()) return
    if (elapsed > 2000) return
  }
}

/** Whether any mounted page session still runs its plan request. */
function anyPlanning(): boolean {
  return wrappers.some(
    (wrapper) =>
      (wrapper.vm.$ as unknown as { setupState: { edit?: { planning?: { value: boolean } } } })
        .setupState.edit?.planning?.value === true,
  )
}

/** The index grid's fixture: one existing secondary index (the grid
 *  shows secondary indexes only — PRIMARY never renders a row).
 *  Installed per test; the base mock's table_info carries PRIMARY
 *  alone. */
function withSecondaryIndex(): void {
  server.use(
    http.post('*/rpc', async ({ request }) => {
      const body = await rpcBody(request)
      if (body.method === 'metadata.columns') return ok(currentColumns)
      if (body.method === 'metadata.table_info') {
        return ok({
          properties: [],
          indexes: [
            { name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' },
            { name: 'idx_label', columns: ['label'], unique: false, kind: 'BTREE' },
          ],
        })
      }
      if (body.method === 'structure.plan') {
        captured.plans.push(body.params)
        return ok(emptyPlan)
      }
      if (body.method === 'structure.apply') {
        captured.applies.push(body.params)
        return ok(emptyApply)
      }
      if (body.method === 'structure.read') return ok(structureRead)
      return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
    }),
  )
}

/** The tab strip's indexes pill — the indexes grid mounts on it. */
async function openIndexesTab(wrapper: VueWrapper): Promise<void> {
  const pill = wrapper.findAll('button').find((button) => button.text() === '索引')
  if (!pill) throw new Error('the indexes pill not found')
  await pill.trigger('mousedown')
  await flushPromises()
}

/** The plan payload's last index row, settled through the real
 *  debounce. */
async function lastIndexRow(): Promise<Record<string, unknown> | undefined> {
  await settlePlan()
  return (captured.plans.at(-1)?.indexes as Array<Record<string, unknown>> | undefined)?.at(-1)
}

beforeEach(() => {
  stubSelection.value = null
  captured.plans.length = 0
  captured.applies.length = 0
  captured.cancels.length = 0
  invalidateColumns(tab.connectionId, tab.schema, tab.table)
  server.listen({ onUnhandledRequest: 'error' })
})

afterEach(async () => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  invalidateColumns(tab.connectionId, tab.schema, tab.table)
  // Drain the strays before the server closes under them — an
  // in-flight fetch at close reads as an unhandled rejection. The
  // unmount itself cancels the pending debounce (the session's scope
  // disposal); an already-firing request waits out its landing.
  const deadline = Date.now() + 500
  while (Date.now() < deadline && anyPlanning()) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  await flushPromises()
  server.resetHandlers()
  server.close()
})

describe('the tab strip', () => {
  it('carries the tablist semantics; selection follows the pressed pill', async () => {
    const wrapper = await mountPage()
    const triggers = wrapper.findAll('[role="tab"]')
    expect(wrapper.find('[role="tablist"]').exists()).toBe(true)
    expect(triggers).toHaveLength(6)
    expect(triggers[0].attributes('aria-selected')).toBe('true')
    await triggers[1].trigger('mousedown')
    await flushPromises()
    expect(triggers[1].attributes('aria-selected')).toBe('true')
    expect(triggers[0].attributes('aria-selected')).toBe('false')
  })
})

describe('the fields grid write verbs', () => {
  it('an empty draft keeps apply disabled — nothing staged, nothing to commit', async () => {
    const wrapper = await mountPage()
    expect(verbButton(wrapper, '提交')!.attributes('disabled')).toBeDefined()
  })

  it('the key cell stages primary membership; apply turns primary', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
  })

  it('the primary key order follows the toggling order (the plan payload carries it)', async () => {
    const wrapper = await mountPage()
    const machine = machineOf(wrapper)
    const key = columnIndex(wrapper, 'Key')
    machine.clickCell(mouse(), 2, key) // gen claimed first
    machine.clickCell(mouse(), 1, key) // label claimed second
    await settlePlan()
    const last = captured.plans.at(-1)
    expect(last?.primary_columns).toEqual(['id', 'gen', 'label'])
  })

  it('the null cell of a primary member is a locked display — the toggle lands nothing', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 0, columnIndex(wrapper, 'Null'))
    await flushPromises()
    expect(staged(wrapper)).toBe(false)
  })

  it('the null cell stages nullability off the key rows', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Null'))
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
  })

  it('the type cell publishes immediately while typing — apply turns primary before the commit', async () => {
    const wrapper = await mountPage()
    const machine = machineOf(wrapper)
    machine.clickCell(mouse(), 1, columnIndex(wrapper, 'Type'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('varchar(255)'))
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
  })

  it('the add column verb stages a fresh row; the plan carries it', async () => {
    const wrapper = await mountPage()
    await verbButton(wrapper, '添加列')!.trigger('click')
    await settlePlan()
    expect(staged(wrapper)).toBe(true)
    const last = captured.plans.at(-1)
    expect((last?.columns as Array<{ name: string }> | undefined)?.at(-1)?.name).toBe('')
  })

  it('delete selected starts disabled — no selection to delete', async () => {
    const wrapper = await mountPage()
    const remove = verbButton(wrapper, '删除字段')
    expect(remove).toBeDefined()
    expect(remove!.attributes('disabled')).toBeDefined()
  })

  it('delete selected with a selection stages the drop', async () => {
    const wrapper = await mountPage()
    stubSelection.value = { row: 1, column: 0 }
    await flushPromises()
    const remove = verbButton(wrapper, '删除字段')
    expect(remove!.attributes('disabled')).toBeUndefined()
    await remove!.trigger('click')
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
  })

  it('discard reverts the staged draft; apply dims back', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
    const discard = verbButton(wrapper, '放弃')!
    expect(discard.attributes('title')).toBe('放弃当前页签的全部未提交修改')
    expect(discard.attributes('aria-label')).toBe(discard.attributes('title'))
    await discard.trigger('click')
    await flushPromises()
    expect(staged(wrapper)).toBe(false)
  })

  it('apply unlocks once the plan lands; the commit carries the plan hash', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    const apply = verbButton(wrapper, '提交')
    expect(apply!.attributes('disabled')).toBeUndefined() // the gate opened
    await apply!.trigger('click')
    await flushPromises()
    const commit = captured.applies.at(-1)
    expect(commit?.confirm_hash).toBe('hash-1')
  })

  it('a missing plan keeps apply locked — the click commits nothing', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'structure.plan') {
          return HttpResponse.json({ ok: false, error: { code: 'structure.plan_failed' } })
        }
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    const apply = verbButton(wrapper, '提交')
    expect(apply!.attributes('disabled')).toBeDefined()
    await apply!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBe(0)
  })

  it('a failed load locks the surface: the error shows and staging lands nothing', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') {
          return HttpResponse.json({ ok: false, error: { code: 'metadata.columns_failed' } })
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    expect(wrapper.text()).not.toContain('varchar(50)') // the grid never got rows
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await flushPromises()
    expect(staged(wrapper)).toBe(false)
  })

  it('a failed apply keeps the staged draft — the retry contract', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          return HttpResponse.json({ ok: false, error: { code: 'structure.apply_failed' } })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(emptyPlan)
        }
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBeGreaterThan(0)
    expect(staged(wrapper)).toBe(true) // the buffer survives for the retry
    // the standing line now reads the failure (the idle line is empty)
    const workspace = useWorkspaceStore()
    expect(workspace.tabReadout[tab.id]?.text).not.toBe('')
  })

  it('a failed status in the result reads its raw reason verbatim — the params.detail.code chain', async () => {
    const rawReason = 'Error 1075: Incorrect table definition; there can be only one auto column'
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          // The failed statement's coded shape the edit channel uses:
          // reason first, then detail, then code — the readout shows
          // the first present one.
          return ok({
            statuses: [
              { index: 0, status: 'applied' },
              { index: 1, status: 'failed', error: { code: 'query.apply_failed', params: { reason: rawReason, where: '2' } } },
            ],
            applied: 1,
          })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(emptyPlan)
        }
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    expect(useWorkspaceStore().tabReadout[tab.id]?.text).toContain('1075') // the raw reason, unwrapped
    // A payload without params falls back to the error detail verbatim.
    // The first run applied one step, so its reload cleaned the draft —
    // stage again, settle the re-plan, then submit the second run.
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'structure.apply') {
          return ok({
            statuses: [{ index: 0, status: 'failed', error: { code: 'query.apply_failed', detail: 'the plain phrasing' } }],
            applied: 0,
          })
        }
        if (body.method === 'structure.plan') return ok(emptyPlan)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    expect(useWorkspaceStore().tabReadout[tab.id]?.text).toContain('the plain phrasing')
  })

  it('during an apply the editing verbs lock; the stop click cancels the query', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'structure.apply') {
          await new Promise((resolve) => setTimeout(resolve, 300))
          return ok(emptyApply)
        }
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(emptyPlan)
        }
        if (body.method === 'query.cancel') {
          captured.cancels.push(body.params)
          return ok({})
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    const commit = verbButton(wrapper, '提交')!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(verbButton(wrapper, '停止')).toBeDefined()
    expect(verbButton(wrapper, '添加列')!.attributes('disabled')).toBeDefined()
    // The tab strip's pin rides attribute fallthrough through the
    // reka render chain — a primitive upgrade that drops it would let
    // a running apply accept mouse tab switches again.
    const tablist = wrapper.find('[role="tablist"]')
    expect(tablist.classes()).toContain('pointer-events-none')
    await verbButton(wrapper, '停止')!.trigger('click')
    await flushPromises()
    expect(captured.cancels.length).toBeGreaterThan(0)
    await commit
    await flushPromises()
  })

  it('unmounting mid-apply stops the in-flight query', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'structure.apply') {
          await new Promise((resolve) => setTimeout(resolve, 300))
          return ok(emptyApply)
        }
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(emptyPlan)
        }
        if (body.method === 'query.cancel') {
          captured.cancels.push(body.params)
          return ok({})
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    const commit = verbButton(wrapper, '提交')!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 60))
    wrapper.unmount()
    await flushPromises()
    expect(captured.cancels.length).toBeGreaterThan(0)
    await commit.catch(() => {})
    await flushPromises()
  })
})

describe("the cell menu's visible wiring", () => {
  it("a clean draft's cell menu lists the gated row verbs beside copy", async () => {
    const wrapper = await mountPage()
    const machine = machineOf(wrapper)
    machine.contextMenuCell(mouse(), 'Comment', columnIndex(wrapper, 'Comment'), 'x', 1)
    await flushPromises()
    const items = wrapper
      .findAllComponents({ name: 'UiPopoverItem' })
      .map((item) => item.text())
    // The availability gate's polarity: the staging entries show while
    // the surface is editable, not the reverse.
    expect(items).toContain('粘贴')
    expect(items).toContain('添加字段')
    expect(items).toContain('插入字段')
    expect(items).toContain('删除字段')
    expect(items).not.toContain('恢复字段') // a clean draft stages nothing to revert
  })

  it('a locked surface opens no menu at all', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') {
          return HttpResponse.json({ ok: false, error: { code: 'metadata.columns_failed' } })
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    const machine = machineOf(wrapper)
    machine.contextMenuCell(mouse(), 'Comment', columnIndex(wrapper, 'Comment'), 'x', 1)
    await flushPromises()
    expect(wrapper.findAllComponents({ name: 'UiPopoverItem' })).toHaveLength(0)
  })
})

describe('the indexes grid write verbs', () => {
  it("the unique cell stages the current flag's opposite; the plan carries it", async () => {
    withSecondaryIndex()
    const wrapper = await mountPage()
    await openIndexesTab(wrapper)
    const machine = indexMachineOf(wrapper)
    const unique = indexOfColumn(wrapper, 'Unique')
    machine.clickCell(mouse(), 0, unique)
    const row = await lastIndexRow()
    expect(row?.unique).toBe(true) // the current flag reads false; the first flip stages true
    machine.clickCell(mouse(), 0, unique)
    const flipped = await lastIndexRow()
    expect(flipped?.unique).toBe(false) // the second flip reads the staged value, not the current one
  })

  it("the kind cell stages the wire's lowercase word", async () => {
    withSecondaryIndex()
    const wrapper = await mountPage()
    await openIndexesTab(wrapper)
    const machine = indexMachineOf(wrapper)
    machine.clickCell(mouse(), 0, indexOfColumn(wrapper, 'Kind'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('HASH'))
    const row = await lastIndexRow()
    expect(row?.kind).toBe('hash')
  })

  it('the name cell stages a rename; origin and the new name ride together', async () => {
    withSecondaryIndex()
    const wrapper = await mountPage()
    await openIndexesTab(wrapper)
    const machine = indexMachineOf(wrapper)
    machine.clickCell(mouse(), 0, indexOfColumn(wrapper, 'Name'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('idx_renamed'))
    const row = await lastIndexRow()
    expect(row?.origin).toBe('idx_label')
    expect(row?.name).toBe('idx_renamed')
  })

  it('the parts cell stages as text; the plan carries the parsed parts', async () => {
    withSecondaryIndex()
    const wrapper = await mountPage()
    await openIndexesTab(wrapper)
    const machine = indexMachineOf(wrapper)
    machine.clickCell(mouse(), 0, indexOfColumn(wrapper, 'Columns'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('label(10) DESC, id'))
    const row = await lastIndexRow()
    expect(row?.parts).toMatchObject([
      { column: 'label', prefix: 10, desc: true },
      { column: 'id' },
    ])
  })

  it('the add index verb stages a fresh row; the plan carries the unclaimed origin', async () => {
    withSecondaryIndex()
    const wrapper = await mountPage()
    await openIndexesTab(wrapper)
    await verbButton(wrapper, '添加索引')!.trigger('click')
    const row = await lastIndexRow()
    expect(staged(wrapper)).toBe(true)
    expect(row?.origin).toBe('')
    expect(row?.name).toBe('')
  })

  it('delete selected starts disabled — no selection to delete', async () => {
    withSecondaryIndex()
    const wrapper = await mountPage()
    await openIndexesTab(wrapper)
    const remove = verbButton(wrapper, '删除索引')
    expect(remove).toBeDefined()
    expect(remove!.attributes('disabled')).toBeDefined()
  })

  it("delete selected with a selection stages the drop; the plan's target set loses the index", async () => {
    withSecondaryIndex()
    const wrapper = await mountPage()
    await openIndexesTab(wrapper)
    stubSelection.value = { row: 0, column: 0 }
    await flushPromises()
    const remove = verbButton(wrapper, '删除索引')
    expect(remove!.attributes('disabled')).toBeUndefined()
    await remove!.trigger('click')
    await settlePlan()
    expect(staged(wrapper)).toBe(true)
    expect(captured.plans.at(-1)?.indexes).toEqual([])
  })
})

describe('the foreign keys grid write verbs', () => {
  /** The fk grid's fixture: one existing constraint; installed per test. */
  function withForeignKey(): number {
    const marker = captured.plans.length
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({
            properties: [],
            indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
            foreign_key_constraints: [
              {
                name: 'fk_label',
                columns: ['label'],
                ref_table: 'other',
                ref_columns: ['id'],
                on_update: 'NO ACTION',
                on_delete: 'NO ACTION',
              },
            ],
          })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(emptyPlan)
        }
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          return ok(emptyApply)
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    return marker
  }

  async function openForeignKeysTab(wrapper: VueWrapper): Promise<void> {
    const pill = wrapper.findAll('button').find((button) => button.text() === '外键')
    if (!pill) throw new Error('the foreign keys pill not found')
    await pill.trigger('mousedown')
    await flushPromises()
  }

  function fkMachineOf(wrapper: VueWrapper): Machine {
    return (wrapper.vm.$ as unknown as { setupState: { fkGrid: { handlers: Machine } } })
      .setupState.fkGrid.handlers
  }

  function fkColumnSlot(wrapper: VueWrapper, name: string): number {
    const columns = (wrapper.vm.$ as unknown as { setupState: { fkColumns: Array<{ name: string }> } })
      .setupState.fkColumns
    const index = columns.findIndex((column) => column.name === name)
    if (index === -1) throw new Error(`column ${name} not found`)
    return index
  }

  /** The block's own last plan's final fk row — the marker keeps a
   *  leftover plan from a previous test out of the read. */
  async function lastFkRow(marker: number): Promise<Record<string, unknown> | undefined> {
    await settlePlan()
    const own = captured.plans.slice(marker)
    return (own.at(-1)?.foreign_keys as Array<Record<string, unknown>> | undefined)?.at(-1)
  }

  it('the add verb stages a fresh row; the plan carries the unclaimed origin', async () => {
    const marker = withForeignKey()
    const wrapper = await mountPage()
    await openForeignKeysTab(wrapper)
    await verbButton(wrapper, '添加外键')!.trigger('click')
    const row = await lastFkRow(marker)
    expect(staged(wrapper)).toBe(true)
    expect(row?.origin).toBe('')
    expect(row?.columns).toEqual([])
  })

  it('the reference cell stages its text; the plan carries the parsed reference', async () => {
    const marker = withForeignKey()
    const wrapper = await mountPage()
    await openForeignKeysTab(wrapper)
    const machine = fkMachineOf(wrapper)
    machine.clickCell(mouse(), 0, fkColumnSlot(wrapper, 'Reference'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('other(tenant_id)'))
    const row = await lastFkRow(marker)
    expect(row?.ref_table).toBe('other')
    expect(row?.ref_columns).toEqual(['tenant_id'])
  })

  it('the action cell stages the wire word; the current value carries untouched', async () => {
    const marker = withForeignKey()
    const wrapper = await mountPage()
    await openForeignKeysTab(wrapper)
    const machine = fkMachineOf(wrapper)
    machine.clickCell(mouse(), 0, fkColumnSlot(wrapper, 'On Delete'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('CASCADE'))
    const row = await lastFkRow(marker)
    expect(row?.on_delete).toBe('cascade')
    expect(row?.on_update).toBe('') // the untouched side stays empty (the current value carries)
  })

  it('the name cell stages a rename; origin and the new name ride together', async () => {
    const marker = withForeignKey()
    const wrapper = await mountPage()
    await openForeignKeysTab(wrapper)
    const machine = fkMachineOf(wrapper)
    machine.clickCell(mouse(), 0, fkColumnSlot(wrapper, 'Name'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('fk_renamed'))
    const row = await lastFkRow(marker)
    expect(row?.origin).toBe('fk_label')
    expect(row?.name).toBe('fk_renamed')
  })

  it('the columns cell stages a single pick through the combobox text', async () => {
    const marker = withForeignKey()
    const wrapper = await mountPage()
    await openForeignKeysTab(wrapper)
    const machine = fkMachineOf(wrapper)
    machine.clickCell(mouse(), 0, fkColumnSlot(wrapper, 'Columns'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('gen'))
    const row = await lastFkRow(marker)
    expect(row?.columns).toEqual(['gen']) // the current pick 'label' would be an echo — zero changes
  })

  it('delete selected starts disabled; a selection stages the whole-grid drop', async () => {
    const marker = withForeignKey()
    const wrapper = await mountPage()
    await openForeignKeysTab(wrapper)
    const remove = verbButton(wrapper, '删除外键')
    expect(remove).toBeDefined()
    expect(remove!.attributes('disabled')).toBeDefined()

    stubSelection.value = { row: 0, column: 0 }
    await flushPromises()
    expect(remove!.attributes('disabled')).toBeUndefined()
    await remove!.trigger('click')
    await settlePlan()
    expect(staged(wrapper)).toBe(true)
    expect(captured.plans.slice(marker).at(-1)?.foreign_keys).toEqual([]) // the target set empties
  })
})

describe('the checks grid write verbs', () => {
  /** The checks grid's fixture: one existing constraint; installed per test. */
  function withCheck(): number {
    const marker = captured.plans.length
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({
            properties: [],
            indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
            check_constraints: [
              {
                name: 'orders_chk_1',
                expression: '`total` >= 0',
                enforced: true,
              },
            ],
          })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(emptyPlan)
        }
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          return ok(emptyApply)
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    return marker
  }

  async function openChecksTab(wrapper: VueWrapper): Promise<void> {
    const pill = wrapper.findAll('button').find((button) => button.text() === '检查')
    if (!pill) throw new Error('the checks pill not found')
    await pill.trigger('mousedown')
    await flushPromises()
  }

  function checkMachineOf(wrapper: VueWrapper): Machine {
    return (wrapper.vm.$ as unknown as { setupState: { checkGrid: { handlers: Machine } } })
      .setupState.checkGrid.handlers
  }

  function checkColumnSlot(wrapper: VueWrapper, name: string): number {
    const columns = (wrapper.vm.$ as unknown as { setupState: { checkColumns: Array<{ name: string }> } })
      .setupState.checkColumns
    const index = columns.findIndex((column) => column.name === name)
    if (index === -1) throw new Error(`column ${name} not found`)
    return index
  }

  /** The block's own last plan's final check row — the marker keeps a
   *  leftover plan from a previous test out of the read. */
  async function lastCheckRow(marker: number): Promise<Record<string, unknown> | undefined> {
    await settlePlan()
    const own = captured.plans.slice(marker)
    return (own.at(-1)?.checks as Array<Record<string, unknown>> | undefined)?.at(-1)
  }

  it('the tab renders the grid, not the placeholder; the add verb stages a fresh row', async () => {
    const marker = withCheck()
    const wrapper = await mountPage()
    await openChecksTab(wrapper)
    expect(wrapper.text()).not.toContain('structure.comingSoon')
    await verbButton(wrapper, '添加检查')!.trigger('click')
    const row = await lastCheckRow(marker)
    expect(staged(wrapper)).toBe(true)
    expect(row?.origin).toBe('')
    expect(row?.enforced).toBeUndefined() // the untouched word rides absent
  })

  it('the expression cell stages its text; the plan carries the trimmed condition', async () => {
    const marker = withCheck()
    const wrapper = await mountPage()
    await openChecksTab(wrapper)
    const machine = checkMachineOf(wrapper)
    machine.clickCell(mouse(), 0, checkColumnSlot(wrapper, 'Expression'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('`total` > 0'))
    const row = await lastCheckRow(marker)
    expect(row?.expression).toBe('`total` > 0')
    expect(row?.origin).toBe('orders_chk_1')
  })

  it('delete selected starts disabled; a selection stages the whole-grid drop', async () => {
    const marker = withCheck()
    const wrapper = await mountPage()
    await openChecksTab(wrapper)
    const remove = verbButton(wrapper, '删除检查')
    expect(remove).toBeDefined()
    expect(remove!.attributes('disabled')).toBeDefined()

    stubSelection.value = { row: 0, column: 0 }
    await flushPromises()
    expect(remove!.attributes('disabled')).toBeUndefined()
    await remove!.trigger('click')
    await settlePlan()
    expect(staged(wrapper)).toBe(true)
    expect(captured.plans.slice(marker).at(-1)?.checks).toEqual([]) // the target set empties
  })

  it("the enforced cell toggles the current flag's opposite; flipping back un-stages", async () => {
    const marker = withCheck()
    const wrapper = await mountPage()
    await openChecksTab(wrapper)
    const machine = checkMachineOf(wrapper)
    const enforced = checkColumnSlot(wrapper, 'Enforced')
    machine.clickCell(mouse(), 0, enforced) // the current flag reads true; the first flip stages false
    const row = await lastCheckRow(marker)
    expect(row?.enforced).toBe(false)
    expect(row?.origin).toBe('orders_chk_1')
    machine.clickCell(mouse(), 0, enforced) // the second flip reads the stage, not the current flag
    await settlePlan()
    const draft = (
      wrapper.vm.$ as unknown as {
        setupState: { edit: { checkDraft: { value: Array<{ enforced: boolean | null }> } } }
      }
    ).setupState.edit.checkDraft.value
    expect(draft[0]?.enforced).toBe(true) // the toggle read the staged false, not the current true
    expect(staged(wrapper)).toBe(false) // back at the current value, the diff reads clean — no plan
  })
})

describe('the triggers grid write verbs', () => {
  /** The triggers grid's fixture: one existing trigger; installed per test. */
  function withTrigger(): number {
    const marker = captured.plans.length
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({
            properties: [],
            indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
            triggers: [
              {
                name: 'orders_trg_1',
                timing: 'BEFORE',
                event: 'INSERT',
                body: 'SET NEW.total = 0',
              },
            ],
          })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(emptyPlan)
        }
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          return ok(emptyApply)
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    return marker
  }

  async function openTriggersTab(wrapper: VueWrapper): Promise<void> {
    const pill = wrapper.findAll('button').find((button) => button.text() === '触发器')
    if (!pill) throw new Error('the triggers pill not found')
    await pill.trigger('mousedown')
    await flushPromises()
  }

  function triggerMachineOf(wrapper: VueWrapper): Machine {
    return (wrapper.vm.$ as unknown as { setupState: { triggerGrid: { handlers: Machine } } })
      .setupState.triggerGrid.handlers
  }

  function triggerColumnSlot(wrapper: VueWrapper, name: string): number {
    const columns = (wrapper.vm.$ as unknown as {
      setupState: { triggerColumns: Array<{ name: string }> }
    }).setupState.triggerColumns
    const index = columns.findIndex((column) => column.name === name)
    if (index === -1) throw new Error(`column ${name} not found`)
    return index
  }

  /** The block's own last plan's final trigger row — the marker keeps
   *  a stray plan from a previous test out of the read. */
  async function lastTriggerRow(marker: number): Promise<Record<string, unknown> | undefined> {
    await settlePlan()
    const own = captured.plans.slice(marker)
    return (own.at(-1)?.triggers as Array<Record<string, unknown>> | undefined)?.at(-1)
  }

  it('the tab renders the grid, not the placeholder; the add verb stages a fresh row', async () => {
    const marker = withTrigger()
    const wrapper = await mountPage()
    await openTriggersTab(wrapper)
    expect(wrapper.text()).not.toContain('structure.comingSoon')
    await verbButton(wrapper, '添加触发器')!.trigger('click')
    const row = await lastTriggerRow(marker)
    expect(staged(wrapper)).toBe(true)
    expect(row?.origin).toBe('')
    expect(row?.timing).toBe('')
    expect(row?.event).toBe('')
    expect(row?.body).toBe('')
  })

  it('the word cells stage the canonical words; the definition cell stages its text', async () => {
    const marker = withTrigger()
    const wrapper = await mountPage()
    await openTriggersTab(wrapper)
    const machine = triggerMachineOf(wrapper)
    machine.clickCell(mouse(), 0, triggerColumnSlot(wrapper, 'Timing'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('  after  '))
    machine.clickCell(mouse(), 0, triggerColumnSlot(wrapper, 'Definition'))
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('  SET NEW.total = 1  '))
    const row = await lastTriggerRow(marker)
    expect(row?.timing).toBe('AFTER') // the word stages canonical upper-case
    expect(row?.body).toBe('SET NEW.total = 1') // the payload trims at the boundary
    expect(row?.origin).toBe('orders_trg_1')
  })

  it('delete selected starts disabled; a selection stages the whole-grid drop', async () => {
    const marker = withTrigger()
    const wrapper = await mountPage()
    await openTriggersTab(wrapper)
    const remove = verbButton(wrapper, '删除触发器')
    expect(remove).toBeDefined()
    expect(remove!.attributes('disabled')).toBeDefined()

    stubSelection.value = { row: 0, column: 0 }
    await flushPromises()
    expect(remove!.attributes('disabled')).toBeUndefined()
    await remove!.trigger('click')
    await settlePlan()
    expect(staged(wrapper)).toBe(true)
    expect(captured.plans.slice(marker).at(-1)?.triggers).toEqual([]) // the target set empties
  })
})

describe('the options form tab', () => {
  async function openOptionsTab(wrapper: VueWrapper): Promise<void> {
    const pill = wrapper.findAll('button').find((button) => button.text() === '选项')
    if (!pill) throw new Error('the options pill not found')
    await pill.trigger('mousedown')
    await flushPromises()
  }

  /** The page's own state handle — the form's rows and staging funnel
   *  through the page's bindings (the form component itself renders
   *  for real; only the Grid is stubbed). */
  function optionsState(wrapper: VueWrapper): {
    onOptionStage: (field: string, value: string) => void
    optionValues: { engine: string; rowFormat: string; autoIncrement: string; comment: string }
  } {
    return (wrapper.vm.$ as unknown as {
      setupState: {
        onOptionStage: (field: string, value: string) => void
        optionValues: { engine: string; rowFormat: string; autoIncrement: string; comment: string }
      }
    }).setupState
  }

  it('renders the form, not the placeholder; a staged option reaches the plan payload', async () => {
    const marker = captured.plans.length
    const wrapper = await mountPage()
    await openOptionsTab(wrapper)
    expect(wrapper.text()).not.toContain('structure.comingSoon')
    expect(wrapper.text()).toContain('引擎')
    expect(wrapper.text()).toContain('自增计数')

    optionsState(wrapper).onOptionStage('rowFormat', 'compact')
    await settlePlan()
    const payload = captured.plans.slice(marker).at(-1)
    expect(payload?.row_format).toBe('COMPACT') // the word stages canonical upper-case
    expect(payload?.engine).toBeUndefined() // untouched fields stay in the wire's absent form
  })

  it('a locked surface consumes the staging funnel', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return HttpResponse.json({ ok: false, error: { code: 'driver.query_failed' } })
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    await openOptionsTab(wrapper)
    const marker = captured.plans.length
    optionsState(wrapper).onOptionStage('engine', 'MyISAM')
    await settlePlan()
    expect(captured.plans.length).toBe(marker) // a failed load holds the verbs
    expect(optionsState(wrapper).optionValues.engine).toBe('') // the baseline stands
  })
})

describe('the drop confirm gate', () => {
  /** The plan fixture with one drop statement — the confirm is an
   *  intent guard on removal gestures, keyed to the statement's drop
   *  kind, not to the wire's data_loss grade. */
  const lossPlan: StructurePlan = {
    statements: [
      { kind: 'drop', column: 'label', sql: 'ALTER TABLE `s`.`t` DROP COLUMN `label`;', tier: 'data_loss' },
    ],
    worst_tier: 'data_loss',
    confirm_hash: 'hash-loss',
  }

  function withLossPlan(): void {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok(lossPlan)
        }
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          return ok(emptyApply)
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
  }

  it('warns beside the commit verbs and holds apply behind the confirm', async () => {
    withLossPlan()
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    expect(wrapper.text()).toContain('包含可能丢数据的操作') // the warn sits by the verbs
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBe(0) // the confirm holds the run
    expect(bodyText()).toContain('确认执行') // the dialog reads its title
    await verbButton(wrapper, '执行')!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBe(1) // the confirm's verb runs the same apply
    expect(captured.applies.at(-1)?.confirm_hash).toBe('hash-loss')
  })

  it('an instant plan applies without the confirm — the gate opens only on a removal', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    expect(wrapper.text()).not.toContain('包含可能丢数据的操作')
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBe(1)
    expect(bodyText()).not.toContain('确认执行')
  })

  it('a data_loss grade without a drop clause applies without the confirm', async () => {
    // The wire keeps grading silent rewrites as data_loss; the confirm
    // follows the removal gesture, not the grade.
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.plan') {
          return ok({
            statements: [
              { kind: 'modify', sql: 'ALTER TABLE `s`.`t` MODIFY COLUMN `name` varchar(30);', tier: 'data_loss' },
            ],
            worst_tier: 'data_loss',
            confirm_hash: 'hash-narrow',
          })
        }
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          return ok(emptyApply)
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    expect(wrapper.text()).not.toContain('包含可能丢数据的操作')
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBe(1)
    expect(bodyText()).not.toContain('确认执行')
  })

  it('cancel closes the confirm and commits nothing; Esc does the same', async () => {
    withLossPlan()
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    await verbButton(wrapper, '取消')!.trigger('click')
    await flushPromises()
    expect(bodyText()).not.toContain('确认执行')
    expect(captured.applies.length).toBe(0)

    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    // The dialog's escape listener rides the window (reka's own
    // target); dispatching on document never reaches it in happy-dom.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(bodyText()).not.toContain('确认执行')
    expect(captured.applies.length).toBe(0)
  })

  it('a plan that moved while the dialog stood never runs — the confirm names the plan it answered', async () => {
    // The plan the dialog answers to (hash A) is replaced by a fresh
    // one (hash B) while the dialog stands: the user's yes named A,
    // so the run refuses — the same notice as any refused submit.
    let planHash = 'hash-loss'
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = await rpcBody(request)
        if (body.method === 'metadata.columns') return ok(currentColumns)
        if (body.method === 'metadata.table_info') {
          return ok({ properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] })
        }
        if (body.method === 'structure.plan') {
          captured.plans.push(body.params)
          return ok({ ...lossPlan, confirm_hash: planHash })
        }
        if (body.method === 'structure.apply') {
          captured.applies.push(body.params)
          return ok(emptyApply)
        }
        if (body.method === 'structure.read') return ok(structureRead)
        return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, columnIndex(wrapper, 'Key'))
    await settlePlan()
    await verbButton(wrapper, '提交')!.trigger('click') // the dialog answers hash A
    await flushPromises()
    planHash = 'hash-moved' // the draft moved under the open dialog; the replan lands as B
    machineOf(wrapper).clickCell(mouse(), 2, columnIndex(wrapper, 'Key')) // one more staged change
    await settlePlan()
    await verbButton(wrapper, '执行')!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBe(0) // the yes named A, B never ran
    // the refusal announces through the toast, which rides the portal
    expect(bodyText()).toContain('草稿在生成计划后又有改动')
  })
})
