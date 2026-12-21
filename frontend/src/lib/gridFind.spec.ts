import { describe, expect, it } from 'vitest'

import { findGridMatches } from './gridFind'

describe('findGridMatches', () => {
  const rows = [
    ['alice', 30, null],
    ['Bob', null, { binary: 2048 }],
  ]

  it('matches case-insensitively across all rows in column order', () => {
    expect(findGridMatches(rows, [0, 1, 2], 'ALICE', 'italic-gray')).toEqual([
      { row: 0, column: 0 },
    ])
  })

  it('reads a null as the grid paints it — the NULL style decides what it says', () => {
    expect(findGridMatches(rows, [0, 1, 2], 'null', 'italic-gray')).toEqual([
      { row: 0, column: 2 },
      { row: 1, column: 1 },
    ])
    // the empty style paints nothing — there is no text to find
    expect(findGridMatches(rows, [0, 1, 2], 'null', 'empty')).toEqual([])
  })

  it('reads a binary cell as its label — not its wire form', () => {
    expect(findGridMatches(rows, [0, 1, 2], 'binary', 'italic-gray')).toEqual([
      { row: 1, column: 2 },
    ])
  })

  it('walks the given column order within a row — the visual order, not the raw one', () => {
    // reading order is row-major; the column order decides which match
    // inside one row the walk reaches first
    const row = ['needle', null, 'needle']
    expect(findGridMatches([row], [2, 0, 1], 'needle', 'italic-gray')).toEqual([
      { row: 0, column: 2 },
      { row: 0, column: 0 },
    ])
    expect(findGridMatches([row], [0, 1, 2], 'needle', 'italic-gray')).toEqual([
      { row: 0, column: 0 },
      { row: 0, column: 2 },
    ])
  })

  it('matches nothing on an empty query', () => {
    expect(findGridMatches(rows, [0, 1, 2], '', 'italic-gray')).toEqual([])
  })
})
