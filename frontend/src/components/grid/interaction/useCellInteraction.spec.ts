import { describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'
import type { GridColumn } from '../contract'
import { draftFromInput, useCellInteraction } from './useCellInteraction'
import { cellMarks } from '@/lib/cellDisplay'
import { cellSet, cellSetAdd, cellSetHas, cellSetRows, cellSetSize, type CellSet } from '../cellSelection'
import { copyText } from '@/lib/clipboard'
import { parsePasteMatrix } from '../draft/paste'

vi.mock('@/lib/clipboard', () => ({ copyText: vi.fn() }))
const mockedCopyText = vi.mocked(copyText)

// The machine is tested headless: the engine command stubs are inert
// (no DOM lives in this suite). State, not DOM, is the contract. The
// drag auto-scroll is
// frame-driven and headless has no frames — the rAF stub never fires
// the callback, so the loop stays dormant through every drag below;
// the pointer tracker needs only the listener pair to exist, and the
// clipboard fallback a inert textarea.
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

const defaultRows = (): unknown[][] => [
  [1, 'a', null],
  [2, 'b', 'x'],
  [3, 'c', 'y'],
]

function mouse(
  x: number,
  y: number,
  t: number,
  overrides: Record<string, unknown> = {},
): MouseEvent {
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

function key(name: string, overrides: Record<string, unknown> = {}): KeyboardEvent {
  return {
    key: name,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as KeyboardEvent
}

/** "row,column" pairs, rows then columns ascending — the assertion
 *  projection (the production helper stays unexported). */
function keyList(set: CellSet): string[] {
  const keys: string[] = []
  for (const row of cellSetRows(set)) {
    for (const column of [...(set.get(row) ?? [])].sort((a, b) => a - b)) {
      keys.push(`${row},${column}`)
    }
  }
  return keys
}

function harness(
  rows: unknown[][] = defaultRows(),
  hostExtra: {
    displayOrder?: () => number[]
    slotVisible?: (slot: number) => boolean
    resolveEdit?: (column: number, text: string) => string | null
    editBlurExcused?: (event: FocusEvent) => boolean
    editBlocked?: (column: number) => boolean
    viewportRows?: () => number
  } = {},
) {
  const props = reactive({
    editable: true,
    rows,
    columns,
    primaryKeys: ['id'],
    deletedRows: undefined as Set<number> | undefined,
    hiddenColumns: undefined as string[] | undefined,
    dataEpoch: 0,
  })
  const events = {
    cellEdit: vi.fn(),
    cellActivate: vi.fn(),
    selectionFill: vi.fn(),
    selectionClear: vi.fn(),
    cellFocus: vi.fn(),
    cellMenu: vi.fn(),
    rowDelete: vi.fn(),
  }
  const commands = {
    focusEditInput: vi.fn(),
    selectEditValue: vi.fn(),
    stageEditValue: vi.fn(),
    scrollCellIntoView: vi.fn(),
    topRenderedRow: vi.fn<(column: number) => number | null>(() => null),
    focusViewport: vi.fn(),
    viewportRect: vi.fn(() => null),
    scrollBy: vi.fn(),
    hitTest: vi.fn(() => null),
  }
  const grid = useCellInteraction({
    props,
    events,
    focusDisplay: (value) => (value === null || value === undefined ? '' : String(value)),
    ...commands,
    ...hostExtra,
  })
  return { props, events, commands, grid }
}

/** Fake the engine's virtual-window read rendering the given identity
 *  keys ("row,col") — the pick typing entry reads it, and headless
 *  has no real rows to find. */
function renderCells(h: ReturnType<typeof harness>, keys: string[]): void {
  h.commands.topRenderedRow.mockImplementation((column: number) => {
    let top: number | null = null
    for (const key of keys) {
      if (!key.endsWith(`,${column}`)) continue
      const row = Number(key.slice(0, key.indexOf(',')))
      if (h.props.deletedRows?.has(row)) continue
      if (top === null || row < top) top = row
    }
    return top
  })
}

/** A focused cell at (row, column) with no selection left over. */
function focused(h = harness(), row = 1, column = 1) {
  h.grid.pressCell(mouse(100, 100, 1000), row, column)
  h.grid.endDrag()
  return h
}

describe('draft readback through the display marks', () => {
  it('an untouched painted value reads back unchanged', () => {
    for (const text of ['a\nb', 'a\r\nb', 'a\tb', '↵⇥x', '']) {
      expect(draftFromInput(text, cellMarks(text))).toBe(text)
    }
  })

  it('a CRLF paints as one mark and splices back as two characters', () => {
    expect(draftFromInput('a\r\nb', 'xa↵b')).toBe('xa\r\nb')
  })

  it('a typed literal glyph stays a literal glyph', () => {
    expect(draftFromInput('ab', 'a↵b')).toBe('a↵b')
  })

  it('a deletion closes the gap', () => {
    expect(draftFromInput('abcd', 'ad')).toBe('ad')
  })

  it('a newline in the cell survives typing and the commit', () => {
    const { grid, events } = focused(harness([[1, 'x', null], [2, 'a\nb', 'n']]))
    grid.cellKeydown(key('F2'))
    expect(grid.editDraft.value).toBe('a\nb')
    grid.editInput({ target: { value: 'a↵bx' } } as unknown as Event)
    expect(grid.editDraft.value).toBe('a\nbx')
    grid.cellKeydown(key('Enter'))
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'a\nbx' })
  })

  it('undo and redo walk the session draft history', () => {
    const { grid } = focused()
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'bx' } } as unknown as Event)
    expect(grid.editDraft.value).toBe('bx')
    grid.editBeforeinput({
      inputType: 'historyUndo',
      preventDefault: vi.fn(),
    } as unknown as InputEvent)
    expect(grid.editDraft.value).toBe('b')
    grid.editBeforeinput({
      inputType: 'historyRedo',
      preventDefault: vi.fn(),
    } as unknown as InputEvent)
    expect(grid.editDraft.value).toBe('bx')
  })

  it('copy maps the painted selection back to the raw text', () => {
    const { grid } = focused(harness([[1, 'x', null], [2, 'a\nb', 'n']]))
    grid.cellKeydown(key('F2'))
    const setData = vi.fn()
    const prevent = vi.fn()
    grid.editCopy({
      target: { selectionStart: 1, selectionEnd: 3 },
      clipboardData: { setData },
      preventDefault: prevent,
    } as unknown as ClipboardEvent)
    expect(setData).toHaveBeenCalledWith('text/plain', '\nb')
    expect(prevent).toHaveBeenCalled()
  })

  it('cut ships the raw text and removes the range', () => {
    const { grid, events } = focused(harness([[1, 'x', null], [2, 'a\nb', 'n']]))
    grid.cellKeydown(key('F2'))
    const setData = vi.fn()
    grid.editCut({
      target: { selectionStart: 1, selectionEnd: 3 },
      clipboardData: { setData },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent)
    expect(setData).toHaveBeenCalledWith('text/plain', '\nb')
    expect(grid.editDraft.value).toBe('a')
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'a' })
  })

  it('an empty selection leaves copy native', () => {
    const { grid } = focused()
    grid.cellKeydown(key('F2'))
    const prevent = vi.fn()
    grid.editCopy({
      target: { selectionStart: 2, selectionEnd: 2 },
      clipboardData: { setData: vi.fn() },
      preventDefault: prevent,
    } as unknown as ClipboardEvent)
    expect(prevent).not.toHaveBeenCalled()
  })

  it('a selected-state copy reads the stored value, not a leftover draft', () => {
    const { grid } = focused(harness([[1, 'x', null], [2, 'ab', 'n']]))
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'zzz' } } as unknown as Event)
    grid.cellKeydown(key('Escape'))
    expect(grid.editing.value).toBe(false)
    const setData = vi.fn()
    grid.editCopy({
      target: { selectionStart: 0, selectionEnd: 2 },
      clipboardData: { setData },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent)
    expect(setData).toHaveBeenCalledWith('text/plain', 'ab')
  })
})

