// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import type { CellIconEntry, GridColumn } from './contract'
import type { CellEditorFn } from './interaction/cellEditor'
import type { GridEngineSurface } from './controller'

// happy-dom's localStorage clashes with the runner's; the stub pins
// the locale before the i18n module loads.
vi.stubGlobal('localStorage', {
  getItem: (key: string) => (key === 'relvia.locale' ? 'zh' : null),
  setItem: () => {},
  removeItem: () => {},
})

// happy-dom ships no ResizeObserver; the grid and its canvas measure
// through one at mount.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

// The viewport keeps a zero box under happy-dom, so the real virtual
// window would stay empty; the mock pins a fixed window of rows and
// the canvas paint early-outs on its null 2d context.
const virtualWindow = vi.hoisted(() => ({ rows: 6 }))
vi.mock('@tanstack/vue-virtual', () => ({
  useVirtualizer: () =>
    ref({
      getVirtualItems: () =>
        Array.from({ length: virtualWindow.rows }, (_, index) => ({
          index,
          key: index,
          start: index * 28,
          size: 28,
        })),
      getTotalSize: () => virtualWindow.rows * 28,
      _willUpdate: (): void => {},
      measureElement: (): void => {},
    }),
}))

const { i18n } = await import('@/lib/i18n')
const { default: Grid } = await import('./Grid.vue')
const { useGridInstance } = await import('./controller')
const { useSettingsStore } = await import('@/stores/settings')
const { default: UiCheckbox } = await import('@/components/ui/UiCheckbox.vue')
const { default: GridOverlayCell } = await import('./GridOverlayCell.vue')

// The grid component's paint wiring over the real machine: the gutter
// buttons carry the resolved row tone (deleted > moved > focused >
// hovered, the zebra fallback beneath), and the overlay layer renders
// the checkbox and icon cells the bitmap cannot draw. The machine is
// driven through its handlers, the pointer stripe's hover fact rides
// the engine surface; the DOM answers.

const TestIcon = defineComponent({
  render: () => h('i', { class: 'test-icon' }),
})

const checkboxEditor: CellEditorFn = (column) =>
  column.name === 'done' ? { kind: 'checkbox' } : null

const mouseEvent = (): MouseEvent =>
  ({
    button: 0,
    buttons: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    clientX: 0,
    clientY: 0,
    target: { closest: (): null => null },
    preventDefault: (): void => {},
    stopPropagation: (): void => {},
  }) as unknown as MouseEvent

interface Harness {
  rows?: unknown[][]
  cellEditor?: CellEditorFn
  cellIcon?: (column: GridColumn, value: unknown) => CellIconEntry | null
  deletedRows?: Set<number>
  movedRows?: Set<number>
  pinnedColumns?: string[]
  rowHandle?: string
  /** The pointer stripe's hover fact the decorations merge in. */
  engineHoveredRow?: number
}

/** A quiet engine surface: every query answers the same value the
 *  controller's null-engine fallback would, so a case only differs
 *  where it sets a fact (the hover stripe). */
function engineStub(harness: Harness): GridEngineSurface {
  return {
    cancelEdit: (): void => {},
    focusEditInput: (): void => {},
    selectEditValue: (): void => {},
    stageEditValue: (): void => {},
    scrollCellIntoView: (): void => {},
    topRenderedRow: (): number | null => null,
    focusViewport: (): void => {},
    viewportRect: () => null,
    scrollBy: (): void => {},
    hitTest: () => null,
    displayOrder: (): number[] => [],
    slotVisible: (): boolean => true,
    viewportRows: (): number => 0,
    focusDisplay: (value: unknown): string => String(value ?? ''),
    resolveEdit: (_column: number, text: string): string => text,
    editBlurExcused: (): boolean => false,
    editBlocked: (): boolean => false,
    ghostColumn: (): string | null => null,
    hoveredRow: (): number | null => harness.engineHoveredRow ?? null,
  }
}

function mountGrid(harness: Harness = {}) {
  const pinia = createPinia()
  const columns: GridColumn[] = [
    { name: 'done', type: 'INT' },
    { name: 'title', type: 'VARCHAR' },
  ]
  const rows =
    harness.rows ?? Array.from({ length: virtualWindow.rows }, (_, row) => [row % 2 === 0, `row-${row}`])
  const instance = useGridInstance({
    engine: () => engineStub(harness),
    props: () => ({
      rows,
      columns,
      editable: true,
      deletedRows: harness.deletedRows,
      movedRows: harness.movedRows,
    }),
    events: {},
  })
  const wrapper = mount(Grid, {
    props: {
      instance,
      columns,
      rows,
      cellEditor: harness.cellEditor,
      cellIcon: harness.cellIcon,
      deletedRows: harness.deletedRows,
      pinnedColumns: harness.pinnedColumns,
      rowHandle: harness.rowHandle,
    },
    global: { plugins: [pinia, i18n] },
  })
  return { wrapper, instance, pinia }
}

