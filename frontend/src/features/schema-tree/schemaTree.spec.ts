import { describe, expect, it } from 'vitest'
import type { Schema, TableName } from '@/api/metadata'
import {
  buildPinModel,
  buildSearchFilter,
  collapseTailHeight,
  pinnedLayout,
  scrollForIndex,
  shrinkCollapseTail,
  visibleRowRange,
} from './schemaTree'

const connections = [{ id: 'c1' }, { id: 'c2' }]

const schemas: Record<string, Schema[]> = {
  c1: [{ name: 'shop' }, { name: 'audit' }],
  c2: [{ name: 'archive' }],
}

const tables: Record<string, TableName[]> = {
  'c1:shop': [
    { schema: 'shop', name: 'orders', kind: 'table' },
    { schema: 'shop', name: 'order_items', kind: 'table' },
  ],
  'c1:audit': [],
  'c2:archive': [{ schema: 'archive', name: 'orders_2023', kind: 'view' }],
}

describe('buildSearchFilter', () => {
  it('collects matching tables under their schema path', () => {
    const model = buildSearchFilter(connections, schemas, tables, /order/i)
    expect(model.get('c1')).toEqual([
      { schema: { name: 'shop' }, tables: [tables['c1:shop'][0], tables['c1:shop'][1]] },
    ])
    expect(model.get('c2')).toEqual([
      { schema: { name: 'archive' }, tables: [tables['c2:archive'][0]] },
    ])
  })

  it('keeps a schema whose own name matches even without matching tables', () => {
    const model = buildSearchFilter(connections, schemas, tables, /^audit$/)
    expect(model.get('c1')).toEqual([{ schema: { name: 'audit' }, tables: [] }])
  })

  it('never pulls a schema-hit whole table list — only name matches render', () => {
    const model = buildSearchFilter(connections, schemas, tables, /^shop$/)
    expect(model.get('c1')).toEqual([{ schema: { name: 'shop' }, tables: [] }])
  })

  it('excludes unopened connections by construction', () => {
    const model = buildSearchFilter([...connections, { id: 'c3' }], schemas, tables, /archive/)
    expect(model.has('c3')).toBe(false)
  })
})

describe('visibleRowRange', () => {
  it('covers the viewport padded by overscan, end exclusive', () => {
    // rows 2..6 sit in view; 2 overscan rows each side
    expect(visibleRowRange(48, 120, 100, 24, 2)).toEqual({ start: 0, end: 9 })
    // a bottom-edge crossing pulls the next row in (ceil)
    expect(visibleRowRange(60, 120, 100, 24, 2)).toEqual({ start: 0, end: 10 })
  })

  it('stays honest on degenerate input: no rows, no viewport', () => {
    expect(visibleRowRange(0, 120, 0, 24, 2)).toEqual({ start: 0, end: 0 })
    // first mount before layout gives the container a height
    expect(visibleRowRange(0, 0, 3, 24, 0)).toEqual({ start: 0, end: 0 })
  })
})

describe('scrollForIndex', () => {
  it('nearest leaves a fully visible row, pulls edges into view', () => {
    expect(scrollForIndex(2, 48, 120, 24, 'nearest')).toBe(48)
    expect(scrollForIndex(0, 96, 120, 24, 'nearest')).toBe(0)
    expect(scrollForIndex(9, 48, 120, 24, 'nearest')).toBe(120)
  })

  it('center centers the row and clamps at the top', () => {
    expect(scrollForIndex(5, 48, 120, 24, 'center')).toBe(72)
    expect(scrollForIndex(0, 48, 120, 24, 'center')).toBe(0)
  })

  it('topInset lands a pulled row just below the pinned band and clamps at top', () => {
    // row 5 sits above the band bottom (192): pulled so it lands at 48,
    // the band's lower edge
    expect(scrollForIndex(5, 144, 120, 24, 'nearest', 48)).toBe(120 - 48)
    // a row already below the band stays untouched
    expect(scrollForIndex(8, 144, 120, 24, 'nearest', 48)).toBe(144)
    // pulling a row whose top is shallower than topInset clamps at 0
    expect(scrollForIndex(1, 144, 120, 24, 'nearest', 48)).toBe(0)
  })
})

describe('buildPinModel', () => {
  // conn(0) → schema(1) → group(2) → view(3); then a plain table(2)
  const depths = [0, 1, 2, 3, 2]

  it('walks ancestry through the group: a view chains to conn and schema', () => {
    const model = buildPinModel(depths)
    expect(model.parentOf).toEqual([-1, 0, 1, 2, 1])
    // the depth ≤ 1 filter keeps the view's chain at conn + schema
  })

  it('nextShallow jumps whole subtrees: the schema ends past the group', () => {
    const model = buildPinModel(depths)
    expect(model.nextShallow).toEqual([5, 5, 4, 4, 5])
  })
})