describe('pointer selection', () => {
  it('a press focuses the cell and anchors a one-cell selection', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    expect(grid.selectionAnchor.value).toEqual({ row: 1, column: 1 })
    expect(grid.selectionExtent.value).toEqual({ row: 1, column: 1 })
    expect(grid.dragArmed.value).toBe(true)
  })

  it('a release without a drag reclaims the anchor, the focus stays', () => {
    const { grid } = focused()
    expect(grid.selectionAnchor.value).toBeNull()
    expect(grid.selectionExtent.value).toBeNull()
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    expect(grid.dragArmed.value).toBe(false)
  })

  it('hover inside the dead zone never starts the drag', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    // The timestamp sits past the delay window: the dead zone alone
    // must hold the drag (inside the window the delay masks it).
    grid.hoverCell(mouse(102, 102, 1200), 0, 0)
    expect(grid.dragStarted.value).toBe(false)
    expect(grid.selectionExtent.value).toEqual({ row: 1, column: 1 })
  })

  it('a small move inside the delay window is click twitch', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.hoverCell(mouse(106, 100, 1050), 0, 0)
    expect(grid.dragStarted.value).toBe(false)
  })

  it('the same move past the delay window starts the drag', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.hoverCell(mouse(106, 100, 1200), 0, 0)
    expect(grid.dragStarted.value).toBe(true)
    expect(grid.selectionExtent.value).toEqual({ row: 0, column: 0 })
  })

  it('a wide swipe starts immediately, no delay window', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.hoverCell(mouse(120, 100, 1005), 0, 0)
    expect(grid.dragStarted.value).toBe(true)
  })

  it('a started drag moves the extent alone, the focus stays put', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.hoverCell(mouse(120, 100, 1005), 0, 0)
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    grid.endDrag()
    expect(keyList(grid.selectedCells.value)).toEqual(['0,0', '0,1', '1,0', '1,1'])
  })

  it('a same-cell extension keeps the set wholesale', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.hoverCell(mouse(120, 100, 1005), 0, 0)
    const before = grid.selectedCells.value
    grid.hoverCell(mouse(125, 105, 1010), 0, 0)
    expect(grid.selectedCells.value).toBe(before)
    grid.hoverCell(mouse(130, 110, 1015), 0, 2)
    expect(grid.selectedCells.value).not.toBe(before)
    expect(keyList(grid.selectedCells.value)).toEqual(['0,1', '0,2', '1,1', '1,2'])
  })

  it('selectedRows covers the shapes without the cell listing', () => {
    const empty = harness([])
    expect(empty.grid.selectedRows.value).toEqual([])
    // a picked column on an empty table still names no row
    empty.grid.selectColumn(0)
    expect(empty.grid.selectedRows.value).toEqual([])

    const { grid } = focused()
    expect(grid.selectedRows.value).toEqual([])
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 0)
    expect(grid.selectedRows.value).toEqual([0, 1])
    grid.selectColumn(2)
    expect(grid.selectedRows.value).toEqual([0, 1, 2])
  })

  it('a click on the drag origin collapses the selection and edits', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.hoverCell(mouse(120, 100, 1005), 1, 2)
    grid.endDrag()
    grid.clickCell(mouse(100, 100, 1100), 1, 1)
    expect(grid.selectionAnchor.value).toBeNull()
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    expect(grid.editing.value).toBe(true)
  })

  it('shift+press spans from the anchor kept by the focus', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    expect(grid.selectionAnchor.value).toEqual({ row: 1, column: 1 })
    expect(grid.selectionExtent.value).toEqual({ row: 0, column: 2 })
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 2 })
  })

  it('shift+click extends the selection, never entering edit', () => {
    const { grid } = focused()
    // the browser pairs the click with a shift press first — that is
    // what spans the selection; the click must keep it and not edit
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    grid.clickCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    expect(cellSetSize(grid.selectedCells.value)).toBe(4)
    expect(grid.editing.value).toBe(false)
  })

  it('a press inside the focused input never arms the drag', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1100, { target: { closest: () => ({}) } }), 1, 1)
    expect(grid.dragArmed.value).toBe(false)
    // A bare input press still spends the selection
    expect(grid.selectionAnchor.value).toBeNull()
  })

  it('a right-click inside the range keeps it and carries its TSV and bounds', () => {
    const { grid, events } = focused()
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    grid.contextMenuCell(mouse(90, 90, 1200), 'note', 2, 'x', 0)
    expect(events.cellMenu).toHaveBeenCalledWith({
      x: 90,
      y: 90,
      row: 0,
      column: 'note',
      value: 'x',
      selectionText: 'a\t\nb\tx',
      selection: {
        rows: [0, 1],
        cells: [
          { row: 0, column: 'name' },
          { row: 0, column: 'note' },
          { row: 1, column: 'name' },
          { row: 1, column: 'note' },
        ],
      },
    })
    // the focus (moved by the shift press) and the selection both
    // survive the inspection click
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 2 })
    expect(grid.selectionAnchor.value).toEqual({ row: 1, column: 1 })
  })

  it('an index past the columns yields no named cell, never an anonymous one', () => {
    const { grid, events } = focused()
    let set = cellSetAdd(cellSet(), 0, 1)
    set = cellSetAdd(set, 0, 99) // a stale index the pruners would have dropped
    grid.selectedCells.value = set
    grid.contextMenuCell(mouse(90, 90, 1300), 'name', 1, 'a', 0)
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: { rows: [0], cells: [{ row: 0, column: 'name' }] },
      }),
    )
  })

  it('a right-click outside the range re-anchors on the clicked cell', () => {
    const { grid, events } = focused()
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    grid.contextMenuCell(mouse(90, 90, 1200), 'id', 0, 3, 2)
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({ row: 2, selectionText: null, selection: null }),
    )
    expect(grid.focusedCell.value).toEqual({ row: 2, column: 0 })
    expect(grid.selectionAnchor.value).toBeNull()
  })
})

