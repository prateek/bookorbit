import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import { bookMetadata, libraries } from '../../db/schema';

/**
 * The unit a "books read" count counts. A book in a library with `countSeriesAsOneBook` on that
 * has a primary series counts as its series: within any counting window (a year, a month, all
 * time) every finished book of one series adds up to one book. Everything else counts as
 * `rowKey`: a work key counts linked editions once, a status or attempt id counts every row.
 *
 * The enclosing query must join `libraries` on the book's library and `bookMetadata` on the book.
 * Left joins keep a finished book whose row was deleted, which then counts as its own `rowKey`.
 */
export function bookCountUnitSql(rowKey: SQLWrapper): SQL<string> {
  return sql<string>`case when ${isSeriesCountUnitSql()} then 's' || ${bookMetadata.seriesId} else (${rowKey})::text end`;
}

/** Whether a row's {@link bookCountUnitSql} is its series rather than the row itself. */
export function isSeriesCountUnitSql(): SQL<boolean> {
  return sql<boolean>`${libraries.countSeriesAsOneBook} and ${bookMetadata.seriesId} is not null`;
}

export function countBookUnitsSql(rowKey: SQLWrapper): SQL<number> {
  return sql<number>`count(distinct ${bookCountUnitSql(rowKey)})::int`;
}
