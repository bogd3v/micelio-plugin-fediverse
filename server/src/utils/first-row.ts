/**
 * The first row of a result that must hold one, such as the rows of a record just written.
 *
 * @remarks
 * A form of `rows[0]` that is typed as a row: `reduce` with no initial value answers the first
 * element when the callback keeps it.
 *
 * @throws `TypeError` when there is no row.
 */
export function firstRow<Row>(rows: readonly Row[]): Row {
  return rows.reduce((first) => first)
}
