// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { ColumnMeta } from '@/api/metadata'

// happy-dom's localStorage clashes with the runner's file-backed one;
// the stub pins the locale and answers null for every other key.
vi.stubGlobal('localStorage', {
  getItem: (key: string) => (key === 'relvia.locale' ? 'zh' : null),
  setItem: () => {},
  removeItem: () => {},
})

const { i18n } = await import('@/lib/i18n')
const { default: FilterBar } = await import('./FilterBar.vue')
const { default: SqlFilterPanel } = await import('./SqlFilterPanel.vue')
const { default: ConditionEditor } = await import('./ConditionEditor.vue')
const { default: UiEditMenu } = await import('@/components/ui/UiEditMenu.vue')
const { default: UiSelect } = await import('@/components/ui/UiSelect.vue')
const { PopoverAnchor, PopoverRoot } = await import('reka-ui')

// The bar's boundary against the Combobox primitive: the field text is
// the host's, and the primitive must never rewrite it.

const columns: ColumnMeta[] = [
  { name: 'id', type: 'int', nullable: false, is_primary: true, comment: '' },
  { name: 'price', type: 'decimal', nullable: true, is_primary: false, comment: '' },
]

const wrappers: VueWrapper[] = []

function mountBar(text: string): VueWrapper {
  // attachTo: the primitive's Enter entry guards on the highlighted
  // row's isConnected — a detached mount turns Enter into a no-op.
  const wrapper = mount(FilterBar, {
    attachTo: document.body,
    props: { text, columns, relationColumns: [] },
    global: { plugins: [i18n] },
  })
  wrappers.push(wrapper)
  return wrapper
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
})

