// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import GridOverlayCell from './GridOverlayCell.vue'
import { ROW_HEIGHT } from './columnSizing'
import type { OverlayCell } from './contract'

// The overlay cell's contract: the checkbox branch binds the value and
// the host's state tests (disabled, focus tint) onto the control; the
// icon branch renders the resolved glyph with its class and the
// display's title. Geometry and the focus tint ride every branch.

const TestIcon = defineComponent({
  render: () => h('i', { class: 'test-icon' }),
})

const FOCUS_TINT = 'bg-primary/25'

function checkboxCell(row: number): OverlayCell {
  return {
    kind: 'checkbox',
    row,
    top: row * ROW_HEIGHT,
    left: 40,
    entry: null,
    view: {
      column: { name: 'done', type: 'INT' },
      index: 0,
      slot: 0,
      left: 40,
      width: 60,
      pinned: false,
    },
  }
}

function iconCell(entry: OverlayCell['entry']): OverlayCell {
  return {
    kind: 'icon',
    row: 1,
    top: ROW_HEIGHT,
    left: 100,
    entry,
    view: {
      column: { name: 'mark', type: 'VARCHAR' },
      index: 1,
      slot: 1,
      left: 100,
      width: 60,
      pinned: false,
    },
  }
}

function mountCell(
  cell: OverlayCell,
  opts: { value?: unknown; disabled?: boolean; focused?: boolean } = {},
) {
  return mount(GridOverlayCell, {
    props: {
      cell,
      value: opts.value,
      disabled: () => opts.disabled ?? false,
      focused: () => opts.focused ?? false,
      display: (value: unknown) => String(value ?? 'NULL'),
      focusTint: FOCUS_TINT,
    },
  })
}

describe('GridOverlayCell', () => {
  it('lays the checkbox control out at the cell geometry', () => {
    const wrapper = mountCell(checkboxCell(2), { value: true })
    const style = wrapper.attributes('style')
    expect(style).toContain('left: 40px')
    expect(style).toContain(`top: ${2 * ROW_HEIGHT}px`)
    expect(style).toContain('width: 60px')
    expect(style).toContain(`height: ${ROW_HEIGHT}px`)
    const checkbox = wrapper.findComponent(UiCheckbox)
    expect(checkbox.props('modelValue')).toBe(true)
    expect(checkbox.props('disabled')).toBe(false)
    expect(wrapper.classes()).toContain('cursor-pointer')
  })

  it('shows the control unchecked without a true value', () => {
    const wrapper = mountCell(checkboxCell(2))
    expect(wrapper.findComponent(UiCheckbox).props('modelValue')).toBe(false)
  })

  it('swaps the cursor and disables the control on a disabled cell', () => {
    const wrapper = mountCell(checkboxCell(2), { disabled: true })
    expect(wrapper.classes()).toContain('cursor-not-allowed')
    expect(wrapper.classes()).not.toContain('cursor-pointer')
    expect(wrapper.findComponent(UiCheckbox).props('disabled')).toBe(true)
  })

  it('paints the focus tint on the focused checkbox cell alone', () => {
    expect(mountCell(checkboxCell(2), { focused: true }).classes()).toContain(FOCUS_TINT)
    expect(mountCell(checkboxCell(2)).classes()).not.toContain(FOCUS_TINT)
  })

  it('renders the icon glyph with its class and the display title', () => {
    const wrapper = mountCell(iconCell({ icon: TestIcon, class: 'text-info' }), {
      value: 'SKU-1',
    })
    const glyph = wrapper.find('.test-icon')
    expect(glyph.exists()).toBe(true)
    expect(glyph.classes()).toContain('text-info')
    expect(wrapper.attributes('title')).toBe('SKU-1')
  })

  it('tints the focused icon cell and titles a null value', () => {
    expect(mountCell(iconCell({ icon: TestIcon }), { focused: true }).classes()).toContain(FOCUS_TINT)
    expect(mountCell(iconCell({ icon: TestIcon })).attributes('title')).toBe('NULL')
  })
})
