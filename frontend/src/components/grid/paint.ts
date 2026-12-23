/**
 * The paint decisions the DOM body and the canvas body share verbatim.
 * The two bodies must never disagree visually, so the decision trees
 * live here once: the DOM renders the recipe string directly (the
 * browser resolves the color-mix), the canvas resolves it to its
 * computed value first (a bitmap draws resolved colors only).
 */

import { isBinaryValue, isNull } from '@/lib/cellDisplay'
import type { NullStyle } from '@/stores/settings'
import type { RowTone } from './contract'

/** The frozen cell's opaque background — the pane must not leak the
 *  scrolled content behind it. The tints that normally stack as
 *  translucent layers (the row stripe under the cell, the changed
 *  fill on it) collapse into one recipe: several background-color
 *  utilities on one element resolve by stylesheet order, not by
 *  intent. A row tone drops the zebra stripe at the same rank it
 *  holds on the row (deleted, moved, focused, hovered). */
export function frozenBgRecipe(
  tone: RowTone | null,
  zebra: boolean,
  fillPending: boolean,
  changed: boolean,
): string {
  let base =
    tone === 'row-deleted'
      ? 'color-mix(in oklab, var(--error) 15%, var(--card))'
      : tone === 'row-focused'
        ? 'color-mix(in oklab, var(--primary) 10%, var(--card))'
        : tone === 'row-hovered'
          ? 'color-mix(in oklab, var(--muted) 40%, var(--card))'
          : zebra
            ? 'color-mix(in oklab, var(--muted) 30%, var(--card))'
            : 'var(--card)'
  if (tone === 'row-moved') base = 'color-mix(in oklab, var(--warning) 15%, var(--card))'
  if (fillPending) base = `color-mix(in oklab, var(--primary) 7%, ${base})`
  if (changed) base = `color-mix(in oklab, var(--warning) 8%, ${base})`
  return base
}

/** The cell text's muted italic: a binary value always reads the
 *  muted italic (a marker, not data — whatever the NULL style says),
 *  an explicit NULL does only under the italic-gray style. */
export function mutedItalicOf(value: unknown, nullStyle: NullStyle): boolean {
  return isBinaryValue(value) || (isNull(value) && nullStyle === 'italic-gray')
}
