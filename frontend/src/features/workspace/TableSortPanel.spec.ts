// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { ColumnMeta } from '@/api/metadata'
import type { SortTerm } from '@/api/query'

vi.stubGlobal('localStorage', {
  getItem: (key: string) => key === 'relvia.locale' ? 'zh' : null,
  setItem: () => {},
  removeItem: () => {},
})

const { i18n } = await import('@/lib/i18n')
const { default: TableSortPanel } = await import('./TableSortPanel.vue')
const { default: UiEditMenu } = await import('@/components/ui/UiEditMenu.vue')
const { default: ColumnPanel } = await import('./ColumnPanel.vue')
const t = i18n.global.t
const columns: ColumnMeta[] = [
  { name: 'sales_total', type: 'decimal', nullable: true, is_primary: false, comment: '' },
  { name: 'placed_at', type: 'datetime', nullable: false, is_primary: false, comment: '' },
  { name: 'item*code', type: 'varchar', nullable: false, is_primary: true, comment: '' },
]
const order: SortTerm[] = [
  { column: 'sales_total', dir: 'desc' },
  { column: 'placed_at', dir: 'asc' },
]

const wrappers: VueWrapper[] = []
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
})

function mountSort(initial: SortTerm[] = order, initialIndex?: number) {
  const wrapper = mount(TableSortPanel, {
    attachTo: document.body,
    props: {
      columns, order: initial, initialIndex, rows: 17,
      preview: (terms: SortTerm[]) => terms.map((term) => term.column + ' ' + term.dir).join(', '),
    },
    global: {
      plugins: [i18n],
      stubs: { UiDialog: { template: '<div><slot /><footer><slot name="footer" /></footer></div>' } },
    },
  })
  wrappers.push(wrapper)
  const button = (text: string) => wrapper.findAll('button').find((node) => node.text() === text)!
  return { wrapper, button }
}