describe('pinnedLayout', () => {
  // conn A, schema S1, three tables, schema S2, two tables, conn B, schema S3
  const depths = [0, 1, 2, 2, 2, 1, 2, 2, 0, 1]
  const model = buildPinModel(depths)
  const RH = 10

  it('scrolls both strips away and pins the table until the next table pushes it out', () => {
    // Schema includes a category strip. The table has a section strip and two fields.
    const tree = buildPinModel([0, 1, 2, 3, 3, 3, 2, 1])
    const offsets = [0, 10, 35, 45, 60, 70, 80, 90, 100]
    const rowAt = (y: number) => offsets.findIndex((top) => top > y) - 1
    const layout = (top: number) => pinnedLayout(tree, RH, top, offsets, rowAt)
    expect(layout(5).bandHeight).toBe(20)
    expect(layout(25).bandHeight).toBe(30)
    expect(layout(45).rows[2]).toEqual({ index: 2, top: 65, stuck: true })
    expect(layout(55).bandHeight).toBe(25)
    expect(layout(60).bandHeight).toBe(20)
    expect(layout(75).bandHeight).toBe(15)
  })

  it('pins both connection and schema as soon as scroll moves past the top', () => {
    // At viewTop = 5, S1 (natural 10) already sits at the connection's bottom
    // edge (15) rather than sliding behind A until viewTop reaches 10.
    const layout = pinnedLayout(model, RH, 5)
    expect(layout.rows).toEqual([
      { index: 0, top: 5, stuck: true },
      { index: 1, top: 15, stuck: true },
    ])
    expect(layout.bandHeight).toBe(2 * RH)
  })

  it('pushes S1 under A as S2 arrives, then hands off to S2 without a jump', () => {
    // S2 (natural 50) halfway through pushing S1 (pushedTo 40) behind A
    const pushing = pinnedLayout(model, RH, 35)
    expect(pushing.rows).toEqual([
      { index: 0, top: 35, stuck: true },
      { index: 1, top: 40, stuck: true },
    ])
    expect(pushing.bandHeight).toBe(15)

    // S2 meets A's lower edge at its natural slot, then immediately pins
    expect(pinnedLayout(model, RH, 40)).toEqual({
      rows: [
        { index: 0, top: 40, stuck: true },
        { index: 5, top: 50, stuck: false },
      ],
      bandHeight: RH,
    })
    expect(pinnedLayout(model, RH, 45)).toEqual({
      rows: [
        { index: 0, top: 45, stuck: true },
        { index: 5, top: 55, stuck: true },
      ],
      bandHeight: 2 * RH,
    })
  })

  it('pushes S2 under A and then pushes A out as the next connection arrives', () => {
    // Conn B (natural 80) pushes S2 first, then pushes Conn A past the top
    const pushingSchema = pinnedLayout(model, RH, 65)
    expect(pushingSchema.rows).toEqual([
      { index: 0, top: 65, stuck: true },
      { index: 5, top: 70, stuck: true },
    ])
    expect(pushingSchema.bandHeight).toBe(15)

    const pushingConn = pinnedLayout(model, RH, 75)
    expect(pushingConn.rows).toEqual([{ index: 0, top: 70, stuck: true }])
    expect(pushingConn.bandHeight).toBe(5)
  })

  it('unpins at the top of the list and inside top padding', () => {
    expect(pinnedLayout(model, RH, 0)).toEqual({
      rows: [
        { index: 0, top: 0, stuck: false },
        { index: 1, top: 10, stuck: false },
      ],
      bandHeight: 0,
    })
    expect(pinnedLayout(model, RH, -4)).toEqual({ rows: [], bandHeight: 0 })
  })
})

describe('collapseTailHeight / shrinkCollapseTail', () => {
  it('returns 0 when natural content already covers scrollTop', () => {
    expect(collapseTailHeight(500, 2000, 600, 4)).toBe(0)
    expect(collapseTailHeight(400, 1000, 600, 4)).toBe(0)
  })

  it('pads the exact shortfall for both long and shorter-than-viewport collapsed trees', () => {
    // Still taller than viewport: naturalMax = 400, need 520 → tail = 120
    expect(collapseTailHeight(520, 1000, 600, 4)).toBe(120)
    // Shorter than viewport: naturalMax = 0, need 124 → scrollHeight = 724, tail = 572
    expect(collapseTailHeight(124, 152, 600, 4)).toBe(572)
  })

  it('does not create a phantom scrollbar when no rows sit above the viewport', () => {
    // Collapsing row 0 (or first schema under row 0) lands at scrollTop = padTop
    expect(collapseTailHeight(4, 32, 600, 4)).toBe(0)
    expect(collapseTailHeight(0, 32, 600, 4)).toBe(0)
  })

  it('reclaims incrementally on upward scroll and drops to 0 at naturalMax', () => {
    // Tall tree (naturalMax = 400)
    expect(shrinkCollapseTail(120, 460, 1000, 600)).toBe(60)
    expect(shrinkCollapseTail(60, 400, 1000, 600)).toBe(0)
    expect(shrinkCollapseTail(60, 380, 1000, 600)).toBe(0)

    // Short tree (naturalMax = 0)
    expect(shrinkCollapseTail(572, 60, 152, 600)).toBe(508)
    expect(shrinkCollapseTail(508, 0, 152, 600)).toBe(0)
  })

  it('reclaims when the tree grows and never grows on resize or scroll', () => {
    // Re-expanding the collapsed branch drops tail to 0
    expect(shrinkCollapseTail(572, 124, 2552, 600)).toBe(0)
    // Partial expansion replaces tail 1:1 with real rows
    expect(shrinkCollapseTail(572, 124, 200, 600)).toBe(524)
    // Viewport growing taller never increases the tail
    expect(shrinkCollapseTail(120, 520, 1000, 700)).toBe(120)
  })
})