describe('Grid', () => {
  it('restores the selection, focused cell and both scroll offsets when a cached grid returns', async () => {
    const active = ref(true)
    const columns = [{ name: 'title', type: 'VARCHAR' }]
    const rows = Array.from({ length: virtualWindow.rows }, (_, row) => [String(row)])
    const instance = useGridInstance({
      engine: () => engineStub({}),
      props: () => ({ columns, rows, editable: true }),
      events: {},
    })
    const wrapper = mount(defineComponent({
      setup: () => () => h(KeepAlive, null, {
        default: () => active.value
          ? h(Grid, { instance, columns, rows, preservePositionOnDeactivate: true })
          : null,
      }),
    }), { attachTo: document.body, global: { plugins: [createPinia(), i18n] } })
    try {
      const viewport = wrapper.get('div.overflow-auto.select-text')
      const element = viewport.element as HTMLElement
      const event = mouseEvent()
      Object.defineProperty(event, 'ctrlKey', { value: true })
      instance.handlers.pressCell(event, 2, 0)
      element.scrollTop = 56
      element.scrollLeft = 40
      await viewport.trigger('scroll')
      active.value = false
      await nextTick()
      element.scrollTop = 0
      element.scrollLeft = 0
      active.value = true
      await nextTick()
      expect(instance.view.focusedCell).toEqual({ row: 2, column: 0 })
      expect(instance.view.selectedCells.size).toBe(1)
      expect(element.scrollTop).toBe(56)
      expect(element.scrollLeft).toBe(40)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps the header icon preference independent of the type line', async () => {
    const { wrapper, pinia } = mountGrid({ pinnedColumns: ['title'] })
    const settings = useSettingsStore(pinia)
    const header = () => wrapper.get('[data-col="1"]')
    expect(header().find('.lucide-type').exists()).toBe(false)
    await wrapper.setProps({ headerTypeIcons: true })
    expect(header().find('.lucide-type').exists()).toBe(true)
    settings.setHeaderTypeIcons(false)
    await nextTick()
    expect(header().find('.lucide-type').exists()).toBe(false)
    expect(header().text()).toContain('varchar')
    settings.setHeaderTypes(false)
    settings.setHeaderTypeIcons(true)
    await nextTick()
    expect(header().find('.lucide-type').exists()).toBe(true)
    expect(header().text()).not.toContain('varchar')
    wrapper.unmount()
  })

  it('shows active visual fields and sort priorities and clears both on the next result', async () => {
    const { wrapper } = mountGrid({ pinnedColumns: ['done', 'title'] })
    try {
      const title = wrapper.get('[data-col="1"]')
      const done = wrapper.get('[data-col="0"]')
      const mark = (key: string) => `[role="img"][aria-label="${i18n.global.t(key)}"]`
      await wrapper.setProps({
        filteredColumns: ['title'],
        sort: { column: 'title', dir: 'asc' },
        sortTerms: [{ column: 'done', dir: 'asc' }, { column: 'title', dir: 'desc' }],
      })
      expect(title.find(mark('filter.filtered')).exists()).toBe(true)
      expect(done.find(mark('filter.filtered')).exists()).toBe(false)
      expect(title.find(mark('headerMenu.sortDesc')).exists()).toBe(true)
      expect(done.find(mark('headerMenu.sortAsc')).exists()).toBe(true)
      expect(title.text()).toContain('2')
      expect(done.text()).toContain('1')
      await wrapper.setProps({ filteredColumns: [], sortTerms: [] })
      expect(title.find(mark('filter.filtered')).exists()).toBe(false)
      expect(title.find(mark('headerMenu.sortAsc')).exists()).toBe(false)
      expect(title.find(mark('headerMenu.sortDesc')).exists()).toBe(false)
      await wrapper.setProps({ sortTerms: undefined })
      expect(title.find(mark('headerMenu.sortAsc')).exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('renders one row header per virtual row', () => {
    const { wrapper } = mountGrid()
    const buttons = wrapper.findAll('button[data-index].cursor-default')
    expect(buttons).toHaveLength(virtualWindow.rows)
    expect(buttons[0].attributes('data-index')).toBe('0')
  })

  it('paints the focused tone and the overlay focus tint', async () => {
    const { wrapper, instance } = mountGrid({ cellEditor: checkboxEditor, pinnedColumns: ['done'] })
    await nextTick()
    instance.handlers.pressCell(mouseEvent(), 1, 0)
    await nextTick()
    const buttons = wrapper.findAll('button[data-index].cursor-default')
    expect(buttons[1].classes()).toContain('bg-primary/10')
    expect(buttons[0].classes()).not.toContain('bg-primary/10')
    const focusedOverlay = wrapper
      .findAllComponents(GridOverlayCell)
      .find((overlay) => overlay.props('cell').row === 1)
    expect(focusedOverlay?.classes()).toContain('bg-primary/25')
  })

  it('paints the hovered tone and lets focus outrank it', async () => {
    const { wrapper, instance } = mountGrid({ cellEditor: checkboxEditor, engineHoveredRow: 2 })
    await nextTick()
    const buttons = wrapper.findAll('button[data-index].cursor-default')
    expect(buttons[2].classes()).toContain('bg-muted/40')
    instance.handlers.pressCell(mouseEvent(), 2, 0)
    await nextTick()
    expect(buttons[2].classes()).toContain('bg-primary/10')
    expect(buttons[2].classes()).not.toContain('bg-muted/40')
  })

  it('paints staged delete and moved ahead of focus', async () => {
    const { wrapper, instance } = mountGrid({
      cellEditor: checkboxEditor,
      deletedRows: new Set([3]),
      movedRows: new Set([4]),
    })
    await nextTick()
    instance.handlers.pressCell(mouseEvent(), 3, 0)
    instance.handlers.pressCell(mouseEvent(), 4, 0)
    await nextTick()
    const buttons = wrapper.findAll('button[data-index].cursor-default')
    expect(buttons[3].classes()).toContain('bg-error/12')
    expect(buttons[4].classes()).toContain('bg-warning/15')
  })

  it('falls back to the zebra stripe on odd rows when the setting asks', async () => {
    const { wrapper, pinia } = mountGrid()
    useSettingsStore(pinia).rowStripe = true
    await nextTick()
    const buttons = wrapper.findAll('button[data-index].cursor-default')
    expect(buttons[1].classes()).toContain('bg-muted/30')
    expect(buttons[2].classes()).not.toContain('bg-muted/30')
  })

  it('dims the drag handle on a staged row', () => {
    const { wrapper } = mountGrid({ rowHandle: 'Drag to reorder', deletedRows: new Set([3]) })
    const handles = wrapper.findAll('button[data-index].cursor-grab')
    expect(handles).toHaveLength(virtualWindow.rows)
    expect(handles[3].classes()).toContain('pointer-events-none')
    expect(handles[3].classes()).toContain('opacity-30')
    expect(handles[3].attributes('title')).toBe('Drag to reorder')
    expect(handles[0].classes()).not.toContain('pointer-events-none')
  })

  it('binds the checkbox overlay to the row value', () => {
    const { wrapper } = mountGrid({ cellEditor: checkboxEditor, pinnedColumns: ['done'] })
    const overlays = wrapper.findAllComponents(GridOverlayCell)
    expect(overlays).toHaveLength(virtualWindow.rows)
    const checked = overlays.find((overlay) => overlay.props('cell').row === 0)
    const unchecked = overlays.find((overlay) => overlay.props('cell').row === 1)
    expect(checked?.findComponent(UiCheckbox).props('modelValue')).toBe(true)
    expect(unchecked?.findComponent(UiCheckbox).props('modelValue')).toBe(false)
    expect(checked?.classes()).toContain('cursor-pointer')
  })

  it('renders a host-declared display checkbox inert', () => {
    const { wrapper } = mountGrid({
      cellEditor: (column) => (column.name === 'done' ? { kind: 'checkbox', disabled: true } : null),
      pinnedColumns: ['done'],
    })
    const overlay = wrapper.findAllComponents(GridOverlayCell)[0]
    expect(overlay.classes()).toContain('cursor-not-allowed')
    expect(overlay.findComponent(UiCheckbox).props('disabled')).toBe(true)
  })

  it('renders the icon overlay with its glyph and the display title', () => {
    const { wrapper } = mountGrid({
      pinnedColumns: ['title'],
      rows: Array.from({ length: virtualWindow.rows }, (_, row) => [true, `SKU-${row}`]),
      cellIcon: (column) => (column.name === 'title' ? { icon: TestIcon, class: 'text-info' } : null),
    })
    const overlays = wrapper.findAllComponents(GridOverlayCell)
    expect(overlays).toHaveLength(virtualWindow.rows)
    const first = overlays.find((overlay) => overlay.props('cell').row === 0)
    expect(first?.find('.test-icon').exists()).toBe(true)
    expect(first?.find('.test-icon').classes()).toContain('text-info')
    expect(first?.attributes('title')).toBe('SKU-0')
  })
})