describe('TableSortPanel', () => {
  it('opens a chip at its own priority and keeps its direction when replacing the column', async () => {
    const { wrapper, button } = mountSort(order, 0)
    await flushPromises()
    expect(button('sales_total').attributes('aria-expanded')).toBe('true')
    await wrapper.get('[role="option"][title="item*code"]').trigger('click', { detail: 1 })
    await flushPromises()
    expect(wrapper.get('pre').text()).toBe('item*code desc, placed_at asc')
    await button(t('edit.cancel')).trigger('click')
    expect(wrapper.emitted('save')).toBeUndefined()
    expect(order[0].column).toBe('sales_total')
  })

  it('opens the add slot with only unused fields when the strip background is pressed', async () => {
    const { wrapper } = mountSort(order, order.length)
    await flushPromises()
    expect(wrapper.findAll('[role="option"]').map(row => row.attributes('title'))).toEqual(['item*code'])
    expect(wrapper.emitted('save')).toBeUndefined()
  })

  it('keeps the search field available for a paste after the context menu closes', async () => {
    const { wrapper, button } = mountSort()
    await button('sales_total').trigger('click')
    await flushPromises()
    const input = wrapper.get('input')
    await input.trigger('contextmenu')
    const menu = wrapper.getComponent(UiEditMenu)
    menu.vm.$emit('close')
    await flushPromises()
    expect(menu.props('input')).toBe(input.element)
  })

  it('keeps direction on replacement, excludes other sort fields and searches for a literal substring', async () => {
    const { wrapper, button } = mountSort()
    await button('sales_total').trigger('click')
    await flushPromises()
    const choices = () => wrapper.findAll('[role="option"]').map((row) => row.attributes('title'))
    expect(choices()).toEqual(['sales_total', 'item*code'])
    await wrapper.get('input').setValue('*CO')
    await flushPromises()
    expect(choices()).toEqual(['item*code'])
    await wrapper.get('[role="option"]').trigger('click', { detail: 1 })
    await flushPromises()
    expect(wrapper.get('pre').text()).toBe('item*code desc, placed_at asc')
    expect(wrapper.emitted('save')).toBeUndefined()
    await button(t('filter.saveDraft')).trigger('click')
    expect(wrapper.emitted('save')).toEqual([[[{ column: 'item*code', dir: 'desc' }, order[1]], false]])
    expect(order[0].column).toBe('sales_total')
  })

  it('keeps focus on a moved rule and runs the full order only on explicit application', async () => {
    const { wrapper, button } = mountSort()
    await button(t('filter.addSort')).trigger('click')
    await flushPromises()
    await wrapper.get('[role="option"]').trigger('click', { detail: 1 })
    await flushPromises()
    expect(button(t('filter.addSort')).attributes('disabled')).toBeDefined()
    const grip = wrapper.get('[data-col-name="item*code"] [data-reorder]')
    await grip.trigger('keydown', { key: 'ArrowUp' })
    await flushPromises()
    expect(document.activeElement).toBe(grip.element)
    expect(wrapper.get('pre').text()).toBe('sales_total desc, item*code asc, placed_at asc')
    await grip.trigger('keydown', { key: 'ArrowDown' })
    await button(t('headerMenu.sortDesc')).trigger('click')
    expect(wrapper.emitted('save')).toBeUndefined()
    await button(t('filter.applyRun')).trigger('click')
    expect(wrapper.emitted('save')).toEqual([[[{ column: 'sales_total', dir: 'asc' }, order[1], { column: 'item*code', dir: 'asc' }], true]])
    expect(order[0].dir).toBe('desc')
  })

  it('discards removals and direction edits on cancel', async () => {
    const { wrapper, button } = mountSort()
    await button(t('headerMenu.sortDesc')).trigger('click')
    await wrapper.get(`[title="${t('filter.removeSort')}"]`).trigger('click')
    expect(wrapper.get('pre').text()).toBe('placed_at asc')
    await button(t('filter.clearSort')).trigger('click')
    expect(wrapper.findAll('[data-col-name]')).toHaveLength(0)
    await button(t('edit.cancel')).trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.emitted('save')).toBeUndefined()
    expect(order).toEqual([{ column: 'sales_total', dir: 'desc' }, { column: 'placed_at', dir: 'asc' }])
  })

  it('keeps a missing field visible until it is corrected or removed', async () => {
    const { wrapper, button } = mountSort()
    await wrapper.setProps({ columns: columns.slice(1) })
    expect(wrapper.get('[role="alert"]').text()).toContain('sales_total')
    expect(button(t('filter.applyRun')).attributes('disabled')).toBeDefined()
    await button(t('filter.clearSort')).trigger('click')
    await button(t('filter.saveDraft')).trigger('click')
    expect(wrapper.emitted('save')).toEqual([[[], false]])
  })
})

describe('ColumnPanel', () => {
  it('opens a visual condition for a hidden field without locating it or changing the column search', async () => {
    const wrapper = mount(ColumnPanel, {
      props: {
        columns, hiddenColumns: ['placed_at'], relationColumns: [], filteredColumns: [],
        sort: order[0], sortTerms: order,
      },
      global: { plugins: [i18n] },
    })
    wrappers.push(wrapper)
    await wrapper.get('input').setValue('ced')
    const row = wrapper.get('[data-col-name="placed_at"]')
    expect(row.text()).toContain('2')
    const filter = row.get(`[title="${t('filter.addVisualFilter')}"]`)
    await filter.trigger('click')
    const [target] = wrapper.emitted<{ column: string; trigger: HTMLElement; panel: HTMLElement }[]>('filter')![0]
    expect(target.column).toBe('placed_at')
    expect(target.trigger).toBe(filter.element)
    expect(target.panel).toBe(wrapper.element)
    expect(wrapper.emitted('locate')).toBeUndefined()
    expect(wrapper.emitted('toggle')).toBeUndefined()
    expect(wrapper.emitted('sort')).toBeUndefined()
    await wrapper.setProps({ filteredColumns: ['placed_at'], sortTerms: [] })
    expect(filter.classes()).not.toContain('opacity-0')
    expect(row.text()).not.toContain('2')
    expect(wrapper.findAll('[data-col-name]')).toHaveLength(1)
  })
})
