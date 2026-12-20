// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

// happy-dom's localStorage clashes with the runner's; the stub pins
// the locale before the i18n module loads.
vi.stubGlobal('localStorage', {
  getItem: (key: string) => (key === 'relvia.locale' ? 'zh' : null),
  setItem: () => {},
  removeItem: () => {},
})

const { i18n } = await import('@/lib/i18n')
const { default: DateCellOverlay } = await import('./DateCellOverlay.vue')

// The date panel's contract: the month grid renders Monday-first with
// the marks (today, selection, out-of-month disabled), the footer
// picks today, and the time row — when present — merges eagerly,
// flags invalid text, reverts on Escape, and hands Enter/Tab and
// focusout to the host. A calendar press keeps the focus (the
// mousedown prevent); the time row's press goes through.

const BASE = {
  selected: '2026-12-15',
  initialYear: 2026,
  initialMonth: 12,
  today: '2026-12-20',
}

function mountPanel(
  props: Partial<{
    selected: string | null
    initialYear: number
    initialMonth: number
    today: string
    withTime: boolean
    initialTime: string
  }> = {},
) {
  return mount(DateCellOverlay, {
    props: { ...BASE, ...props },
    global: { plugins: [i18n] },
  })
}

describe('DateCellOverlay', () => {
  it('renders a Monday-first fixed-week month grid', () => {
    const wrapper = mountPanel()
    // reka renders its calendar grid as a table; the wrapper's own
    // grid-cols-7 classing rides it.
    expect(wrapper.find('table.grid-cols-7').exists()).toBe(true)
    expect(wrapper.findAll('thead th')).toHaveLength(7)
    expect(wrapper.findAll('[role="gridcell"]')).toHaveLength(42)
    expect(wrapper.text()).toContain('2026-12')
  })

  it('marks the selected day and today', () => {
    const wrapper = mountPanel()
    expect(wrapper.find('[data-selected]').text()).toBe('15')
    expect(wrapper.find('[data-today]').text()).toBe('20')
  })

  it('disables the out-of-month padding days', () => {
    // December 2026 opens on a Tuesday: 42 fixed slots − 31 real days.
    expect(mountPanel().findAll('td[data-disabled]')).toHaveLength(11)
  })

  it('picks today from the footer', async () => {
    const wrapper = mountPanel()
    await wrapper.find('.mt-1 button').trigger('click')
    expect(wrapper.emitted('pick')?.[0]).toEqual(['2026-12-20'])
  })

  it('renders no time row without withTime', () => {
    expect(mountPanel().find('[data-time-row]').exists()).toBe(false)
  })

  it('merges the time text eagerly and flags invalid input', async () => {
    const wrapper = mountPanel({ withTime: true, initialTime: '10:30:00' })
    const input = wrapper.find('input')
    expect((input.element as HTMLInputElement).value).toBe('10:30:00')
    await input.setValue('99:99')
    expect(input.classes()).toContain('border-error')
    expect(wrapper.emitted('timeInput')?.at(-1)).toEqual(['99:99'])
    await input.setValue('11:00:00')
    expect(input.classes()).not.toContain('border-error')
    expect(wrapper.emitted('timeInput')?.at(-1)).toEqual(['11:00:00'])
  })

  it('hands Enter and Tab to the host and reverts on Escape', async () => {
    const wrapper = mountPanel({ withTime: true, initialTime: '10:30:00' })
    const input = wrapper.find('input')
    await input.setValue('12:00:00')
    await input.trigger('keydown.enter')
    await input.trigger('keydown.tab')
    expect(wrapper.emitted('timeDone')).toHaveLength(2)
    await input.setValue('13:00:00')
    await input.trigger('keydown.escape')
    expect((input.element as HTMLInputElement).value).toBe('10:30:00')
    expect(wrapper.emitted('timeInput')?.at(-1)).toEqual(['10:30:00'])
  })

  it('reports the row blur to the host', async () => {
    const wrapper = mountPanel({ withTime: true, initialTime: '10:30:00' })
    await wrapper.find('input').trigger('focusout')
    expect(wrapper.emitted('timeFocusout')).toHaveLength(1)
  })

  it('keeps the focus on a calendar press but not on the time row', () => {
    const wrapper = mountPanel({ withTime: true, initialTime: '10:30:00' })
    const rootPress = new MouseEvent('mousedown', { cancelable: true, bubbles: true })
    wrapper.element.dispatchEvent(rootPress)
    expect(rootPress.defaultPrevented).toBe(true)
    const rowPress = new MouseEvent('mousedown', { cancelable: true, bubbles: true })
    wrapper.find('input').element.dispatchEvent(rowPress)
    expect(rowPress.defaultPrevented).toBe(false)
  })
})