describe('edit session', () => {
  it('a printable stroke enters edit; the draft follows the input events', () => {
    const { grid } = focused()
    grid.cellKeydown(key('a'))
    expect(grid.editing.value).toBe(true)
    expect(grid.editDraft.value).toBe('b')
    grid.editInput({ target: { value: 'bb' } } as unknown as Event)
    expect(grid.editDraft.value).toBe('bb')
    expect(grid.editDiverged.value).toBe(true)
  })

  it('commit emits only a diverged draft', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.cellKeydown(key('Enter'))
    // F2 + Enter alone alters nothing
    expect(events.cellEdit).not.toHaveBeenCalled()
    expect(grid.editing.value).toBe(false)
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'edit' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    // The first Enter already stepped down: the commit applies there
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 2, column: 'name', text: 'edit' })
  })

  it('Enter commits and steps down; Tab commits and steps across', () => {
    const first = focused(harness(), 0, 1)
    first.grid.cellKeydown(key('F2'))
    first.grid.editInput({ target: { value: 'z' } } as unknown as Event)
    first.grid.cellKeydown(key('Enter'))
    expect(first.grid.focusedCell.value).toEqual({ row: 1, column: 1 })

    const second = focused(harness(), 1, 1)
    second.grid.cellKeydown(key('F2'))
    second.grid.cellKeydown(key('Tab', { shiftKey: true }))
    expect(second.grid.focusedCell.value).toEqual({ row: 1, column: 0 })
  })

  // The editor resolver (the date input's parse): a rejected draft
  // must not commit. Enter keeps the session — the cell below is not
  // a way out of a bad value; the focus-leaving keys cancel instead.
  it('a rejected draft keeps the session on Enter', () => {
    const { grid, events } = focused(harness(defaultRows(), { resolveEdit: () => null }))
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'zzz' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    // The keystroke published in real time; the rejection added nothing.
    expect(events.cellEdit).toHaveBeenCalledTimes(1)
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'zzz' })
    expect(grid.editing.value).toBe(true)
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 }) // not stepped down
  })

  it('a rejected draft cancels, not commits, when the focus leaves', () => {
    const { grid, events } = focused(harness(defaultRows(), { resolveEdit: () => null }))
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'zzz' } } as unknown as Event)
    grid.cellKeydown(key('Tab'))
    // The rejected draft never gets out: the withdrawal restores the baseline.
    expect(events.cellEdit).toHaveBeenLastCalledWith({ row: 1, column: 'name', text: 'b' })
    expect(grid.editing.value).toBe(false)
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 2 }) // the move happened
  })

  it('a widget pick publishes in real time like a keystroke — the session continues', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.replaceDraft('INT')
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'INT' })
    expect(grid.editing.value).toBe(true)
  })

  it('the resolver text is what commits, not the raw draft', () => {
    const { grid, events } = focused(
      harness(defaultRows(), {
        resolveEdit: (column, text) => (column === 1 ? text.toUpperCase() : text),
      }),
    )
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'now' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'NOW' })
  })

  it('a NULL cell edits from empty and commits nothing untouched', () => {
    const { grid, events } = focused(harness(), 0, 2)
    grid.cellKeydown(key('F2'))
    expect(grid.editDraft.value).toBe('')
    grid.cellKeydown(key('Enter'))
    expect(events.cellEdit).not.toHaveBeenCalled()
  })

  it('Escape cancels the edit and keeps the focus', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'zz' } } as unknown as Event)
    grid.cellKeydown(key('Escape'))
    expect(grid.editing.value).toBe(false)
    // The withdrawal restores the baseline (the keystroke trail unstages).
    expect(events.cellEdit).toHaveBeenLastCalledWith({ row: 1, column: 'name', text: 'b' })
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
  })

  it('Escape on a bare focus drops it', () => {
    const { grid } = focused()
    grid.cellKeydown(key('Escape'))
    expect(grid.focusedCell.value).toBeNull()
  })

  it('editing is blocked on a row staged for delete', () => {
    const h = harness()
    h.props.deletedRows = new Set([1])
    const { grid } = focused(h, 1, 1)
    grid.cellKeydown(key('F2'))
    expect(grid.editing.value).toBe(false)
  })

  it('pressing another cell commits the dangling edit to the old cell', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'bb' } } as unknown as Event)
    grid.pressCell(mouse(100, 100, 1100), 0, 0)
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'bb' })
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 0 })
    expect(grid.editing.value).toBe(false)
  })

  it('mid-IME pressing another cell aborts instead of committing', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'pin' } } as unknown as Event)
    grid.compositionStart()
    grid.pressCell(mouse(100, 100, 1100), 0, 0)
    // The abort withdraws to the baseline; no composition text commits.
    expect(events.cellEdit).toHaveBeenLastCalledWith({ row: 1, column: 'name', text: 'b' })
    expect(grid.editing.value).toBe(false)
  })

  it('accepts the next edit after focus leaves during composition', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.compositionStart()
    grid.editInput({ target: { value: 'zhongw' } } as unknown as Event)
    grid.clearFocus()
    expect(events.cellEdit).not.toHaveBeenCalled()
    expect(grid.composing.value).toBe(false)

    grid.pressCell(mouse(100, 100, 1100), 1, 1)
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'next' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'next' })
  })

  it('blur commits the session (the spec default)', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'bb' } } as unknown as Event)
    grid.editBlur()
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'bb' })
  })

  it('a blur into the session surface keeps the session (the panel time row)', () => {
    const { grid, events } = focused(harness(defaultRows(), { editBlurExcused: () => true }))
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'bb' } } as unknown as Event)
    grid.editBlur({ relatedTarget: {} } as FocusEvent)
    // Only the real-time publication; the excused blur added nothing.
    expect(events.cellEdit).toHaveBeenCalledTimes(1)
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'bb' })
    expect(grid.editing.value).toBe(true)
    expect(grid.editDraft.value).toBe('bb')
  })
})

describe('no-edit columns', () => {
  // Column 2 is the checkbox column.
  const blocked = harness(defaultRows(), { editBlocked: (column) => column === 2 })

  it('never opens the edit session, from any entry', () => {
    const { grid } = blocked
    grid.pressCell(mouse(100, 100, 1000), 1, 2)
    grid.endDrag()
    grid.clickCell(mouse(100, 100, 1050), 1, 2)
    expect(grid.editing.value).toBe(false)
    grid.cellKeydown(key('F2'))
    expect(grid.editing.value).toBe(false)
    grid.cellKeydown(key('Enter'))
    expect(grid.editing.value).toBe(false)
    grid.cellKeydown(key('y'))
    expect(grid.editing.value).toBe(false)
    grid.doubleClickCell()
    expect(grid.editing.value).toBe(false)
  })

  it('Space activates the column action once, without a session', () => {
    const { grid, events } = blocked
    events.cellActivate.mockClear()
    grid.pressCell(mouse(100, 100, 1000), 1, 2)
    grid.endDrag()
    const event = key(' ')
    grid.cellKeydown(event)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(events.cellActivate).toHaveBeenCalledTimes(1)
    expect(events.cellActivate).toHaveBeenCalledWith({ row: 1, column: 2 })
    expect(grid.editing.value).toBe(false)
  })

  it('a plain click activates the column action — the whole cell is the target', () => {
    const { grid, events } = blocked
    events.cellActivate.mockClear()
    grid.pressCell(mouse(100, 100, 1000), 1, 2)
    grid.endDrag()
    grid.clickCell(mouse(100, 100, 1050), 1, 2)
    expect(events.cellActivate).toHaveBeenCalledTimes(1)
    expect(events.cellActivate).toHaveBeenCalledWith({ row: 1, column: 2 })
    expect(grid.editing.value).toBe(false)
  })

  it('Ctrl and Shift clicks keep their selection meanings, no activation', () => {
    const { grid, events } = blocked
    events.cellActivate.mockClear()
    grid.pressCell(mouse(100, 100, 1000), 1, 2)
    grid.endDrag()
    grid.clickCell(mouse(100, 100, 1050, { ctrlKey: true }), 2, 2)
    grid.clickCell(mouse(100, 100, 1060, { shiftKey: true }), 0, 2)
    expect(events.cellActivate).not.toHaveBeenCalled()
  })

  it('a deleted row stays inert under the click', () => {
    const { grid, events, props } = blocked
    events.cellActivate.mockClear()
    props.deletedRows = new Set([1])
    grid.pressCell(mouse(100, 100, 1000), 1, 2)
    grid.endDrag()
    grid.clickCell(mouse(100, 100, 1050), 1, 2)
    expect(events.cellActivate).not.toHaveBeenCalled()
    props.deletedRows = undefined
  })
})

describe('click to edit', () => {
  it('a plain click enters edit directly (the cell you point at)', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.endDrag()
    grid.clickCell(mouse(100, 100, 1050), 1, 1)
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    expect(grid.editing.value).toBe(true)
    expect(grid.editDraft.value).toBe('b')
  })

  it('a click straight onto a fresh cell edits it without a stop', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.endDrag()
    grid.clickCell(mouse(100, 100, 1050), 0, 2)
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 2 })
    expect(grid.editing.value).toBe(true)
    // the NULL cell edits from empty
    expect(grid.editDraft.value).toBe('')
  })

  it('re-clicking the edited cell keeps the session and the draft', () => {
    const { grid } = focused()
    grid.clickCell(mouse(100, 100, 1100), 1, 1)
    grid.editInput({ target: { value: 'bb' } } as unknown as Event)
    grid.clickCell(mouse(100, 100, 1150), 1, 1)
    expect(grid.editing.value).toBe(true)
    expect(grid.editDraft.value).toBe('bb')
  })

  it('clicking another cell commits the old edit and edits the new one', () => {
    const { grid, events } = focused()
    grid.clickCell(mouse(100, 100, 1100), 1, 1)
    grid.editInput({ target: { value: 'bb' } } as unknown as Event)
    grid.clickCell(mouse(100, 100, 1150), 0, 1)
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'bb' })
    expect(grid.editing.value).toBe(true)
    expect(grid.editDraft.value).toBe('a')
  })
})

