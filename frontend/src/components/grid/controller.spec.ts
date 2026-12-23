import { describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import type { GridColumn } from './contract'
import { useGridInstance, type GridEngineSurface } from './controller'

// The producers are tested headless: the engine surface is an inert
// stub, its transients a reactive record the tests flip. State, not
// DOM, is the contract. The same stubs the machine's suite carries —
// no frames, no DOM.
vi.stubGlobal('requestAnimationFrame', () => 1)
vi.stubGlobal('cancelAnimationFrame', () => {})
vi.stubGlobal('document', {
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: () => ({ value: '', style: {}, select: () => {}, remove: () => {} }),
  body: { appendChild: () => {} },
  execCommand: () => {},
})

const columns: GridColumn[] = [
  { name: 'id', type: 'INT' },
  { name: 'name', type: 'VARCHAR' },
  { name: 'note', type: 'TEXT' },
]

function mouse(x: number, y: number, t: number, overrides: Record<string, unknown> = {}): MouseEvent {
  return {
    clientX: x,
    clientY: y,
    timeStamp: t,
    button: 0,
    buttons: 1,
    shiftKey: false,
    target: { closest: () => null },
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as MouseEvent
}

function harness(facts: {
  rows?: unknown[][]
  columns?: GridColumn[]
  editable?: boolean
  primaryKeys?: string[]
  fkColumns?: string[]
  deletedRows?: Set<number>
  movedRows?: Set<number>
  busy?: () => boolean
} = {}) {
  const engineFacts = reactive({
    deletedRows: facts.deletedRows,
    movedRows: facts.movedRows,
    ghost: null as string | null,
    hovered: -1,
  })
  const engine: GridEngineSurface = {
    cancelEdit: () => {},
    focusEditInput: () => {},
    selectEditValue: () => {},
    stageEditValue: () => {},
    scrollCellIntoView: () => {},
    topRenderedRow: () => null,
    focusViewport: () => {},
    viewportRect: () => null,
    scrollBy: () => {},
    hitTest: () => null,
    displayOrder: () => (facts.columns ?? columns).map((_, index) => index),
    slotVisible: () => true,
    viewportRows: () => 10,
    focusDisplay: (value) => String(value ?? ''),
    resolveEdit: (_column, text) => text,
    editBlurExcused: () => false,
    editBlocked: () => false,
    ghostColumn: () => engineFacts.ghost,
    hoveredRow: () => engineFacts.hovered,
  }
  const instance = useGridInstance({
    engine: () => engine,
    props: () => ({
      rows: facts.rows ?? [
        [1, 'a', null],
        [2, 'b', 'x'],
        [3, 'c', 'y'],
      ],
      columns: facts.columns ?? columns,
      editable: facts.editable,
      primaryKeys: facts.primaryKeys,
      fkColumns: facts.fkColumns,
      movedRows: engineFacts.movedRows,
      deletedRows: engineFacts.deletedRows,
    }),
    busy: facts.busy,
    events: {},
  })
  return { instance, engineFacts }
}

describe('the staging gate', () => {
  it('the busy window folds into the editable projection', () => {
    const busy = ref(true)
    const { instance } = harness({ editable: true, busy: () => busy.value })
    expect(instance.view.editable).toBe(false)
    busy.value = false
    expect(instance.view.editable).toBe(true)
  })

  it('an absent editable stays read-only', () => {
    const { instance } = harness()
    expect(instance.view.editable).toBe(false)
  })
})

describe('the controller decoration producers', () => {
  it('the header folds the pick and the primary key', () => {
    const { instance } = harness({ primaryKeys: ['id'] })
    instance.handlers.selectColumn(2)
    const header = instance.decorations.header()
    expect(header(2)).toContain('selected')
    expect(header(0)).not.toContain('selected')
    expect(header(0)).toContain('primary-key')
    expect(header(1)).not.toContain('primary-key')
  })

  it('the body answers cell marks and the column identity', () => {
    const { instance, engineFacts } = harness({ primaryKeys: ['id'], fkColumns: ['note'] })
    // The set materializes only for a spanning shape: press, drag-hover,
    // release — the rectangle rows 0–1 × columns 1–2.
    instance.handlers.pressCell(mouse(100, 100, 1000), 1, 1)
    instance.handlers.hoverCell(mouse(120, 100, 1005), 0, 2)
    instance.handlers.endDrag()
    engineFacts.ghost = 'name'
    const body = instance.decorations.body()
    expect(body.rowTone(0)).toBe('row-focused')
    expect(body.rowTone(1)).toBe('row-focused')
    expect(body.rowTone(2)).toBeNull()
    expect(body.isMarked(1, 1, 'selected')).toBe(true)
    expect(body.isMarked(0, 0, 'selected')).toBe(false)
    expect(body.isMarked(2, 1, 'ghost-column')).toBe(true)
    expect(body.isMarked(2, 0, 'ghost-column')).toBe(false)
    expect(body.columnMarks(0)).toEqual(['primary-key'])
    expect(body.columnMarks(1)).toEqual([])
    expect(body.columnMarks(2)).toEqual(['foreign-key'])
  })

  it('the row tone priority folds deleted > moved > focused > hovered', () => {
    const { instance, engineFacts } = harness()
    instance.handlers.pressCell(mouse(100, 100, 1000), 1, 1)
    engineFacts.hovered = 0
    expect(instance.decorations.body().rowTone(1)).toBe('row-focused')
    expect(instance.decorations.body().rowTone(0)).toBe('row-hovered')
    engineFacts.movedRows = new Set([1])
    expect(instance.decorations.body().rowTone(1)).toBe('row-moved')
    engineFacts.deletedRows = new Set([1])
    expect(instance.decorations.body().rowTone(1)).toBe('row-deleted')
  })

  it('a picked column tints the gutter as one full run', () => {
    const { instance } = harness()
    instance.handlers.selectColumn(1)
    expect(instance.decorations.gutter()).toEqual([
      { fromRow: 0, toRow: 2, marks: ['selected'] },
    ])
  })

  it('contiguous cells form one run, splits stay apart', () => {
    const { instance } = harness({
      rows: [
        [1, 'a', null],
        [2, 'b', 'x'],
        [3, 'c', 'y'],
        [4, 'd', 'z'],
      ],
    })
    const gutter = instance.decorations.gutter
    // The rectangle rows 0–1; then a ctrl toggle drops one cell into
    // row 3 — the runs split apart.
    instance.handlers.pressCell(mouse(100, 100, 1000), 0, 0)
    instance.handlers.hoverCell(mouse(120, 100, 1005), 1, 1)
    instance.handlers.endDrag()
    expect(gutter()).toEqual([{ fromRow: 0, toRow: 1, marks: ['selected'] }])
    instance.handlers.pressCell(mouse(100, 100, 1200, { ctrlKey: true }), 3, 2)
    expect(gutter()).toEqual([
      { fromRow: 0, toRow: 1, marks: ['selected'] },
      { fromRow: 3, toRow: 3, marks: ['selected'] },
    ])
  })
})