describe('FilterBar', () => {
  it('restores the horizontal offset of the highlight layer after composition', async () => {
    const wrapper = mountBar('price > 10 AND id > 20')
    await flushPromises()
    const input = wrapper.get('input')
    input.element.scrollLeft = 38
    await input.trigger('scroll')
    await input.trigger('compositionstart')
    await input.trigger('compositionend')
    await flushPromises()
    expect(wrapper.get('label span[aria-hidden="true"]').attributes('style')).toContain('translateX(-38px)')
  })

  it.each([
    ['ORDER BY id, pr', 'price', 'ORDER BY id, price'],
    ['ORDER BY id, 金', '金额', 'ORDER BY id, `金额`'],
    ['WHERE tot', 'total amount', 'WHERE `total amount`'],
    ['WHERE `pri', 'price', 'WHERE `price`'],
    ['WHERE tot', 'total`cost', 'WHERE `total``cost`'],
  ])('completes %s with %s without running', async (text, name, expected) => {
    const wrapper = mountBar(text)
    await wrapper.setProps({ columns: [columns[0], { ...columns[1], name }] })
    const input = wrapper.get('input')
    input.element.setSelectionRange(text.length, text.length)
    await input.trigger('focus')
    await flushPromises()
    await wrapper.get('[role="option"]').trigger('click', { detail: 1 })
    expect(wrapper.emitted('update:text')?.at(-1)).toEqual([expected])
    expect(wrapper.emitted('run')).toBeUndefined()
  })

  it('closes a typed backtick before treating Enter as a run', async () => {
    const wrapper = mountBar('`price')
    await flushPromises()
    const input = wrapper.get('input')
    input.element.setSelectionRange(6, 6)
    await input.trigger('focus')
    await flushPromises()
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:text')?.at(-1)).toEqual(['`price`'])
    expect(wrapper.emitted('run')).toBeUndefined()
  })

  it('leaves commas in an IN list and complete quoted names alone', async () => {
    for (const text of ['id IN (1, pr', '`price unit` > 1']) {
      const wrapper = mountBar(text)
      await flushPromises()
      const input = wrapper.get('input')
      const caret = text.indexOf('pr') + 2
      input.element.setSelectionRange(caret, caret)
      await input.trigger('click')
      await flushPromises()
      expect(wrapper.find('[role="option"]').exists()).toBe(false)
    }
  })

  it('preserves line comments and quoted newlines when editing the folded SQL', async () => {
    const text = "id = 1 -- keep\nAND note = 'a\nb'\nORDER BY price"
    const wrapper = mountBar(text)
    await flushPromises()
    const input = wrapper.find('input')
    const el = input.element as HTMLInputElement
    expect(el.value).toBe("id = 1 -- keep AND note = 'a b' ORDER BY price")
    el.setRangeText('2', 5, 6, 'end')
    await input.trigger('input')
    const edited = text.replace('1', '2')
    expect(wrapper.emitted('update:text')?.at(-1)).toEqual([edited])
    await wrapper.setProps({ text: edited })
    await input.trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(wrapper.emitted('run')).toEqual([[edited]])
  })

  it('keeps the raw text when the caret moves into a folded column name', async () => {
    const text = 'id = 1\nAND price > 2'
    const wrapper = mountBar(text)
    await flushPromises()
    const input = wrapper.find('input')
    const caret = text.indexOf('price') + 2
    const el = input.element as HTMLInputElement
    el.setSelectionRange(caret, caret)
    await input.trigger('click')
    await flushPromises()
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('run')).toEqual([[text]])
    expect(wrapper.emitted('update:text')).toBeUndefined()
  })

  it('keeps Tab and a pointer pick on a complete name from running', async () => {
    const wrapper = mountBar('price')
    await flushPromises()
    const input = wrapper.find('input')
    const el = input.element as HTMLInputElement
    el.setSelectionRange(5, 5)
    await input.trigger('focus')
    await flushPromises()
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    input.element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    await wrapper.find('[role="option"]').trigger('click', { detail: 1 })
    expect(wrapper.emitted('run')).toBeUndefined()
  })

  it('lets the IME handle Enter and Tab even with a highlighted suggestion', async () => {
    const wrapper = mountBar('')
    await flushPromises()
    const input = wrapper.find('input')
    await input.trigger('focus')
    await flushPromises()
    input.element.dispatchEvent(new CompositionEvent('compositionstart'))
    await input.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('keydown', { key: 'Tab' })
    expect(wrapper.emitted('run')).toBeUndefined()
    expect(wrapper.emitted('update:text')).toBeUndefined()
  })

  it('marks unknown fields in the predicate and skips unrecognized expressions', async () => {
    const wrapper = mountBar('WHERE missing = 1 AND ID = 2 ORDER BY price')
    await flushPromises()
    expect(wrapper.findAll('.decoration-wavy').map((node) => node.text())).toEqual(['missing'])
    await wrapper.setProps({ text: 'id IN (SELECT foreign_id FROM other)' })
    expect(wrapper.find('.decoration-wavy').exists()).toBe(false)
    await wrapper.setProps({ text: 'missing = 1', columns: [] })
    expect(wrapper.find('.decoration-wavy').exists()).toBe(false)
  })

  it('a bar mounted over an existing WHERE keeps the text', async () => {
    const wrapper = mountBar('price > 100')
    await flushPromises()
    const input = wrapper.find('input')
    expect((input.element as HTMLInputElement).value).toBe('price > 100')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('run')?.[0]).toEqual(['price > 100'])
  })

  it('an empty field focused open runs on Enter — the auto-parked first row is not an accept', async () => {
    const wrapper = mountBar('')
    await flushPromises()
    const input = wrapper.find('input')
    await input.trigger('focus')
    await flushPromises()
    // the walk is live: the primitive parked its cursor on the first row
    const parked = wrapper.find('[data-highlighted]')
    expect(parked.exists()).toBe(true)
    expect(parked.text()).toContain('id')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('run')?.[0]).toEqual([''])
    // no column spliced in, whatever path the primitive's cursor took
    expect((input.element as HTMLInputElement).value).toBe('')
  })

  it('a walked-to row still accepts on Enter — only the parked first row runs', async () => {
    const wrapper = mountBar('')
    await flushPromises()
    const input = wrapper.find('input')
    await input.trigger('focus')
    await flushPromises()
    await input.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(wrapper.find('[data-highlighted]').text()).toContain('price')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('run')).toBeUndefined()
    expect((input.element as HTMLInputElement).value).toBe('price')
  })

  it('a pick during an interrupted IME composition unwedges input edits', async () => {
    const wrapper = mountBar('')
    await flushPromises()
    const input = wrapper.find('input')
    const el = input.element as HTMLInputElement
    await input.trigger('focus')
    await flushPromises()
    // the IME opens a composition; the pick below aborts it — Chromium
    // drops the composition without a compositionend
    el.dispatchEvent(new CompositionEvent('compositionstart'))
    el.value = 'pri'
    await input.trigger('input')
    await flushPromises()
    // pointer pick mid-composition: splice replaces the DOM value
    const row = wrapper.findAll('[role="option"]').find((node) => node.text().includes('price'))
    await row!.trigger('click', { detail: 1 })
    await flushPromises()
    expect(el.value).toBe('price')
    // the unwedge: real edits reach the draft and stay
    el.value = 'pric'
    await input.trigger('input')
    await flushPromises()
    expect(el.value).toBe('pric')
    el.value = 'pr'
    await input.trigger('input')
    await flushPromises()
    expect(el.value).toBe('pr')
  })
})