describe('keyboard navigation', () => {
  it('vertical arrows walk the grid and clamp at the edges', () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowUp'))
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 1 })
    // keyboard navigation keeps the bare selected state — no edit
    expect(grid.editing.value).toBe(false)
    grid.cellKeydown(key('ArrowDown'))
    grid.cellKeydown(key('ArrowDown'))
    grid.cellKeydown(key('ArrowDown'))
    expect(grid.focusedCell.value).toEqual({ row: 2, column: 1 })
  })

  it('shift+arrows extend the selection, bare arrows clear it', () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    expect(grid.selectionAnchor.value).toEqual({ row: 1, column: 1 })
    expect(grid.selectionExtent.value).toEqual({ row: 0, column: 1 })
    grid.cellKeydown(key('ArrowDown'))
    expect(grid.selectionAnchor.value).toBeNull()
  })

  it('horizontal arrows: bare walks, shift spans, word modifiers stay native', () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowLeft', { shiftKey: true }))
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 0 })
    expect(grid.selectionExtent.value).toEqual({ row: 1, column: 0 })
    grid.cellKeydown(key('ArrowRight'))
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    expect(grid.selectionAnchor.value).toBeNull()
    grid.cellKeydown(key('ArrowRight', { ctrlKey: true }))
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
  })

  it('editing horizontal arrows never leave the cell (even at the edge)', () => {
    const h = harness()
    const { grid, events } = focused(h, 1, 1)
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'abc' } } as unknown as Event)
    // collapsed at the left edge: still the caret's stroke, not the grid's
    grid.cellKeydown(key('ArrowLeft'))
    expect(grid.editing.value).toBe(true)
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    // The caret stroke added nothing beyond the real-time publication.
    expect(events.cellEdit).toHaveBeenCalledTimes(1)
  })

  it('editing vertical arrows commit and walk (the caret never moves them)', () => {
    const { grid } = focused()
    grid.cellKeydown(key('F2'))
    grid.cellKeydown(key('ArrowUp'))
    expect(grid.editing.value).toBe(false)
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 1 })
  })

  it('Delete on a focused cell clears it (the single-cell scope)', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('Delete'))
    expect(events.selectionClear).toHaveBeenCalledWith({
      selection: { rows: [1], cells: [{ row: 1, column: 'name' }] },
    })
    expect(events.rowDelete).not.toHaveBeenCalled()
  })

  it('Delete under a spanning selection clears its cells', () => {
    const { grid, events } = focused()
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    grid.cellKeydown(key('Delete'))
    expect(events.selectionClear).toHaveBeenCalledWith({
      selection: {
        rows: [0, 1],
        cells: [
          { row: 0, column: 'name' },
          { row: 0, column: 'note' },
          { row: 1, column: 'name' },
          { row: 1, column: 'note' },
        ],
      },
    })
  })

  it('Ctrl+Delete stages the row delete — the heavier verb, one modifier up', () => {
    const { grid, events } = focused()
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    grid.cellKeydown(key('Delete', { ctrlKey: true }))
    expect(events.rowDelete).toHaveBeenCalledWith({
      row: 0,
      selection: {
        rows: [0, 1],
        cells: [
          { row: 0, column: 'name' },
          { row: 0, column: 'note' },
          { row: 1, column: 'name' },
          { row: 1, column: 'note' },
        ],
      },
    })
    expect(events.selectionClear).not.toHaveBeenCalled()
  })

  it('Backspace under a spanning selection clears like Delete (one verb)', () => {
    const { grid, events } = focused()
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    grid.cellKeydown(key('Backspace'))
    expect(events.selectionClear).toHaveBeenCalledWith({
      selection: {
        rows: [0, 1],
        cells: [
          { row: 0, column: 'name' },
          { row: 0, column: 'note' },
          { row: 1, column: 'name' },
          { row: 1, column: 'note' },
        ],
      },
    })
  })

  it('Backspace on a bare focus stays the caret entry, not a clear', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('Backspace'))
    expect(events.selectionClear).not.toHaveBeenCalled()
    expect(grid.editing.value).toBe(true)
  })

  it('Delete while editing stays with the caret', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.cellKeydown(key('Delete'))
    expect(events.selectionClear).not.toHaveBeenCalled()
    expect(events.rowDelete).not.toHaveBeenCalled()
    expect(grid.editing.value).toBe(true)
  })
})

describe('row gutter selection', () => {
  it('a gutter press selects the whole visible row and parks the focus on it', () => {
    const { grid } = focused()
    grid.pressRowHeader(mouse(0, 0, 1000), 0)
    expect(keyList(grid.selectedCells.value)).toEqual(['0,0', '0,1', '0,2'])
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 1 })
  })

  it('Shift on the gutter spans rows from the anchor row', () => {
    const { grid } = focused()
    grid.pressRowHeader(mouse(0, 0, 1000), 0)
    grid.pressRowHeader(mouse(0, 0, 1100, { shiftKey: true }), 2)
    expect(cellSetSize(grid.selectedCells.value)).toBe(9)
    expect(cellSetHas(grid.selectedCells.value, 2, 2)).toBe(true)
    expect(grid.focusedCell.value).toEqual({ row: 2, column: 1 })
  })

  it('Ctrl on the gutter toggles the row as one unit', () => {
    const { grid } = focused()
    grid.pressRowHeader(mouse(0, 0, 1000), 0)
    grid.pressRowHeader(mouse(0, 0, 1100, { ctrlKey: true }), 1)
    expect(cellSetHas(grid.selectedCells.value, 1, 0)).toBe(true)
    grid.pressRowHeader(mouse(0, 0, 1200, { ctrlKey: true }), 1)
    expect(cellSetHas(grid.selectedCells.value, 1, 0)).toBe(false)
    expect(cellSetHas(grid.selectedCells.value, 0, 0)).toBe(true)
  })

  it('dragging down the gutter extends the row span', () => {
    const { grid } = focused()
    grid.pressRowHeader(mouse(0, 0, 1000), 0)
    grid.hoverRowHeader(mouse(0, 100, 1300), 2)
    expect(cellSetSize(grid.selectedCells.value)).toBe(9)
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 1 }) // focus stays at the press origin
  })

  it("a click's twitch inside the dead zone never spans a second row", () => {
    const { grid } = focused()
    grid.pressRowHeader(mouse(0, 0, 1000), 0)
    // Past the delay window: the dead zone alone must hold the drag.
    grid.hoverRowHeader(mouse(0, 2, 1200), 1)
    expect(keyList(grid.selectedCells.value)).toEqual(['0,0', '0,1', '0,2'])
  })

  it('a gutter press clears a standing column pick', () => {
    const { grid } = focused()
    grid.selectColumn(1)
    grid.pressRowHeader(mouse(0, 0, 1000), 0)
    expect(grid.selectedColumns.value.size).toBe(0)
  })
})

describe('column pick', () => {
  it('selecting a column clears the focus and the selection', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1100, { shiftKey: true }), 0, 2)
    grid.selectColumn(1)
    expect(grid.selectedColumn.value).toBe(1)
    expect(grid.focusedCell.value).toBeNull()
    expect(grid.selectionAnchor.value).toBeNull()
  })

  it('a cell focus drops the column pick', () => {
    const { grid } = harness()
    grid.selectColumn(1)
    grid.pressCell(mouse(100, 100, 1000), 0, 0)
    grid.endDrag()
    expect(grid.selectedColumn.value).toBeNull()
  })

  it('an edit dangling on a column pick is committed, not lost', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'bb' } } as unknown as Event)
    grid.selectColumn(1)
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'bb' })
    expect(grid.editing.value).toBe(false)
  })

  it('hiding the picked column drops it', async () => {
    const h = harness()
    h.grid.selectColumn(0)
    h.props.hiddenColumns = ['id']
    await nextTick()
    expect(h.grid.selectedColumn.value).toBeNull()
  })

  it('the pick is a selection: the menu payload carries the whole column and its TSV', () => {
    const { grid, events } = harness()
    grid.selectColumn(1)
    grid.contextMenuCell(mouse(50, 60, 1000), 'name', 1, 'b', 0)
    expect(grid.selectedColumn.value).toBe(1) // the pick survives the menu
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: {
          rows: [0, 1, 2],
          cells: [
            { row: 0, column: 'name' },
            { row: 1, column: 'name' },
            { row: 2, column: 'name' },
          ],
        },
        selectionText: 'a\nb\nc',
      }),
    )
  })

  it('a right-click outside the picked column re-anchors', () => {
    const { grid, events } = harness()
    grid.selectColumn(1)
    grid.contextMenuCell(mouse(50, 60, 1000), 'id', 0, 1, 0)
    expect(grid.selectedColumn.value).toBeNull()
    expect(events.cellMenu).toHaveBeenCalledWith(expect.objectContaining({ selection: null }))
  })

  it('the pick parks DOM focus on the viewport', () => {
    const h = harness()
    h.grid.selectColumn(1)
    expect(h.commands.focusViewport).toHaveBeenCalledTimes(1)
  })
})

