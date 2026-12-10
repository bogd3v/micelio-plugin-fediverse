import { describe, expect, it } from 'vitest'
import { firstRow } from '../server/src/utils/first-row'

describe('firstRow', () => {
  it('answers the first row of a result', () => {
    expect(firstRow([{ id: 1 }, { id: 2 }])).toEqual({ id: 1 })
  })

  it('throws a TypeError when there is no row, as reading one of its fields would', () => {
    expect(() => firstRow([])).toThrow(TypeError)
  })
})
