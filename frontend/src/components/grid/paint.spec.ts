import { describe, expect, it } from 'vitest'
import { frozenBgRecipe, mutedItalicOf } from './paint'

// The paint decisions are the canvas migration's parity constraint:
// the DOM and the canvas bodies render these recipes verbatim, so the
// table pins every branch's exact mix — a token or percentage drift
// here desynchronizes the two bodies silently.

describe('frozenBgRecipe', () => {
  it.each([
    ['no tone, no stripe', null, false, false, false, 'var(--card)'],
    ['no tone, striped', null, true, false, false, 'color-mix(in oklab, var(--muted) 30%, var(--card))'],
    ['deleted drops the stripe', 'row-deleted', true, false, false, 'color-mix(in oklab, var(--error) 15%, var(--card))'],
    ['focused', 'row-focused', false, false, false, 'color-mix(in oklab, var(--primary) 10%, var(--card))'],
    ['hovered', 'row-hovered', false, false, false, 'color-mix(in oklab, var(--muted) 40%, var(--card))'],
    ['moved paints no frozen tint of its own', 'row-moved', true, false, false, 'color-mix(in oklab, var(--muted) 30%, var(--card))'],
    ['fill stacks over the plain base', null, false, true, false, 'color-mix(in oklab, var(--primary) 7%, var(--card))'],
    ['fill stacks over the zebra', null, true, true, false, 'color-mix(in oklab, var(--primary) 7%, color-mix(in oklab, var(--muted) 30%, var(--card)))'],
    ['changed stacks over the fill over the tone', 'row-deleted', false, true, true, 'color-mix(in oklab, var(--warning) 8%, color-mix(in oklab, var(--primary) 7%, color-mix(in oklab, var(--error) 15%, var(--card))))'],
    ['changed alone stacks over the tone', 'row-focused', false, false, true, 'color-mix(in oklab, var(--warning) 8%, color-mix(in oklab, var(--primary) 10%, var(--card)))'],
  ] as const)('%s', (_name, tone, zebra, fillPending, changed, expected) => {
    expect(frozenBgRecipe(tone, zebra, fillPending, changed)).toBe(expected)
  })
})

describe('mutedItalicOf', () => {
  it.each([
    ['a binary value always reads the muted italic', { binary: 45 }, 'plain', true],
    ['an explicit NULL under the italic-gray style', null, 'italic-gray', true],
    ['an explicit NULL under the plain style stays plain', null, 'plain', false],
    ['an explicit NULL under the empty style stays plain', null, 'empty', false],
    ['a plain value never reads the muted italic', 'x', 'italic-gray', false],
  ] as const)('%s', (_name, value, nullStyle, expected) => {
    expect(mutedItalicOf(value, nullStyle)).toBe(expected)
  })
})