describe('multi-column pick (ctrl+click)', () => {
  it('ctrl+click toggles columns into the pick; a plain click replaces it', () => {
    const { grid } = focused()
    grid.selectColumn(1)
    grid.toggleColumn(2)
    expect([...grid.selectedColumns.value]).toEqual([1, 2])
    grid.toggleColumn(1)
    expect([...grid.selectedColumns.value]).toEqual([2])
    grid.selectColumn(0)
    expect([...grid.selectedColumns.value]).toEqual([0])
  })

  it('toggling clears the focus and the cell selection like any pick', () => {
    const { grid } = focused()
    grid.toggleColumn(1)
    expect(grid.focusedCell.value).toBeNull()
    expect(grid.selectionAnchor.value).toBeNull()
    expect(grid.selectedColumn.value).toBe(1) // the first-pick projection
  })

  it('the multi-pick payload carries both columns in display order as TSV', () => {
    const { grid, events } = harness()
    grid.selectColumn(1)
    grid.toggleColumn(2)
    grid.contextMenuCell(mouse(50, 60, 1000), 'note', 2, 'x', 0)
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: {
          rows: [0, 1, 2],
          cells: [
            { row: 0, column: 'name' },
            { row: 0, column: 'note' },
            { row: 1, column: 'name' },
            { row: 1, column: 'note' },
            { row: 2, column: 'name' },
            { row: 2, column: 'note' },
          ],
        },
        selectionText: 'a\t\nb\tx\nc\ty',
      }),
    )
  })

  it('typing fills every writable picked column; the PK pick drops out', () => {
    const h = harness()
    renderCells(h, ['0,0', '0,1', '0,2'])
    h.grid.selectColumn(1)
    h.grid.toggleColumn(0) // the PK column joins the pick but not the fill
    h.grid.toggleColumn(2)
    h.grid.columnKeydown(key('7'))
    expect(h.grid.editing.value).toBe(true)
    expect(h.grid.focusedCell.value).toEqual({ row: 0, column: 1 }) // first writable pick
    expect(keyList(h.grid.fillPendingKeys.value)).toEqual([
      '0,1',
      '0,2',
      '1,1',
      '1,2',
      '2,1',
      '2,2',
    ])
    h.grid.editInput({ target: { value: '77' } } as unknown as Event)
    h.grid.cellKeydown(key('Enter'))
    expect(h.events.selectionFill).toHaveBeenCalledWith({
      text: '77',
      selection: {
        rows: [0, 1, 2],
        cells: [
          { row: 0, column: 'name' },
          { row: 0, column: 'note' },
          { row: 1, column: 'name' },
          { row: 1, column: 'note' },
          { row: 2, column: 'name' },
          { row: 2, column: 'note' },
        ],
      },
    })
  })

  it('Delete clears the picked writable columns; the PK pick drops out', () => {
    const { grid, events } = focused()
    grid.selectColumn(1)
    grid.toggleColumn(0)
    grid.toggleColumn(2)
    grid.columnKeydown(key('Delete'))
    expect(events.selectionClear).toHaveBeenCalledWith({
      selection: {
        rows: [0, 1, 2],
        cells: [
          { row: 0, column: 'name' },
          { row: 0, column: 'note' },
          { row: 1, column: 'name' },
          { row: 1, column: 'note' },
          { row: 2, column: 'name' },
          { row: 2, column: 'note' },
        ],
      },
    })
  })

  it('keeps column shortcuts out of a filter dialog while the selection remains in the grid', () => {
    const { grid, events } = focused()
    grid.selectColumn(1)
    const target = { closest: (selector: string) => selector.includes('[role="dialog"]') ? {} : null }
    grid.columnKeydown(key('Delete', { target }))
    grid.columnKeydown(key('Delete', { ctrlKey: true, target }))
    expect(events.selectionClear).not.toHaveBeenCalled()
    expect(events.rowDelete).not.toHaveBeenCalled()
  })

  it('Ctrl+Delete under a pick deletes the loaded rows', () => {
    const { grid, events } = focused()
    grid.selectColumn(1)
    grid.columnKeydown(key('Delete', { ctrlKey: true }))
    expect(events.rowDelete).toHaveBeenCalledWith({
      row: 0,
      selection: {
        rows: [0, 1, 2],
        cells: [
          { row: 0, column: 'name' },
          { row: 1, column: 'name' },
          { row: 2, column: 'name' },
        ],
      },
    })
  })

  it('Backspace under a pick clears the picked columns like Delete', () => {
    const { grid, events } = focused()
    grid.selectColumn(1)
    grid.columnKeydown(key('Backspace'))
    expect(events.selectionClear).toHaveBeenCalledWith({
      selection: {
        rows: [0, 1, 2],
        cells: [
          { row: 0, column: 'name' },
          { row: 1, column: 'name' },
          { row: 2, column: 'name' },
        ],
      },
    })
  })

  it('the opening keystroke itself lands in the draft (not only the session)', () => {
    const h = harness()
    renderCells(h, ['0,0', '0,1', '0,2'])
    h.grid.selectColumn(1)
    h.grid.columnKeydown(key('7'))
    expect(h.grid.editing.value).toBe(true)
    expect(h.grid.editDraft.value).toBe('7')
    expect(h.grid.editDiverged.value).toBe(true)
  })

  it('a pick of only the PK column never fills', () => {
    const h = harness()
    renderCells(h, ['0,0'])
    h.grid.selectColumn(0)
    h.grid.columnKeydown(key('x'))
    expect(h.grid.editing.value).toBe(false)
  })

  it('hiding one picked column prunes it; the rest survive', async () => {
    const h = harness()
    h.grid.selectColumn(1)
    h.grid.toggleColumn(2)
    h.props.hiddenColumns = ['name']
    await nextTick()
    expect([...h.grid.selectedColumns.value]).toEqual([2])
  })
})