describe('ConditionEditor', () => {
  function mountEditor(column: string, panel?: HTMLElement) {
    const trigger = document.createElement('button')
    const bar = document.createElement('div')
    bar.getBoundingClientRect = () => new DOMRect(64, 30, 450, 26)
    trigger.getBoundingClientRect = () => new DOMRect(186, 32, 84, 22)
    const passThrough = { template: '<div><slot /></div>' }
    const wrapper = mount(ConditionEditor, {
      attachTo: document.body,
      props: {
        trigger, panel, bar: panel ? undefined : bar, column,
        columns: [...columns, { ...columns[1], name: 'note', type: 'varchar' }, { ...columns[1], name: 'created', type: 'datetime' }],
        relationColumns: [], conditions: [], rows: 5, nested: false,
      },
      global: {
        plugins: [i18n],
        stubs: { PopoverAnchor: true, PopoverPortal: passThrough, PopoverContent: passThrough, UiSelect: true, UiEditMenu: true },
      },
    })
    wrappers.push(wrapper)
    const box = () => wrapper.getComponent(PopoverAnchor).props('reference')!.getBoundingClientRect()
    async function selectOperator(value: string) {
      wrapper.getComponent(UiSelect).vm.$emit('update:modelValue', value)
      await flushPromises()
    }
    return { wrapper, trigger, box, selectOperator }
  }

  it('anchors chips at the start of the strip and follows the right edge of the column panel', () => {
    const strip = mountEditor('')
    expect(strip.wrapper.getComponent(PopoverRoot).props('modal')).toBe(false)
    expect(strip.box()).toMatchObject({ left: 64, bottom: 56 })
    const panel = document.createElement('aside')
    panel.getBoundingClientRect = () => new DOMRect(8, 64, 200, 500)
    const row = document.createElement('div')
    row.dataset.colName = 'id'
    row.getBoundingClientRect = () => new DOMRect(12, 184, 192, 28)
    const column = mountEditor('id', panel)
    panel.append(row)
    row.append(column.trigger)
    expect(column.box()).toMatchObject({ left: 208, bottom: 212 })
    row.getBoundingClientRect = () => new DOMRect(12, 100, 192, 28)
    expect(column.box().bottom).toBe(128)
  })

  it('blocks saving an invalid calendar time and keeps the original date while correcting it', async () => {
    const { wrapper } = mountEditor('created')
    const input = wrapper.get<HTMLInputElement>('section input')
    await input.setValue('2026-01-02 10:15:00')
    await wrapper.get('section button[aria-haspopup="dialog"]').trigger('click')
    const clock = wrapper.get('[data-time-row] input')
    await clock.setValue('11:30')
    await clock.setValue('11:99')
    await clock.trigger('keydown', { key: 'Enter' })
    expect(wrapper.get('footer button:last-child').attributes('disabled')).toBeDefined()
    await clock.setValue('12:30')
    await clock.trigger('keydown', { key: 'Enter' })
    expect(input.element.value).toBe('2026-01-02 12:30:00')
    expect(wrapper.get('footer button:last-child').attributes('disabled')).toBeUndefined()
  })

  it('returns to the first control when switching fields in a scrolled editor', async () => {
    const { wrapper } = mountEditor('price')
    const section = wrapper.get('section').element
    section.scrollTop = 80
    await wrapper.findAll('[role="option"]').find(row => row.text().includes('note'))!.trigger('click')
    expect(section.scrollTop).toBe(0)
  })

  it('keeps a comma inside one value when changing a comparison into a list', async () => {
    const { wrapper, selectOperator } = mountEditor('note')
    await wrapper.get('section input').setValue('a,b')
    await selectOperator('in')
    await selectOperator('not_in')
    const input = wrapper.get<HTMLTextAreaElement>('section textarea')
    expect(input.element.value).toBe('"a,b"')
    await input.setValue(input.element.value + '\nc')
    await wrapper.findAll('footer button')[1].trigger('click')
    expect(wrapper.emitted('save')).toEqual([[expect.objectContaining({ op: 'not_in', values: ['a,b', 'c'] }), false]])
  })

  it('distinguishes an empty string from NULL and keeps the original single value available', async () => {
    const { wrapper, selectOperator } = mountEditor('note')
    await wrapper.get('section input').setValue('0012')
    await selectOperator('empty')
    expect(wrapper.find('section input').exists()).toBe(false)
    expect(wrapper.get('details[open] code').text()).toBe("note = ''")
    await selectOperator('is_null')
    expect(wrapper.get('details[open] code').text()).toBe('note IS NULL')
    await selectOperator('eq')
    expect(wrapper.get<HTMLInputElement>('section input').element.value).toBe('0012')
    await selectOperator('not_empty')
    await wrapper.findAll('footer button')[1].trigger('click')
    expect(wrapper.emitted('save')).toEqual([[expect.objectContaining({ op: 'ne', values: [''] }), false]])
  })

  it('preserves a pair of bounds when the clipboard responds after the edit menu closes', async () => {
    const { wrapper, selectOperator } = mountEditor('price')
    await selectOperator('between')
    const [lower, upper] = wrapper.findAll<HTMLInputElement>('section input')
    await lower.trigger('contextmenu')
    const menu = wrapper.getComponent(UiEditMenu)
    menu.vm.$emit('close')
    await flushPromises()
    const buffer = menu.props('input')!
    buffer.setRangeText('2.50\n5.00')
    buffer.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect([lower.element.value, upper.element.value]).toEqual(['2.50', '5.00'])
  })

  it('accepts two pasted bounds and moves from the lower field to the upper field without saving', async () => {
    const { wrapper, selectOperator } = mountEditor('price')
    await selectOperator('between')
    const [lower, upper] = wrapper.findAll<HTMLInputElement>('section input')
    await lower.trigger('paste', { clipboardData: { getData: () => '100\t500' } })
    expect([lower.element.value, upper.element.value]).toEqual(['100', '500'])
    await lower.trigger('keydown', { key: 'Enter' })
    expect(document.activeElement).toBe(upper.element)
    expect(wrapper.emitted('save')).toBeUndefined()
  })
})

