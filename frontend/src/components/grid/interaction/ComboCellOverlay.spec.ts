// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ComboCellOverlay from './ComboCellOverlay.vue'

// The option list's contract: every option visible as a pick button,
// one highlighted item, picks emitted through the click, the press
// never taking focus (the mousedown prevent), and a highlight change
// keeping its item on screen.

const scrollIntoView = vi.fn()
beforeEach(() => {
  scrollIntoView.mockClear()
  ;(HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView = scrollIntoView
})

function mountList(props: { options?: string[]; highlighted?: number } = {}) {
  return mount(ComboCellOverlay, {
    props: { options: ['alpha', 'beta', 'gamma'], highlighted: 0, ...props },
  })
}

describe('ComboCellOverlay', () => {
  it('renders every option as a pick button', () => {
    const wrapper = mountList()
    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(3)
    expect(wrapper.text()).toContain('alpha')
    expect(wrapper.text()).toContain('beta')
    expect(wrapper.text()).toContain('gamma')
  })

  it('marks the highlighted item alone', () => {
    const buttons = mountList({ highlighted: 1 }).findAll('button')
    expect(buttons[1].classes()).toContain('bg-accent')
    expect(buttons[0].classes()).not.toContain('bg-accent')
    expect(buttons[2].classes()).not.toContain('bg-accent')
  })

  it('emits the picked option', async () => {
    const wrapper = mountList()
    await wrapper.findAll('button')[2].trigger('click')
    expect(wrapper.emitted('pick')?.[0]).toEqual(['gamma'])
  })

  it('prevents the press so the edit session keeps the focus', () => {
    const wrapper = mountList()
    const event = new MouseEvent('mousedown', { cancelable: true, bubbles: true })
    wrapper.element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('scrolls the highlighted item into view on a highlight change', async () => {
    const wrapper = mountList()
    expect(scrollIntoView).not.toHaveBeenCalled()
    await wrapper.setProps({ highlighted: 2 })
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })
})