describe('selection fill (typing on a spanning selection)', () => {
  it('a commit fills the captured selection, one value', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true })) // span to the row above
    grid.cellKeydown(key('x')) // typing opens the edit on the selection
    grid.editInput({ target: { value: 'x' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    expect(events.selectionFill).toHaveBeenCalledWith({
      text: 'x',
      selection: {
        rows: [0, 1],
        cells: [
          { row: 0, column: 'name' },
          { row: 1, column: 'name' },
        ],
      },
    })
    expect(events.cellEdit).not.toHaveBeenCalled()
  })

  it('the typing entry replaces: the draft starts empty over a span', () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    grid.cellKeydown(key('5'))
    expect(grid.editing.value).toBe(true)
    expect(grid.editDraft.value).toBe('') // not the focused cell's 'a' + '5'
  })

  it('the F2 entry edits the focused original; its commit broadcasts it', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    grid.cellKeydown(key('F2'))
    expect(grid.editDraft.value).toBe('a') // the focused cell's original (the span moved focus up)
    grid.editInput({ target: { value: 'a5' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    expect(events.selectionFill).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'a5' }),
    )
  })

  it("a Windows IME stroke (key='Process') opens the edit session", () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    grid.cellKeydown(key('Process'))
    expect(grid.editing.value).toBe(true)
    expect(grid.editDraft.value).toBe('') // typing entry: replace
  })

  it('the captured span paints as pending while typing, gone at commit', () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    grid.cellKeydown(key('5'))
    expect(keyList(grid.fillPendingKeys.value)).toEqual(['0,1', '1,1'])
    grid.editInput({ target: { value: '5' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    expect(cellSetSize(grid.fillPendingKeys.value)).toBe(0) // hands over to the staged tint
  })

  it('pending cells mirror the draft in real time, not at commit', () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    grid.cellKeydown(key('7'))
    grid.editInput({ target: { value: '77' } } as unknown as Event)
    expect(grid.pendingFillText(0, 1)).toBe('77')
    expect(grid.pendingFillText(1, 1)).toBe('77')
    expect(grid.pendingFillText(0, 0)).toBe(null) // outside the span
    grid.cellKeydown(key('Enter'))
    expect(grid.pendingFillText(0, 1)).toBe(null) // hands over to staged values
  })

  it('esc drops the pending paint with the draft', () => {
    const { grid } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    grid.cellKeydown(key('5'))
    grid.cellKeydown(key('Escape'))
    expect(cellSetSize(grid.fillPendingKeys.value)).toBe(0)
  })

  it('a single-cell edit carries no pending paint', () => {
    const { grid } = focused()
    grid.cellKeydown(key('F2'))
    expect(grid.editing.value).toBe(true)
    expect(cellSetSize(grid.fillPendingKeys.value)).toBe(0)
  })

  it('escape aborts without filling', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('ArrowUp', { shiftKey: true }))
    grid.cellKeydown(key('x'))
    grid.editInput({ target: { value: 'x' } } as unknown as Event)
    grid.cellKeydown(key('Escape'))
    expect(events.selectionFill).not.toHaveBeenCalled()
    expect(events.cellEdit).not.toHaveBeenCalled()
  })

  it('an edit opened without a selection stays single-cell', () => {
    const { grid, events } = focused()
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'z' } } as unknown as Event)
    grid.cellKeydown(key('Enter'))
    expect(events.selectionFill).not.toHaveBeenCalled()
    expect(events.cellEdit).toHaveBeenCalledWith({ row: 1, column: 'name', text: 'z' })
  })
})

describe('environment rules', () => {
  it('a data refresh aborts the edit and drops everything', async () => {
    const h = harness()
    const { grid, events } = focused(h)
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'b' } } as unknown as Event)
    h.props.dataEpoch++
    await nextTick()
    // The epoch aborts plainly: nothing publishes into stale coordinates.
    expect(events.cellEdit).toHaveBeenCalledTimes(1)
    expect(grid.editing.value).toBe(false)
    expect(grid.focusedCell.value).toBeNull()
    expect(grid.selectionAnchor.value).toBeNull()
  })

  it('resetDrag disarms a press whose release will never come', () => {
    const { grid } = harness()
    grid.pressCell(mouse(100, 100, 1000), 1, 1)
    grid.resetDrag()
    expect(grid.dragArmed.value).toBe(false)
    expect(grid.dragStarted.value).toBe(false)
  })

  it('the focus projection follows the draft keystroke by keystroke', async () => {
    const h = harness()
    const { grid, events } = focused(h)
    grid.cellKeydown(key('F2'))
    grid.editInput({ target: { value: 'ab' } } as unknown as Event)
    await nextTick()
    const projection = events.cellFocus.mock.calls.at(-1)?.[0]
    expect(projection).toMatchObject({ row: 1, column: 'name', editable: true, value: 'ab' })
  })
})