describe('SqlFilterPanel', () => {
  function mountPanel(text: string): VueWrapper {
    const wrapper = mount(SqlFilterPanel, {
      props: { text, columns, rows: 3, recent: ['id > 8'], preview: (sql: string) => sql },
      global: {
        plugins: [i18n],
        stubs: {
          UiDialog: { template: '<div><slot/><footer><slot name="footer"/></footer></div>' },
        },
      },
    })
    wrappers.push(wrapper)
    return wrapper
  }

  it('keeps the current ordering when a recent condition replaces the draft', async () => {
    const wrapper = mountPanel('price > 2 ORDER BY id desc')
    await wrapper.find('details button').trigger('click')
    const expected = 'id > 8\nORDER BY id desc'
    expect(wrapper.find('textarea').element.value).toBe(expected)
    expect(wrapper.find('details[open] pre').text()).toBe(expected)
    expect(wrapper.emitted('save')).toBeUndefined()
    await wrapper.findAll('footer button')[1].trigger('click')
    expect(wrapper.emitted('save')).toEqual([[expected, false]])
  })

  it('permits newlines and only submits an explicit run outside IME composition', async () => {
    const wrapper = mountPanel('id > 2')
    const editor = wrapper.find('textarea')
    await editor.trigger('keydown', { key: 'Enter' })
    await editor.trigger('compositionstart')
    await editor.trigger('keydown', { key: 'Enter', metaKey: true })
    await editor.trigger('compositionend')
    expect(wrapper.emitted('save')).toBeUndefined()
    await editor.trigger('keydown', { key: 'Enter', metaKey: true })
    expect(wrapper.emitted('save')).toEqual([['id > 2', true]])
  })

  it('keeps invalid SQL in the editor and allows cancellation', async () => {
    const wrapper = mountPanel('ORDER BY id')
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    const editor = wrapper.find('textarea')
    await editor.setValue('ORDER BY id,')
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    await editor.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await wrapper.find('footer button').trigger('click')
    expect(wrapper.emitted('save')).toBeUndefined()
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })
})