describe('column typing', () => {
  it('Escape drops the pick — its only keyboard exit', () => {
    const { grid } = harness()
    grid.selectColumn(1)
    grid.columnKeydown(key('Escape'))
    expect(grid.selectedColumn.value).toBeNull()
  })

  it('a keystroke with a column picked opens the fill session on the column scope', () => {
    const h = harness()
    renderCells(h, ['2,1', '0,1', '1,1'])
    h.grid.selectColumn(1)
    h.grid.columnKeydown(key('x'))
    expect(h.grid.editing.value).toBe(true)
    expect(h.grid.focusedCell.value).toEqual({ row: 0, column: 1 }) // topmost rendered row
    expect(h.grid.editDraft.value).toBe('x') // the opening stroke itself, first char in
    expect(keyList(h.grid.fillPendingKeys.value)).toEqual(['0,1', '1,1', '2,1'])
    expect(h.grid.selectedColumn.value).toBeNull() // spent at entry, like a cell selection
    h.grid.editInput({ target: { value: 'xx' } } as unknown as Event)
    h.grid.cellKeydown(key('Enter'))
    expect(h.events.selectionFill).toHaveBeenCalledWith({
      text: 'xx',
      selection: { rows: [0, 1, 2], cells: [{ row: 0, column: 'name' }, { row: 1, column: 'name' }, { row: 2, column: 'name' }] },
    })
  })

  it('the IME Process key opens the session too; a deleted top row yields the anchor', () => {
    const h = harness()
    h.props.deletedRows = new Set([0])
    renderCells(h, ['0,1', '1,1'])
    h.grid.selectColumn(1)
    h.grid.columnKeydown(key('x'))
    expect(h.grid.editing.value).toBe(true)
    expect(h.grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    h.grid.cellKeydown(key('Escape'))
    const ime = harness()
    renderCells(ime, ['0,1'])
    ime.grid.selectColumn(1)
    ime.grid.columnKeydown(key('Process'))
    expect(ime.grid.editing.value).toBe(true)
  })

  it('modifier combos and non-printables stay native', () => {
    const h = harness()
    renderCells(h, ['0,1'])
    h.grid.selectColumn(1)
    h.grid.columnKeydown(key('x', { ctrlKey: true }))
    h.grid.columnKeydown(key('Enter'))
    expect(h.grid.editing.value).toBe(false)
  })

  it('ctrl+c copies the picked column — the cell input is unmounted under a pick', () => {
    const { grid } = harness()
    grid.selectColumn(1)
    const event = key('c', { ctrlKey: true })
    grid.columnKeydown(event)
    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('ctrl+shift+c and strokes aimed at another control stay native', () => {
    const { grid } = harness()
    grid.selectColumn(1)
    const shifted = key('c', { ctrlKey: true, shiftKey: true })
    grid.columnKeydown(shifted)
    expect(shifted.preventDefault).not.toHaveBeenCalled()
    const inInput = key('c', { ctrlKey: true, target: { tagName: 'INPUT' } })
    grid.columnKeydown(inInput)
    expect(inInput.preventDefault).not.toHaveBeenCalled()
  })

  it('the primary key column and the uneditable grid never fill', () => {
    const h = harness()
    renderCells(h, ['0,0'])
    h.grid.selectColumn(0)
    h.grid.columnKeydown(key('x'))
    expect(h.grid.editing.value).toBe(false)
    const bare = harness()
    renderCells(bare, ['0,1'])
    bare.grid.selectColumn(1)
    bare.props.editable = false
    bare.grid.columnKeydown(key('x'))
    expect(bare.grid.editing.value).toBe(false)
  })
})

describe('copy (ctrl+c)', () => {
  /** A spanned 2×2 range rows 0..1 × columns 1..2 (row 0 holds a NULL). */
  function dragged(h = harness()) {
    h.grid.pressCell(mouse(100, 100, 1000), 1, 2)
    h.grid.hoverCell(mouse(140, 100, 1200), 0, 1)
    h.grid.endDrag()
    return h
  }

  /** The copy verb's clipboard text — read through the real Ctrl+C
   *  path (the selection's text shape never exposed itself). */
  function copied(h = harness()): string | null {
    mockedCopyText.mockClear()
    h.grid.cellKeydown(key('c', { ctrlKey: true }))
    return ((mockedCopyText.mock.calls[0] as unknown[] | undefined)?.[0] as string | null) ?? null
  }

  it('renders the range as TSV, NULL as empty', () => {
    expect(copied(dragged())).toBe('a\t\nb\tx')
  })

  it('falls back to the focused cell when no range spans', () => {
    expect(copied(focused())).toBe('b')
  })

  it('copies a binary cell as its placeholder, not [object Object]', () => {
    const rows = defaultRows()
    rows[2][2] = { binary: 45 } // the wire marker a BLOB cell arrives as
    expect(copied(focused(harness(rows), 2, 2))).toBe('(binary 45 B)')
  })

  it('quotes a newline cell — the paste reads it back as the one cell', () => {
    const rows = defaultRows()
    rows[2][2] = 'a\nb'
    const text = copied(focused(harness(rows), 2, 2))
    expect(text).toBe('"a\nb"')
    expect(parsePasteMatrix(text ?? '')).toEqual([['a\nb']])
  })

  it('a block with a newline cell keeps its frame', () => {
    const rows = defaultRows()
    rows[0][2] = 'x\ny'
    expect(copied(dragged(harness(rows)))).toBe('a\t"x\ny"\nb\tx')
  })

  it('copies nothing with nothing selected', () => {
    expect(copied(harness())).toBeNull()
  })

  it('ctrl+c with a selection is consumed, in edit mode it stays native', () => {
    const plain = dragged()
    const event = key('c', { ctrlKey: true })
    plain.grid.cellKeydown(event)
    expect(event.preventDefault).toHaveBeenCalled()

    const editing = focused()
    editing.grid.cellKeydown(key('x')) // typing entry
    expect(editing.grid.editing.value).toBe(true)
    const native = key('c', { ctrlKey: true })
    editing.grid.cellKeydown(native)
    expect(native.preventDefault).not.toHaveBeenCalled()
  })
})

// Pins reorder columns; selection must follow the eye, not the
// declaration order — the display rectangle is the contract.
describe('selection under a pinned display order', () => {
  // 'note' (data 2) pinned to the front: display [2, 0, 1] — the
  // data-index interval between two dragged endpoints is no longer
  // the rectangle the user sees.
  const pinned = () => harness(defaultRows(), { displayOrder: () => [2, 0, 1] })

  it('a drag spans display slots, not the data-index interval between them', () => {
    const { grid } = pinned()
    grid.pressCell(mouse(100, 100, 1000), 0, 0) // data 0 → slot 1
    grid.hoverCell(mouse(140, 100, 1200), 0, 2) // data 2 → slot 0
    // slots 0–1 = note + id; data 1 ('name') sits between the endpoints
    // in declaration order but is NOT between them on screen
    expect(keyList(grid.selectedCells.value)).toEqual(['0,0', '0,2'])
  })

  it('a drag never sweeps columns the eye cannot see (occluded under the pane)', () => {
    // Identity order, slot 1 occluded under the pane: dragging across
    // skips it — the span holds only what was visible to the eye.
    const h = harness(defaultRows(), {
      displayOrder: () => [0, 1, 2],
      slotVisible: (slot) => slot !== 1,
    })
    h.grid.pressCell(mouse(100, 100, 1000), 0, 0) // slot 0
    h.grid.hoverCell(mouse(140, 100, 1200), 0, 2) // slot 2
    expect(keyList(h.grid.selectedCells.value)).toEqual(['0,0', '0,2'])
  })

  it('a shift span keeps its interval — even the slots the eye cannot see', () => {
    // The keyboard grammar spans by interval, not by eye: shift
    // extends select the whole run between the endpoints, including
    // the slots under the pane. The visibility gate belongs to the
    // pointer drag alone.
    const h = harness(defaultRows(), {
      displayOrder: () => [0, 1, 2],
      slotVisible: (slot) => slot !== 1,
    })
    h.grid.pressCell(mouse(100, 100, 1000), 0, 0) // slot 0 — anchors
    h.grid.pressCell(mouse(140, 100, 1200, { shiftKey: true }), 0, 2) // slot 2
    expect(keyList(h.grid.selectedCells.value)).toEqual(['0,0', '0,1', '0,2'])
  })

  it('a pin change keeps the selected cells — identity, not position', () => {
    // The set is materialized at production time: reordering the
    // display must move the paint, never reinterpret the selection.
    const order = ref([0, 1, 2])
    const h = harness(defaultRows(), { displayOrder: () => [...order.value] })
    h.grid.pressCell(mouse(100, 100, 1000), 0, 0)
    h.grid.hoverCell(mouse(140, 100, 1200), 0, 2)
    const before = keyList(h.grid.selectedCells.value)
    order.value = [2, 0, 1]
    expect(keyList(h.grid.selectedCells.value)).toEqual(before)
  })

  it('the payload lists the selected columns as data indexes in display order', () => {
    const { grid, events } = pinned()
    grid.pressCell(mouse(100, 100, 1000), 0, 0)
    grid.hoverCell(mouse(140, 100, 1200), 0, 2)
    grid.contextMenuCell(mouse(90, 90, 1300), 'note', 2, 'x', 0)
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: {
          rows: [0],
          cells: [
            { row: 0, column: 'note' },
            { row: 0, column: 'id' },
          ],
        },
      }),
    )
  })

  it('TSV columns read in display order', () => {
    const { grid, events } = pinned()
    grid.pressCell(mouse(100, 100, 1000), 0, 1) // slot 2 (name)
    grid.hoverCell(mouse(140, 100, 1200), 0, 2) // slot 0 (note) → spans 0–2
    grid.contextMenuCell(mouse(90, 90, 1300), 'note', 2, 'x', 0)
    // row 0: note = NULL reads empty, then id, then name — as laid out
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({ selectionText: '\t1\ta' }),
    )
  })

  it('an out-of-range right-click re-anchors — containment runs in slots', () => {
    const { grid, events } = pinned()
    grid.pressCell(mouse(100, 100, 1000), 0, 0) // slots 1..1 so far
    grid.pressCell(mouse(120, 100, 1100, { shiftKey: true }), 0, 2) // extends to slot 0
    // data 1 ('name') is slot 2 — outside the slot range [0,1] despite
    // sitting inside the data interval [0,2]
    grid.contextMenuCell(mouse(90, 90, 1300), 'name', 1, 'a', 0)
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({ selectionText: null, selection: null }),
    )
  })
})

// The split selection: Ctrl+click toggles single cells into the set;
// the accumulated base survives later rectangle extensions.
describe('ctrl+click split selection', () => {
  it('ctrl+click toggles a cell in, takes the focus, never edits', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 2)
    grid.clickCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 2)
    grid.endDrag()
    expect(keyList(grid.selectedCells.value)).toEqual(['0,2'])
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 2 })
    expect(grid.editing.value).toBe(false)
  })

  it('ctrl+click again toggles the cell back out', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 2)
    grid.pressCell(mouse(100, 100, 1200, { ctrlKey: true }), 0, 2)
    expect(cellSetSize(grid.selectedCells.value)).toBe(0)
  })

  it('the accumulated cells survive a shift extension from the last toggle', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 2)
    // extend a rectangle from the toggled anchor: rows 0..1 × cols 2..2
    grid.pressCell(mouse(100, 100, 1200, { shiftKey: true }), 1, 2)
    expect(keyList(grid.selectedCells.value)).toEqual(['0,2', '1,2'])
    // shrink back: the rectangle part follows the extent, the base stays
    grid.pressCell(mouse(100, 100, 1300, { shiftKey: true }), 0, 2)
    expect(keyList(grid.selectedCells.value)).toEqual(['0,2'])
  })

  it('a finished drag rectangle folds into the split selection', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1000), 0, 0)
    grid.hoverCell(mouse(120, 100, 1005), 1, 1) // rows 0..1 × cols 0..1
    grid.endDrag()
    // ctrl+click adds to the rectangle instead of replacing it
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 2)
    expect(keyList(grid.selectedCells.value)).toEqual(['0,0', '0,1', '0,2', '1,0', '1,1'])
  })

  it('ctrl+click a cell inside the folded rectangle toggles it out', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1000), 0, 0)
    grid.hoverCell(mouse(120, 100, 1005), 1, 1) // rows 0..1 × cols 0..1
    grid.endDrag()
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 1)
    expect(keyList(grid.selectedCells.value)).toEqual(['0,0', '1,0', '1,1'])
  })

  it('a plain press discards the split selection wholesale', () => {
    const { grid } = focused()
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 2)
    grid.pressCell(mouse(100, 100, 1200), 1, 0)
    expect(cellSetSize(grid.selectedCells.value)).toBe(0)
  })

  it('TSV reads the bounding rectangle with gaps empty', () => {
    const { grid, events } = focused()
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 0, 0)
    grid.pressCell(mouse(100, 100, 1200, { ctrlKey: true }), 0, 2)
    grid.contextMenuCell(mouse(90, 90, 1300), 'note', 2, 'x', 0)
    // row 0: id=1, the untoggled name reads empty, note = NULL empty
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({ selectionText: '1\t\t' }),
    )
  })

  it('the payload lists rows and cells in display order', () => {
    const { grid, events } = focused()
    grid.pressCell(mouse(100, 100, 1100, { ctrlKey: true }), 1, 1)
    grid.pressCell(mouse(100, 100, 1200, { ctrlKey: true }), 0, 2)
    grid.contextMenuCell(mouse(90, 90, 1300), 'note', 2, 'x', 0)
    expect(events.cellMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: {
          rows: [0, 1],
          cells: [
            { row: 0, column: 'note' },
            { row: 1, column: 'name' },
          ],
        },
      }),
    )
  })
})

describe('select all', () => {
  it('replaces a standing selection with the whole table', () => {
    const { grid } = focused()
    grid.toggleSelectAll()
    expect(grid.selectionAnchor.value).toEqual({ row: 0, column: 0 })
    expect(grid.selectionExtent.value).toEqual({ row: 2, column: 2 })
    expect(cellSetSize(grid.selectedCells.value)).toBe(9)
    expect(grid.isAllSelected.value).toBe(true)
  })

  it('toggles back to nothing from a whole-table selection', () => {
    const { grid } = focused()
    grid.toggleSelectAll()
    expect(grid.isAllSelected.value).toBe(true)
    grid.toggleSelectAll()
    expect(cellSetSize(grid.selectedCells.value)).toBe(0)
    expect(grid.isAllSelected.value).toBe(false)
  })

  it('is a no-op on an empty table', () => {
    const { grid } = harness([])
    grid.toggleSelectAll()
    expect(cellSetSize(grid.selectedCells.value)).toBe(0)
    expect(grid.selectionAnchor.value).toBeNull()
  })

  it('ctrl+a spans the whole table, consumed like copy', () => {
    const { grid } = focused()
    const event = key('a', { ctrlKey: true })
    grid.cellKeydown(event)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(cellSetSize(grid.selectedCells.value)).toBe(9)
  })
})

describe('paging keys', () => {
  const rows30 = (): unknown[][] => Array.from({ length: 30 }, (_, r) => [r, `r${r}`, null])
  const paged = () => focused(harness(rows30(), { viewportRows: () => 5 }), 1, 1)

  it('PageDown strides by the viewport budget, PageUp strides back', () => {
    const { grid } = paged()
    grid.cellKeydown(key('PageDown'))
    expect(grid.focusedCell.value).toEqual({ row: 6, column: 1 })
    grid.cellKeydown(key('PageUp'))
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
  })

  it('paging clamps at the table edges', () => {
    const bottom = focused(harness(rows30(), { viewportRows: () => 5 }), 28, 1)
    bottom.grid.cellKeydown(key('PageDown'))
    expect(bottom.grid.focusedCell.value).toEqual({ row: 29, column: 1 })
    const top = focused(harness(rows30(), { viewportRows: () => 5 }), 2, 1)
    top.grid.cellKeydown(key('PageUp'))
    expect(top.grid.focusedCell.value).toEqual({ row: 0, column: 1 })
  })

  it('shift+PageDown spans the page', () => {
    const { grid } = paged()
    grid.cellKeydown(key('PageDown', { shiftKey: true }))
    expect(cellSetHas(grid.selectedCells.value, 1, 1)).toBe(true)
    expect(cellSetHas(grid.selectedCells.value, 6, 1)).toBe(true)
  })

  it('PageDown while editing commits first, then strides', () => {
    const h = paged()
    h.grid.cellKeydown(key('z'))
    h.grid.editInput({ target: { value: 'z' } } as unknown as Event)
    h.grid.cellKeydown(key('PageDown'))
    expect(h.events.cellEdit).toHaveBeenCalledWith(
      expect.objectContaining({ row: 1, column: 'name', text: 'z' }),
    )
    expect(h.grid.focusedCell.value).toEqual({ row: 6, column: 1 })
  })

  it('paging without a viewport budget stays native', () => {
    const { grid } = focused(harness(rows30()), 1, 1)
    const page = key('PageDown')
    grid.cellKeydown(page)
    expect(grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    expect(page.preventDefault).not.toHaveBeenCalled()
  })

  it('Home/End walk the display order, not the declaration order', () => {
    const h = focused(harness(defaultRows(), { displayOrder: () => [2, 0, 1] }), 1, 0)
    h.grid.cellKeydown(key('Home'))
    expect(h.grid.focusedCell.value).toEqual({ row: 1, column: 2 })
    h.grid.cellKeydown(key('End'))
    expect(h.grid.focusedCell.value).toEqual({ row: 1, column: 1 })
  })

  it('ctrl+Home/ctrl+End jump to the table corners', () => {
    const { grid } = focused(harness(), 1, 1)
    grid.cellKeydown(key('Home', { ctrlKey: true }))
    expect(grid.focusedCell.value).toEqual({ row: 0, column: 0 })
    grid.cellKeydown(key('End', { ctrlKey: true }))
    expect(grid.focusedCell.value).toEqual({ row: 2, column: 2 })
  })

  it('shift+Home spans to the row edge', () => {
    const h = focused(harness(), 1, 2)
    h.grid.cellKeydown(key('Home', { shiftKey: true }))
    expect(cellSetHas(h.grid.selectedCells.value, 1, 0)).toBe(true)
    expect(cellSetHas(h.grid.selectedCells.value, 1, 2)).toBe(true)
  })

  it('Home while editing stays with the caret', () => {
    const h = focused(harness(), 1, 1)
    h.grid.cellKeydown(key('z'))
    const home = key('Home')
    h.grid.cellKeydown(home)
    expect(h.grid.focusedCell.value).toEqual({ row: 1, column: 1 })
    expect(home.preventDefault).not.toHaveBeenCalled()
  })
})

describe('mutex invariants', () => {
  // The guard battery: after every gesture the two exclusions hold —
  // editing owns the cell (no selection, no pick) and a pick owns the
  // header (no focus, no selection). A gesture that forgets its
  // clearing turns one of these red.
  function assertInvariants(grid: {
    editing: { value: boolean }
    selectedCells: { value: CellSet }
    selectedColumns: { value: Set<number> }
    focusedCell: { value: unknown }
  }): void {
    if (grid.editing.value) {
      expect(cellSetSize(grid.selectedCells.value)).toBe(0)
      expect(grid.selectedColumns.value.size).toBe(0)
    }
    if (grid.selectedColumns.value.size > 0) {
      expect(grid.focusedCell.value).toBeNull()
      expect(cellSetSize(grid.selectedCells.value)).toBe(0)
    }
  }

  it('every edit entry leaves no selection or pick behind', () => {
    const entries: Array<(grid: ReturnType<typeof useCellInteraction>) => void> = [
      (grid) => grid.cellKeydown(key('F2')),
      (grid) => grid.cellKeydown(key('a')),
      (grid) => grid.cellKeydown(key('Enter')),
    ]
    for (const enter of entries) {
      const { grid } = focused()
      enter(grid)
      assertInvariants(grid)
      expect(grid.editing.value).toBe(true)
    }
  })

  it('a pick drops the focus and a press drops the pick', () => {
    const h = focused()
    h.grid.selectColumn(1)
    assertInvariants(h.grid)
    expect(h.grid.selectedColumns.value.size).toBe(1)
    expect(h.grid.focusedCell.value).toBeNull()
    h.grid.pressCell(mouse(100, 100, 1000), 2, 2)
    h.grid.endDrag()
    assertInvariants(h.grid)
    expect(h.grid.selectedColumns.value.size).toBe(0)
    expect(h.grid.focusedCell.value).toEqual({ row: 2, column: 2 })
  })

  it('an epoch bump clears an open session entirely', async () => {
    const h = focused()
    h.grid.cellKeydown(key('F2'))
    expect(h.grid.editing.value).toBe(true)
    h.props.dataEpoch += 1
    await nextTick()
    assertInvariants(h.grid)
    expect(h.grid.editing.value).toBe(false)
    expect(h.grid.focusedCell.value).toBeNull()
  })
})
