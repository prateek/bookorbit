import { Inject, Injectable } from '@nestjs/common';
import { SQL, and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, not, or, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import {
  type BookIssue,
  type ContentFilterRules,
  type IssueYear,
  type SeriesBookSort,
  type SeriesKind,
  type SeriesKindCounts,
  type SeriesUnit,
  type SeriesUnitClass,
  isUnplacedInSeries,
  seriesRunOf,
  seriesUnitClass,
} from '@bookorbit/types';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { accentInsensitiveIlike, buildSearchPattern } from '../../common/utils/accent-insensitive-search.utils';
import { toBookIssue } from '../../common/utils/published-date-precision.utils';
import { compareSeriesIndexSql, compareSeriesVolumeSql, sameDateIssueOrderBy, seriesReadingOrderBy } from '../../common/utils/series-index-sql.utils';
import { seriesUnitClassFilter } from '../../common/utils/series-unit.utils';
import { DB } from '../../db';
import { bookPublicationDateOrderBy } from '../../db/book-publication-date-sql';
import { workKeySql } from '../../db/book-work-key';
import { LINK_FOLDED_BY_PREFERENCE_SQL, LINK_FOLDED_COUNT_SQL, linkMembersCte } from '../../db/link-collapse-sql';
import { seriesHasGapsSql } from '../../db/series-gaps-sql';
import * as schema from '../../db/schema';
import {
  authors,
  bookAuthors,
  bookFiles,
  bookMetadata,
  books,
  bookSeries,
  bookSeriesMemberships,
  libraries,
  userBookStatus,
  userUnfollowedSeries,
} from '../../db/schema';
import type { SeriesListSort, SortDirection } from './dto/list-series.dto';
import type { SeriesBookReadState } from './dto/list-series-books.dto';
import { issueYearFilter } from './magazine.repository';
import { datedIssuePosition, issueDateOrderBy, magazineIssueOrderBy } from './utils/issue-order-sql';

type Db = NodePgDatabase<typeof schema>;

type SeriesSummaryRow = {
  id: number;
  name: string;
  bookCount: number;
  /** Books counted once per work: linked editions count as one. */
  workCount: number;
  readCount: number;
  readingCount: number;
  chapterCount: number;
  issueCount: number;
  chapterReadCount: number;
  /** Books with neither a unit nor a number; see `isUnplacedInSeries`. */
  unplacedCount: number;
  unplacedReadCount: number;
  expectedBookCount: number | null;
  authors: string[];
  coverBookIds: number[];
  lastAddedAt: string | null;
  kind: SeriesKind;
  firstYear: number | null;
  lastYear: number | null;
  members: SeriesMemberRow[];
  membersTruncated: boolean;
  libraryNames: string[];
  next: SeriesNextMemberRow | null;
  following: boolean;
};

export type SeriesVolumeMember = {
  seriesIndex: string | null;
  unit: SeriesUnit | null;
  /** The run a chapter or issue belongs to. */
  volumeIndex?: string | null;
  status: string | null;
};

/** One book of a series, as the list needs it to draw the volume ladder. */
export type SeriesMemberRow = SeriesVolumeMember & {
  bookId: number;
  title: string | null;
};

export type SeriesLadderRow = {
  id: number;
  name: string;
  expectedBookCount: number | null;
  members: SeriesMemberRow[];
  membersTruncated: boolean;
};

export type SeriesFacetRow = {
  all: number;
  notStarted: number;
  inProgress: number;
  complete: number;
  hasGaps: number;
};

/**
 * Books of one series the list will read to build its ladder. Far above any real series length,
 * and only a backstop: a series past it reports its counts but no ladder detail and no gaps,
 * because naming a volume missing needs every sibling in hand. The up-next pointer does not
 * depend on it: {@link SeriesRepository.fetchNextMembers} finds it in SQL over the whole series.
 */
const SERIES_MEMBER_SCAN_LIMIT = 400;

/** `isUnplacedInSeries` over the memberships. */
const unplacedInSeries = and(isNull(bookSeriesMemberships.seriesUnit), isNull(bookSeriesMemberships.seriesIndex))!;

const FIRST_ISSUE_YEAR = sql<number | null>`extract(year FROM min(${bookSeriesMemberships.seriesOrderDate}))::int`;
const LAST_ISSUE_YEAR = sql<number | null>`extract(year FROM max(${bookSeriesMemberships.seriesOrderDate}))::int`;

/** The book a series continues with, as {@link SeriesRepository.fetchNextMembers} picks it. */
export type SeriesNextMemberRow = {
  bookId: number;
  seriesIndex: string | null;
  unit: SeriesUnit | null;
  volumeIndex: string | null;
  title: string | null;
  status: string | null;
};

/** The continue target of one series, resolved down to the file the reader should open. */
export type SeriesContinueRow = SeriesNextMemberRow & {
  fileId: number | null;
  format: string | null;
};

type AnchoredPage = { page: number; size: number; sort: SeriesBookSort; anchorBookId?: number };

export type SeriesNextBookRow = {
  bookId: number;
  title: string | null;
  seriesIndex: string | null;
  seriesUnit: SeriesUnit | null;
  seriesVolumeIndex: string | null;
  fileId: number;
  format: string | null;
  /** Set for an issue of a magazine. */
  issue: BookIssue | null;
};

type SeriesDetailRow = {
  id: number;
  name: string;
  bookCount: number;
  workCount: number;
  readCount: number;
  readingCount: number;
  expectedBookCount: number | null;
  authors: string[];
  indices: string[];
  /** Empty for a magazine, which has neither gaps nor a ladder to read them for. */
  members: SeriesVolumeMember[];
  kind: SeriesKind;
  firstYear: number | null;
  lastYear: number | null;
  undatedCount: number;
};

@Injectable()
export class SeriesRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private buildLibraryFilter(libraryIds: number[]): SQL {
    return inArray(books.libraryId, libraryIds);
  }

  private buildAuthorNameMatchCondition(pattern: string): SQL {
    return sql`${books.id} IN (
      SELECT ${bookAuthors.bookId} FROM ${bookAuthors}
      INNER JOIN ${authors} ON ${authors.id} = ${bookAuthors.authorId}
      WHERE ${accentInsensitiveIlike(authors.name, pattern)}
    )`;
  }

  async findPage(params: {
    q?: string;
    page: number;
    size: number;
    sort: SeriesListSort;
    order: SortDirection;
    libraryIds: number[];
    userId: number;
    completionStatus?: string;
    author?: string;
    kind?: SeriesKind;
    contentFilters?: ContentFilterRules;
  }): Promise<{ items: SeriesSummaryRow[]; total: number; facets: SeriesFacetRow; page: number; size: number }> {
    const libraryFilter = this.buildLibraryFilter(params.libraryIds);
    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];

    const conditions: SQL[] = [libraryFilter, ...filterClauses];
    if (params.kind) conditions.push(eq(bookSeries.kind, params.kind));

    if (params.q) {
      const qPattern = buildSearchPattern(params.q);
      const authorNameMatch = this.buildAuthorNameMatchCondition(qPattern);
      conditions.push(sql`(${accentInsensitiveIlike(bookSeries.name, qPattern)} OR ${authorNameMatch})`);
    }

    if (params.author) {
      const authorPattern = buildSearchPattern(params.author);
      conditions.push(this.buildAuthorNameMatchCondition(authorPattern));
    }

    const baseWhere = and(...conditions)!;

    const bookCountExpr = sql<number>`count(distinct ${books.id})::int`;
    const readCountExpr = sql<number>`count(distinct CASE WHEN ${userBookStatus.status} = 'read' THEN ${books.id} END)::int`;
    const readingCountExpr = sql<number>`count(distinct CASE WHEN ${userBookStatus.status} = 'reading' THEN ${books.id} END)::int`;
    const lastAddedExpr = sql<string | null>`max(${books.addedAt})::text`;
    const readProgressExpr = sql<number>`
      CASE WHEN count(distinct ${books.id}) = 0 THEN 0
      ELSE (count(distinct CASE WHEN ${userBookStatus.status} = 'read' THEN ${books.id} END)::float / count(distinct ${books.id})::float)
      END`;
    const nameExpr = sql<string>`${bookSeries.name}`;

    const hasGapsExpr = seriesHasGapsSql();
    const completionHaving = this.buildCompletionHaving(params.completionStatus, bookCountExpr, readCountExpr, hasGapsExpr);
    const sortExpr = this.buildSortExpression(params.sort, params.order, nameExpr, bookCountExpr, lastAddedExpr, readProgressExpr, params.q);

    // Facets are counted before the completion filter, so the tab a user is standing on can
    // still show what the other tabs hold. One pass replaces the separate total query.
    const facetSource = this.db
      // Raw SQL selected through a subquery has to carry its own alias, or referencing it
      // from the outer FILTER throws before a query is ever sent.
      .select({
        bookCount: bookCountExpr.as('book_count'),
        readCount: readCountExpr.as('read_count'),
        hasGaps: hasGapsExpr.as('has_gaps'),
      })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, params.userId)))
      .where(baseWhere)
      .groupBy(bookSeries.id, bookSeries.name, bookSeries.expectedBookCount, bookSeries.kind)
      .as('series_groups');

    const facetQuery = this.db
      .select({
        all: sql<number>`count(*)::int`,
        notStarted: sql<number>`count(*) FILTER (WHERE ${facetSource.readCount} = 0)::int`,
        inProgress: sql<number>`count(*) FILTER (WHERE ${facetSource.readCount} > 0 AND ${facetSource.readCount} < ${facetSource.bookCount})::int`,
        complete: sql<number>`count(*) FILTER (WHERE ${facetSource.readCount} = ${facetSource.bookCount})::int`,
        hasGaps: sql<number>`count(*) FILTER (WHERE ${facetSource.hasGaps})::int`,
      })
      .from(facetSource);

    const dataQuery = this.db
      .select({
        id: bookSeries.id,
        name: bookSeries.name,
        bookCount: bookCountExpr,
        readCount: readCountExpr,
        readingCount: readingCountExpr,
        chapterCount: sql<number>`count(distinct CASE WHEN ${bookSeriesMemberships.seriesUnit} = 'chapter' THEN ${books.id} END)::int`,
        issueCount: sql<number>`count(distinct CASE WHEN ${bookSeriesMemberships.seriesUnit} = 'issue' THEN ${books.id} END)::int`,
        chapterReadCount: sql<number>`count(distinct CASE WHEN ${userBookStatus.status} = 'read' AND ${bookSeriesMemberships.seriesUnit} IN ('chapter', 'issue') THEN ${books.id} END)::int`,
        unplacedCount: sql<number>`count(distinct CASE WHEN ${unplacedInSeries} THEN ${books.id} END)::int`,
        unplacedReadCount: sql<number>`count(distinct CASE WHEN ${userBookStatus.status} = 'read' AND ${unplacedInSeries} THEN ${books.id} END)::int`,
        expectedBookCount: bookSeries.expectedBookCount,
        lastAddedAt: lastAddedExpr,
        kind: bookSeries.kind,
        firstYear: FIRST_ISSUE_YEAR,
        lastYear: LAST_ISSUE_YEAR,
      })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, params.userId)))
      .where(baseWhere)
      .groupBy(bookSeries.id, bookSeries.name, bookSeries.expectedBookCount, bookSeries.kind)
      .$dynamic();

    if (completionHaving) {
      dataQuery.having(completionHaving);
    }

    dataQuery.orderBy(...sortExpr);
    dataQuery.limit(params.size);
    dataQuery.offset(params.page * params.size);

    const [facetResult, seriesRows] = await Promise.all([facetQuery, dataQuery]);
    const facets: SeriesFacetRow = facetResult[0] ?? { all: 0, notStarted: 0, inProgress: 0, complete: 0, hasGaps: 0 };
    const total = this.totalForStatus(facets, params.completionStatus);

    if (seriesRows.length === 0) {
      return { items: [], total, facets, page: params.page, size: params.size };
    }

    // A magazine has no authors, ladder or numbered covers; MagazineService describes its row.
    const seriesIds = seriesRows.filter((row) => row.kind === 'books').map((row) => row.id);
    const [authorData, coverData, memberData, workCounts, nextData, unfollowedIds] = await Promise.all([
      this.fetchAuthorsForSeries(seriesIds, params.libraryIds, params.contentFilters),
      this.fetchCoverBookIds(seriesIds, params.libraryIds, params.contentFilters),
      this.fetchSeriesMembers(seriesIds, params.libraryIds, params.userId, params.contentFilters),
      this.fetchWorkCounts(
        seriesRows.map((row) => row.id),
        params.libraryIds,
        params.contentFilters,
      ),
      this.fetchNextMembers(seriesIds, params.libraryIds, params.userId, params.contentFilters),
      this.findUnfollowedSeriesIds(
        params.userId,
        seriesRows.map((row) => row.id),
      ),
    ]);

    const items: SeriesSummaryRow[] = seriesRows.map((row) => {
      const members = memberData.get(row.id);
      return {
        id: row.id,
        name: row.name,
        bookCount: row.bookCount,
        workCount: workCounts.get(row.id) ?? row.bookCount,
        readCount: row.readCount,
        readingCount: row.readingCount,
        chapterCount: Number(row.chapterCount),
        issueCount: Number(row.issueCount),
        chapterReadCount: Number(row.chapterReadCount),
        unplacedCount: Number(row.unplacedCount),
        unplacedReadCount: Number(row.unplacedReadCount),
        expectedBookCount: row.expectedBookCount ?? null,
        authors: authorData.get(row.id) ?? [],
        coverBookIds: coverData.get(row.id) ?? [],
        lastAddedAt: row.lastAddedAt,
        kind: row.kind,
        firstYear: row.firstYear,
        lastYear: row.lastYear,
        members: members?.rows ?? [],
        membersTruncated: members?.truncated ?? false,
        libraryNames: members?.libraryNames ?? [],
        next: nextData.get(row.id) ?? null,
        following: !unfollowedIds.has(row.id),
      };
    });

    return { items, total, facets, page: params.page, size: params.size };
  }

  private totalForStatus(facets: SeriesFacetRow, status: string | undefined): number {
    switch (status) {
      case 'not_started':
        return facets.notStarted;
      case 'in_progress':
        return facets.inProgress;
      case 'complete':
        return facets.complete;
      case 'has_gaps':
        return facets.hasGaps;
      default:
        return facets.all;
    }
  }

  /** A few series by id with their members, for a page that draws their ladders outside the list. */
  async findLadderRows(params: {
    seriesIds: number[];
    userId: number;
    libraryIds: number[];
    contentFilters?: ContentFilterRules;
  }): Promise<SeriesLadderRow[]> {
    if (params.seriesIds.length === 0 || params.libraryIds.length === 0) return [];
    const [rows, members] = await Promise.all([
      this.db
        .select({ id: bookSeries.id, name: bookSeries.name, expectedBookCount: bookSeries.expectedBookCount })
        .from(bookSeries)
        .where(and(inArray(bookSeries.id, params.seriesIds), eq(bookSeries.kind, 'books'))),
      this.fetchSeriesMembers(params.seriesIds, params.libraryIds, params.userId, params.contentFilters),
    ]);
    return rows.flatMap((row) => {
      const held = members.get(row.id);
      return held ? [{ ...row, members: held.rows, membersTruncated: held.truncated }] : [];
    });
  }

  async countSeries(params: { libraryIds: number[]; contentFilters?: ContentFilterRules }): Promise<SeriesKindCounts> {
    if (params.libraryIds.length === 0) return { books: 0, periodicals: 0 };

    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];

    const [row] = await this.db
      .select({
        all: sql<number>`count(distinct ${bookSeriesMemberships.seriesId})::int`,
        periodicals: sql<number>`(count(distinct ${bookSeriesMemberships.seriesId}) FILTER (WHERE ${bookSeriesMemberships.seriesId} IN (SELECT magazine.id FROM book_series magazine WHERE magazine.kind = 'periodical')))::int`,
      })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(and(this.buildLibraryFilter(params.libraryIds), ...filterClauses));

    const periodicals = Number(row?.periodicals ?? 0);
    return { books: Number(row?.all ?? 0) - periodicals, periodicals };
  }

  /** Whether the series has at least one book the user can see; one indexed probe, however long the series. */
  async isSeriesVisible(params: { seriesId: number; libraryIds: number[]; contentFilters?: ContentFilterRules }): Promise<boolean> {
    if (params.libraryIds.length === 0) return false;
    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];
    const [row] = await this.db
      .select({ one: sql<number>`1` })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(and(eq(bookSeriesMemberships.seriesId, params.seriesId), this.buildLibraryFilter(params.libraryIds), ...filterClauses))
      .limit(1);
    return row != null;
  }

  async findUnfollowedSeriesIds(userId: number, seriesIds: number[]): Promise<Set<number>> {
    if (seriesIds.length === 0) return new Set();
    const rows = await this.db
      .select({ seriesId: userUnfollowedSeries.seriesId })
      .from(userUnfollowedSeries)
      .where(and(eq(userUnfollowedSeries.userId, userId), inArray(userUnfollowedSeries.seriesId, seriesIds)));
    return new Set(rows.map((row) => row.seriesId));
  }

  /** Idempotent: following a followed series or unfollowing an unfollowed one changes nothing. */
  async setFollowing(userId: number, seriesId: number, following: boolean): Promise<void> {
    if (following) {
      await this.db.delete(userUnfollowedSeries).where(and(eq(userUnfollowedSeries.userId, userId), eq(userUnfollowedSeries.seriesId, seriesId)));
      return;
    }
    await this.db.insert(userUnfollowedSeries).values({ userId, seriesId }).onConflictDoNothing();
  }

  async findDetail(params: {
    seriesId: number;
    userId: number;
    libraryIds: number[];
    contentFilters?: ContentFilterRules;
  }): Promise<SeriesDetailRow | null> {
    const libraryFilter = this.buildLibraryFilter(params.libraryIds);
    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];

    const rows = await this.db
      .select({
        id: bookSeries.id,
        name: bookSeries.name,
        expectedBookCount: bookSeries.expectedBookCount,
        bookCount: sql<number>`count(distinct ${books.id})::int`,
        workCount: sql<number>`count(distinct ${workKeySql(books.id)})::int`,
        readCount: sql<number>`count(distinct CASE WHEN ${userBookStatus.status} = 'read' THEN ${books.id} END)::int`,
        readingCount: sql<number>`count(distinct CASE WHEN ${userBookStatus.status} = 'reading' THEN ${books.id} END)::int`,
        kind: bookSeries.kind,
        firstYear: FIRST_ISSUE_YEAR,
        lastYear: LAST_ISSUE_YEAR,
        undatedCount: sql<number>`(count(*) FILTER (WHERE ${bookSeriesMemberships.seriesOrderDate} IS NULL))::int`,
      })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, params.userId)))
      .where(and(eq(bookSeries.id, params.seriesId), libraryFilter, ...filterClauses))
      .groupBy(bookSeries.id, bookSeries.name, bookSeries.expectedBookCount, bookSeries.kind);

    if (rows.length === 0) return null;

    const row = rows[0];
    const { kind, firstYear, lastYear, undatedCount } = row;
    const counts = {
      bookCount: row.bookCount,
      workCount: row.workCount,
      readCount: row.readCount,
      readingCount: row.readingCount ?? 0,
      kind,
      firstYear,
      lastYear,
      undatedCount,
    };
    if (kind === 'periodical') {
      return { id: row.id, name: row.name, ...counts, expectedBookCount: null, authors: [], indices: [], members: [] };
    }

    const [authorsMap, memberRows] = await Promise.all([
      this.fetchAuthorsForSeries([params.seriesId], params.libraryIds, params.contentFilters),
      this.db
        .select({
          seriesIndex: bookSeriesMemberships.seriesIndex,
          unit: bookSeriesMemberships.seriesUnit,
          volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
          status: userBookStatus.status,
        })
        .from(books)
        .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
        .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, params.userId)))
        .where(and(eq(bookSeriesMemberships.seriesId, params.seriesId), libraryFilter, ...filterClauses)),
    ]);

    const indices = memberRows.map((row) => row.seriesIndex).filter((index): index is string => index !== null);

    return {
      id: row.id,
      name: row.name,
      ...counts,
      expectedBookCount: row.expectedBookCount ?? null,
      authors: authorsMap.get(params.seriesId) ?? [],
      indices,
      members: memberRows,
    };
  }

  /** Books the viewer can see: these libraries, under their content filters. */
  buildVisibleBooksWhere(libraryIds: number[], contentFilters?: ContentFilterRules): SQL {
    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    return and(this.buildLibraryFilter(libraryIds), ...filterClauses)!;
  }

  async findBookIds(params: {
    seriesId: number;
    kind: SeriesKind;
    page: number;
    size: number;
    sort: SeriesBookSort;
    order: SortDirection;
    libraryIds: number[];
    userId: number;
    readState?: SeriesBookReadState;
    anchorBookId?: number;
    contentFilters?: ContentFilterRules;
    /** Fold linked editions into the one this user read last, else the main one. */
    collapseLinked?: { userId: number };
    /** Only volumes (with unclassified books) or only chapters and issues; omitted lists all. */
    unitClass?: SeriesUnitClass;
    /** Only issues of one year of a magazine, or those without a date. */
    year?: IssueYear;
  }): Promise<{ bookIds: number[]; total: number; bookTotal: number; page: number }> {
    const libraryFilter = this.buildLibraryFilter(params.libraryIds);
    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];
    if (params.readState === 'unread') filterClauses.push(not(this.buildReadByUserCondition(params.userId)));
    const orderBy = this.buildBookSortExpression(params.sort, params.order, params.kind);
    if (params.collapseLinked) {
      return this.findBookIdsLinkCollapsed({ ...params, userId: params.collapseLinked.userId, filterClauses, orderBy });
    }
    const unitFilter = params.unitClass ? seriesUnitClassFilter(bookSeriesMemberships.seriesUnit, params.unitClass) : undefined;
    const yearFilter = params.year === undefined ? undefined : issueYearFilter(bookSeriesMemberships.seriesOrderDate, params.year);
    const where = and(eq(bookSeriesMemberships.seriesId, params.seriesId), unitFilter, yearFilter, libraryFilter, ...filterClauses)!;
    const page = await this.resolveAnchorPage(where, orderBy, params);

    const [dataRows, [{ total }]] = await Promise.all([
      this.db
        .select({ id: books.id })
        .from(books)
        .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(where)
        .orderBy(...orderBy)
        .limit(params.size)
        .offset(page * params.size),
      this.db
        .select({ total: count() })
        .from(books)
        .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(where),
    ]);

    return { bookIds: dataRows.map((r) => r.id), total: Number(total), bookTotal: Number(total), page };
  }

  /**
   * Books of one series the user has not marked read, limited to those numbered at or below
   * `upToIndex` in this series when it is given. The index is compared on this series'
   * membership only, so a book that also sits early in another series is not caught, and
   * unnumbered books are included only when the whole series is being marked. `unitClass` keeps
   * "up to Ch. 12" from also marking Vol. 1 to 12 of a series that holds both.
   */
  async findUnreadBookIds(params: {
    seriesId: number;
    userId: number;
    libraryIds: number[];
    upToIndex?: string;
    unitClass?: SeriesUnitClass;
    contentFilters?: ContentFilterRules;
  }): Promise<number[]> {
    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];
    const conditions: SQL[] = [
      eq(bookSeriesMemberships.seriesId, params.seriesId),
      this.buildLibraryFilter(params.libraryIds),
      ...filterClauses,
      not(this.buildReadByUserCondition(params.userId)),
    ];
    if (params.upToIndex !== undefined) {
      conditions.push(compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '<=', params.upToIndex));
    }
    if (params.unitClass) conditions.push(seriesUnitClassFilter(bookSeriesMemberships.seriesUnit, params.unitClass));

    const rows = await this.db
      .selectDistinct({ id: books.id })
      .from(books)
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(...conditions));

    return rows.map((row) => row.id);
  }

  private buildReadByUserCondition(userId: number): SQL {
    return sql`EXISTS (
      SELECT 1 FROM ${userBookStatus}
      WHERE ${userBookStatus.bookId} = ${books.id} AND ${userBookStatus.userId} = ${userId} AND ${userBookStatus.status} = 'read'
    )`;
  }

  /**
   * The page of the series listing that holds `anchorBookId`, so a "jump to" can open the list
   * there instead of paging through every earlier chapter. Only the series-order sort can be
   * anchored; any other sort, or an anchor outside the filtered set, keeps the requested page.
   */
  private async resolveAnchorPage(where: SQL, orderBy: SQL[], params: AnchoredPage): Promise<number> {
    if (params.sort !== 'seriesIndex' || params.anchorBookId === undefined) return params.page;

    const placed = this.db
      .select({ id: books.id, position: anchorPosition(orderBy).as('position') })
      .from(books)
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(where)
      .as('placed');
    const [anchor] = await this.db.select({ position: placed.position }).from(placed).where(eq(placed.id, params.anchorBookId)).limit(1);

    return anchor ? Math.floor((Number(anchor.position) - 1) / params.size) : params.page;
  }

  /**
   * The book the user should continue a series with, and the file the reader should open for it.
   * Same rule as the series list's up-next pointer; see {@link fetchNextMembers}.
   */
  async findContinueTarget(params: {
    seriesId: number;
    userId: number;
    libraryIds: number[];
    formats: string[];
    contentFilters?: ContentFilterRules;
  }): Promise<SeriesContinueRow | null> {
    const next = (await this.fetchNextMembers([params.seriesId], params.libraryIds, params.userId, params.contentFilters)).get(params.seriesId);
    if (!next) return null;
    if (params.formats.length === 0) return { ...next, fileId: null, format: null };

    const [file] = await this.db
      .select({ fileId: bookFiles.id, format: bookFiles.format })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .where(and(eq(bookFiles.bookId, next.bookId), eq(bookFiles.role, 'content'), inArray(sql`lower(${bookFiles.format})`, params.formats)))
      .orderBy(sql`(${bookFiles.id} = ${books.primaryFileId}) DESC`, sql`${bookFiles.sortOrder} ASC NULLS LAST`, asc(bookFiles.id))
      .limit(1);

    return { ...next, fileId: file?.fileId ?? null, format: file?.format ?? null };
  }

  /**
   * {@link findBookIds} with linked editions folded. Membership moves into an `IN` subquery so the
   * same predicate can feed `linkMembersCte`, which reads only books and their metadata; only
   * editions in this series compete, and the card keeps its representative's series position.
   */
  private async findBookIdsLinkCollapsed(params: {
    seriesId: number;
    page: number;
    size: number;
    sort: SeriesBookSort;
    anchorBookId?: number;
    libraryIds: number[];
    userId: number;
    filterClauses: SQL[];
    orderBy: SQL[];
    unitClass?: SeriesUnitClass;
    /** Only issues of one year of a magazine, or those without a date. */
    year?: IssueYear;
  }): Promise<{ bookIds: number[]; total: number; bookTotal: number; page: number }> {
    const unitFilter = params.unitClass ? sql` AND ${seriesUnitClassFilter(sql.raw('bsm.series_unit'), params.unitClass)}` : sql``;
    const inSeries = sql`${books.id} IN (SELECT bsm.book_id FROM book_series_memberships bsm WHERE bsm.series_id = ${params.seriesId}${unitFilter})`;
    const visibleWhere = and(inSeries, this.buildLibraryFilter(params.libraryIds), ...params.filterClauses)!;
    const members = linkMembersCte(visibleWhere, params.userId);
    // Editions fold across the whole magazine before a year is taken, as its year rows count them.
    const ofYear = (bookId: SQL) =>
      sql`${bookId} IN (SELECT bsm.book_id FROM book_series_memberships bsm WHERE bsm.series_id = ${params.seriesId} AND ${issueYearFilter(sql.raw('bsm.series_order_date'), params.year!)})`;
    const inYear = params.year === undefined ? sql`` : sql` AND ${ofYear(sql`${books.id}`)}`;
    const foldedCount =
      params.year === undefined
        ? LINK_FOLDED_COUNT_SQL
        : sql`(SELECT count(*) FROM link_members WHERE matched_members > 1 AND pref_rn > 1 AND ${ofYear(sql`link_members.id`)})`;
    const shown = sql`
          FROM ${books}
          INNER JOIN ${bookSeriesMemberships} ON ${bookSeriesMemberships.bookId} = ${books.id} AND ${bookSeriesMemberships.seriesId} = ${params.seriesId}
          LEFT JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
          WHERE ${visibleWhere}${inYear} AND ${LINK_FOLDED_BY_PREFERENCE_SQL}`;
    let pageNumber = params.page;
    if (params.sort === 'seriesIndex' && params.anchorBookId !== undefined) {
      const anchor = await this.db.execute<{ position: string }>(sql`
        WITH ${members}
        placed AS (SELECT ${books.id} AS id, ${anchorPosition(params.orderBy)} AS position ${shown})
        SELECT position FROM placed WHERE id = ${params.anchorBookId}
      `);
      const position = anchor.rows[0]?.position;
      if (position !== undefined) pageNumber = Math.floor((Number(position) - 1) / params.size);
    }
    const [page, counts] = await Promise.all([
      this.db.execute<{ id: number }>(sql`
        WITH ${members}
        page AS (
          SELECT ${books.id} AS id
          ${shown}
          ORDER BY ${sql.join(params.orderBy, sql`, `)}
          LIMIT ${params.size} OFFSET ${pageNumber * params.size}
        )
        SELECT id FROM page
      `),
      this.db.execute<{ book_total: string; folded_count: string }>(sql`
        WITH ${members}
        counted AS (
          SELECT count(*) AS book_total
          FROM ${books}
          LEFT JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
          WHERE ${visibleWhere}${inYear}
        )
        SELECT counted.book_total, ${foldedCount} AS folded_count FROM counted
      `),
    ]);
    const bookTotal = Number(counts.rows[0]?.book_total ?? 0);
    const total = bookTotal - Number(counts.rows[0]?.folded_count ?? 0);
    return { bookIds: page.rows.map((row) => Number(row.id)), total, bookTotal, page: pageNumber };
  }

  /** Works behind each series' books: linked editions count once. One grouped query for the page. */
  private async fetchWorkCounts(seriesIds: number[], libraryIds: number[], contentFilters?: ContentFilterRules): Promise<Map<number, number>> {
    if (seriesIds.length === 0) return new Map();
    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({
        seriesId: bookSeriesMemberships.seriesId,
        workCount: sql<number>`count(distinct ${workKeySql(books.id)})::int`,
      })
      .from(books)
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(inArray(bookSeriesMemberships.seriesId, seriesIds), this.buildLibraryFilter(libraryIds), ...filterClauses))
      .groupBy(bookSeriesMemberships.seriesId);
    return new Map(rows.map((row) => [row.seriesId, Number(row.workCount)]));
  }

  /**
   * The next book of the series this user can open right now, resolved down to one file.
   * Books with no readable file of the requested formats are skipped rather than dead-ended on.
   */
  async findNextReadableBook(params: {
    seriesId: number;
    bookId: number;
    libraryIds: number[];
    formats: string[];
    contentFilters?: ContentFilterRules;
  }): Promise<SeriesNextBookRow | null> {
    if (params.formats.length === 0) return null;

    const libraryFilter = this.buildLibraryFilter(params.libraryIds);
    const position = await this.findFollowingBooks(params.seriesId, params.bookId, libraryFilter);
    if (!position) return null;
    const { kind, follows } = position;

    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];

    const [row] = await this.db
      .select({
        bookId: books.id,
        title: bookMetadata.title,
        seriesIndex: bookSeriesMemberships.seriesIndex,
        seriesUnit: bookSeriesMemberships.seriesUnit,
        seriesVolumeIndex: bookSeriesMemberships.seriesVolumeIndex,
        fileId: bookFiles.id,
        format: bookFiles.format,
        publishedDate: bookMetadata.publishedDate,
        publishedYear: bookMetadata.publishedYear,
        publishedDatePrecision: bookMetadata.publishedDatePrecision,
        issueEndDate: bookMetadata.issueEndDate,
        issueNumberEnd: bookMetadata.issueNumberEnd,
        issueLabel: bookMetadata.issueLabel,
        issueSpecial: bookMetadata.issueSpecial,
      })
      .from(books)
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(
        bookFiles,
        and(eq(bookFiles.bookId, books.id), eq(bookFiles.role, 'content'), inArray(sql`lower(${bookFiles.format})`, params.formats))!,
      )
      .where(and(eq(bookSeriesMemberships.seriesId, params.seriesId), eq(books.status, 'present'), libraryFilter, follows, ...filterClauses))
      .orderBy(
        ...(kind === 'periodical'
          ? magazineIssueOrderBy(bookSeriesMemberships, 'ASC')
          : seriesReadingOrderBy(bookSeriesMemberships, bookMetadata.publishedDate, 'ASC')),
        asc(books.id),
        sql`(${bookFiles.id} = ${books.primaryFileId}) DESC`,
        sql`${bookFiles.sortOrder} ASC NULLS LAST`,
        asc(bookFiles.id),
      )
      .limit(1);

    return row ? { ...row, issue: kind === 'periodical' ? toBookIssue(row) : null } : null;
  }

  /**
   * How many books after this one in the series the user has not read, among books they can see, with
   * linked editions counted once. Zero when the book is not in the series or not visible to them.
   */
  async countUnreadAfter(params: {
    seriesId: number;
    bookId: number;
    userId: number;
    libraryIds: number[];
    contentFilters?: ContentFilterRules;
  }): Promise<number> {
    const libraryFilter = this.buildLibraryFilter(params.libraryIds);
    const position = await this.findFollowingBooks(params.seriesId, params.bookId, libraryFilter);
    if (!position) return 0;

    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];
    const [row] = await this.db
      .select({ unread: sql<number>`count(distinct ${workKeySql(books.id)})::int` })
      .from(books)
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, params.userId)))
      .where(
        and(
          eq(bookSeriesMemberships.seriesId, params.seriesId),
          eq(books.status, 'present'),
          libraryFilter,
          position.follows,
          or(isNull(userBookStatus.status), sql`${userBookStatus.status} <> 'read'`),
          ...filterClauses,
        ),
      );

    return row?.unread ?? 0;
  }

  /** The condition that picks the books read after this one in the series; null when the book is not visible in it. */
  private async findFollowingBooks(seriesId: number, bookId: number, libraryFilter: ReturnType<SeriesRepository['buildLibraryFilter']>) {
    const [current] = await this.db
      .select({
        seriesIndex: bookSeriesMemberships.seriesIndex,
        unit: bookSeriesMemberships.seriesUnit,
        volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
        orderDate: bookSeriesMemberships.seriesOrderDate,
        publishedDate: bookMetadata.publishedDate,
        kind: bookSeries.kind,
      })
      .from(bookSeriesMemberships)
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(eq(bookSeriesMemberships.seriesId, seriesId), eq(bookSeriesMemberships.bookId, bookId), libraryFilter))
      .limit(1);

    if (!current) return null;

    // Mirrors the ascending series order, where unindexed books sort after every indexed one:
    // an indexed book can be followed by an unindexed one, an unindexed one only by another.
    const tieAfter = current.kind === 'periodical' ? gt(books.id, bookId) : followsByPublishedDateThenId(current.publishedDate, bookId);
    const laterInRun =
      current.seriesIndex === null
        ? and(isNull(bookSeriesMemberships.seriesIndex), tieAfter)!
        : or(
            compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '>', current.seriesIndex),
            and(compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '>=', current.seriesIndex), tieAfter),
            isNull(bookSeriesMemberships.seriesIndex),
          )!;
    // Runs read in order, so the last issue of v2 leads to the first of v3.
    const currentRun = seriesRunOf(current.unit, current.volumeIndex);
    const laterPosition = or(
      compareSeriesVolumeSql(bookSeriesMemberships.seriesVolumeIndex, '>', currentRun),
      and(compareSeriesVolumeSql(bookSeriesMemberships.seriesVolumeIndex, '=', currentRun), laterInRun),
    )!;
    // A dated issue only leads to another dated issue. Year-only issues close their own year.
    const orderDate = bookSeriesMemberships.seriesOrderDate;
    let afterCurrent = and(isNull(orderDate), laterPosition)!;
    if (current.orderDate !== null) {
      const currentDate = datedIssuePosition(sql`${current.orderDate}::date`, sql`${current.publishedDate}::date`);
      const candidateDate = datedIssuePosition(orderDate, bookMetadata.publishedDate);
      afterCurrent = and(
        gte(orderDate, `${current.orderDate.slice(0, 4)}-01-01`),
        or(gt(candidateDate, currentDate), and(eq(candidateDate, currentDate), laterPosition)),
      )!;
    }

    // A volume leads to the next volume and a chapter to the next chapter, never across (v1 to c1).
    const sameClass = seriesUnitClassFilter(bookSeriesMemberships.seriesUnit, seriesUnitClass(current.unit));
    // Unplaced books close the series, so every line ends in them and they lead only to each other.
    const follows = isUnplacedInSeries(current) ? and(unplacedInSeries, tieAfter)! : or(unplacedInSeries, and(sameClass, afterCurrent))!;
    return { kind: current.kind, follows };
  }

  private async fetchAuthorsForSeries(
    seriesIds: number[],
    libraryIds: number[],
    contentFilters?: ContentFilterRules,
  ): Promise<Map<number, string[]>> {
    if (seriesIds.length === 0) return new Map();

    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({
        seriesId: bookSeriesMemberships.seriesId,
        authorName: authors.name,
      })
      .from(books)
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(and(inArray(bookSeriesMemberships.seriesId, seriesIds), this.buildLibraryFilter(libraryIds), ...filterClauses))
      .groupBy(bookSeriesMemberships.seriesId, authors.name);

    const result = new Map<number, string[]>();
    for (const row of rows) {
      if (row.seriesId == null) continue;
      const list = result.get(row.seriesId) ?? [];
      list.push(row.authorName);
      result.set(row.seriesId, list);
    }
    return result;
  }

  private async fetchCoverBookIds(seriesIds: number[], libraryIds: number[], contentFilters?: ContentFilterRules): Promise<Map<number, number[]>> {
    if (seriesIds.length === 0) return new Map();

    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({
        seriesId: bookSeriesMemberships.seriesId,
        bookId: books.id,
        seriesIndex: bookSeriesMemberships.seriesIndex,
      })
      .from(books)
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(
        and(
          inArray(bookSeriesMemberships.seriesId, seriesIds),
          this.buildLibraryFilter(libraryIds),
          ...filterClauses,
          isNotNull(bookMetadata.coverSource),
        ),
      )
      .orderBy(bookSeriesMemberships.seriesId, ...seriesReadingOrderBy(bookSeriesMemberships, bookMetadata.publishedDate, 'ASC'), asc(books.addedAt));

    const result = new Map<number, number[]>();
    for (const row of rows) {
      if (row.seriesId == null) continue;
      const list = result.get(row.seriesId) ?? [];
      if (list.length < 9) {
        list.push(row.bookId);
      }
      result.set(row.seriesId, list);
    }
    return result;
  }

  private buildCompletionHaving(
    status: string | undefined,
    bookCountExpr: SQL<number>,
    readCountExpr: SQL<number>,
    hasGapsExpr: SQL<boolean>,
  ): SQL | undefined {
    if (!status) return undefined;

    switch (status) {
      case 'not_started':
        return sql`${readCountExpr} = 0`;
      case 'in_progress':
        return sql`${readCountExpr} > 0 AND ${readCountExpr} < ${bookCountExpr}`;
      case 'complete':
        return sql`${readCountExpr} = ${bookCountExpr}`;
      case 'has_gaps':
        return sql`${hasGapsExpr}`;
      default:
        return undefined;
    }
  }

  /**
   * Every book of the listed series in one pass, ordered the way the series reads. The ladder,
   * the shelf covers' order, the up-next volume and the gap list are all derived from this, so
   * it is fetched once per page rather than once per row.
   */
  private async fetchSeriesMembers(
    seriesIds: number[],
    libraryIds: number[],
    userId: number,
    contentFilters?: ContentFilterRules,
  ): Promise<Map<number, { rows: SeriesMemberRow[]; truncated: boolean; libraryNames: string[] }>> {
    if (seriesIds.length === 0) return new Map();

    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const orderInWindow = sql.join(
      [...seriesReadingOrderBy(bookSeriesMemberships, bookMetadata.publishedDate, 'ASC'), sql`${books.addedAt} ASC`, sql`${books.id} ASC`],
      sql`, `,
    );

    const ranked = this.db
      .select({
        seriesId: bookSeriesMemberships.seriesId,
        bookId: books.id,
        seriesIndex: bookSeriesMemberships.seriesIndex,
        unit: bookSeriesMemberships.seriesUnit,
        volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
        title: bookMetadata.title,
        status: userBookStatus.status,
        libraryName: libraries.name,
        rank: sql<number>`row_number() over (partition by ${bookSeriesMemberships.seriesId} order by ${orderInWindow})`.as('rank'),
      })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .leftJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(and(inArray(bookSeriesMemberships.seriesId, seriesIds), this.buildLibraryFilter(libraryIds), ...filterClauses))
      .as('ranked_members');

    const rows = await this.db
      .select()
      .from(ranked)
      .where(sql`${ranked.rank} <= ${SERIES_MEMBER_SCAN_LIMIT + 1}`)
      .orderBy(ranked.seriesId, ranked.rank);

    const result = new Map<number, { rows: SeriesMemberRow[]; truncated: boolean; libraryNames: string[] }>();
    for (const row of rows) {
      if (row.seriesId == null) continue;
      let entry = result.get(row.seriesId);
      if (!entry) {
        entry = { rows: [], truncated: false, libraryNames: [] };
        result.set(row.seriesId, entry);
      }
      if (entry.rows.length >= SERIES_MEMBER_SCAN_LIMIT) {
        entry.truncated = true;
        continue;
      }
      entry.rows.push({
        bookId: row.bookId,
        seriesIndex: row.seriesIndex,
        unit: row.unit ?? null,
        volumeIndex: row.volumeIndex ?? null,
        title: row.title,
        status: row.status,
      });
      if (row.libraryName && !entry.libraryNames.includes(row.libraryName)) entry.libraryNames.push(row.libraryName);
    }
    for (const entry of result.values()) entry.libraryNames.sort((a, b) => a.localeCompare(b));
    return result;
  }

  /**
   * The book each series continues with. This is the one rule for "next" in a series:
   *
   * 1. Find the furthest book, in series order, the user has read or is reading.
   * 2. If that book is in progress, it is next. Otherwise the first book after it that is not
   *    read is next.
   * 3. If everything after it is read, fall back to the first unread book anywhere in the
   *    series, so a skipped chapter is still offered.
   * 4. A series nobody has started continues with its first book.
   *
   * A stale "reading" mark on an early chapter therefore does not pull the user back once they
   * have read past it. It runs over every member in SQL rather than the capped ladder scan, so a
   * series of thousands of chapters still gets a pointer, and it orders exactly like the
   * series-order listing so the detail page can jump to it.
   */
  private async fetchNextMembers(
    seriesIds: number[],
    libraryIds: number[],
    userId: number,
    contentFilters?: ContentFilterRules,
  ): Promise<Map<number, SeriesNextMemberRow>> {
    if (seriesIds.length === 0) return new Map();

    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const orderInSeries = sql.join(
      [...seriesReadingOrderBy(bookSeriesMemberships, bookMetadata.publishedDate, 'ASC'), sql`${books.id} ASC`],
      sql`, `,
    );

    const ranked = this.db
      .select({
        seriesId: bookSeriesMemberships.seriesId,
        bookId: books.id,
        seriesIndex: bookSeriesMemberships.seriesIndex,
        unit: bookSeriesMemberships.seriesUnit,
        volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
        title: bookMetadata.title,
        status: userBookStatus.status,
        position: sql<number>`row_number() over (partition by ${bookSeriesMemberships.seriesId} order by ${orderInSeries})`.as('position'),
      })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(and(inArray(bookSeriesMemberships.seriesId, seriesIds), this.buildLibraryFilter(libraryIds), ...filterClauses))
      .as('next_ranked');

    const anchored = this.db
      .select({
        seriesId: ranked.seriesId,
        bookId: ranked.bookId,
        seriesIndex: ranked.seriesIndex,
        unit: ranked.unit,
        volumeIndex: ranked.volumeIndex,
        title: ranked.title,
        status: ranked.status,
        position: ranked.position,
        furthest: sql<
          number | null
        >`max(CASE WHEN ${ranked.status} IN ('read', 'reading') THEN ${ranked.position} END) over (partition by ${ranked.seriesId})`.as('furthest'),
      })
      .from(ranked)
      .as('next_anchored');

    const rows = await this.db
      .selectDistinctOn([anchored.seriesId], {
        seriesId: anchored.seriesId,
        bookId: anchored.bookId,
        seriesIndex: anchored.seriesIndex,
        unit: anchored.unit,
        volumeIndex: anchored.volumeIndex,
        title: anchored.title,
        status: anchored.status,
      })
      .from(anchored)
      .where(sql`${anchored.status} IS DISTINCT FROM 'read'`)
      .orderBy(
        anchored.seriesId,
        sql`CASE WHEN ${anchored.furthest} IS NULL OR ${anchored.position} >= ${anchored.furthest} THEN 0 ELSE 1 END`,
        anchored.position,
      );

    const result = new Map<number, SeriesNextMemberRow>();
    for (const row of rows) {
      if (row.seriesId == null) continue;
      result.set(row.seriesId, {
        bookId: row.bookId,
        seriesIndex: row.seriesIndex,
        unit: row.unit,
        volumeIndex: row.volumeIndex,
        title: row.title,
        status: row.status,
      });
    }
    return result;
  }

  private buildSortExpression(
    sort: SeriesListSort,
    order: SortDirection,
    nameExpr: SQL<string>,
    bookCountExpr: SQL<number>,
    lastAddedExpr: SQL<string | null>,
    readProgressExpr: SQL<number>,
    query?: string,
  ): SQL[] {
    const dir = order === 'asc' ? asc : desc;
    // A magazine and a book series can share a name, and a page must not repeat one and miss the other.
    const tiebreaker = [asc(nameExpr), asc(bookSeries.id)];

    switch (sort) {
      case 'relevance': {
        if (!query) return tiebreaker;
        const authorScore = sql`COALESCE(max((
          SELECT max(${seriesSearchScore(authors.name, query, 800, 680, 520, 340)})
          FROM ${bookAuthors}
          INNER JOIN ${authors} ON ${authors.id} = ${bookAuthors.authorId}
          WHERE ${bookAuthors.bookId} = ${books.id}
        )), 0)`;
        const score = sql`GREATEST(${seriesSearchScore(bookSeries.name, query, 1000, 820, 620, 400)}, ${authorScore})`;
        return [dir(score), ...tiebreaker];
      }
      case 'bookCount':
        return [dir(bookCountExpr), ...tiebreaker];
      case 'lastAddedAt':
        return [dir(lastAddedExpr), ...tiebreaker];
      case 'readProgress':
        return [dir(readProgressExpr), ...tiebreaker];
      case 'latestIssue':
        return [sql`max(${bookSeriesMemberships.seriesOrderDate}) ${sql.raw(order === 'asc' ? 'ASC' : 'DESC')} NULLS LAST`, ...tiebreaker];
      case 'name':
      default:
        return [dir(nameExpr), asc(bookSeries.id)];
    }
  }

  private buildBookSortExpression(sort: SeriesBookSort, order: SortDirection, kind: SeriesKind): SQL[] {
    const dir = order === 'asc' ? asc : desc;
    const direction = order === 'asc' ? 'ASC' : 'DESC';
    const m = bookSeriesMemberships;

    switch (sort) {
      case 'title':
        return [dir(bookMetadata.title), asc(books.id)];
      case 'addedAt':
        return [dir(books.addedAt), asc(books.id)];
      case 'publishedDate':
        return [
          ...(kind === 'periodical' ? issueDateOrderBy(m.seriesOrderDate, direction, true) : [bookPublicationDateOrderBy(direction)]),
          ...sameDateIssueOrderBy(m, books.id, direction),
          asc(books.id),
        ];
      case 'seriesIndex':
      default:
        return [
          ...(kind === 'periodical' ? magazineIssueOrderBy(m, direction) : seriesReadingOrderBy(m, bookMetadata.publishedDate, direction)),
          ...(order === 'asc' ? [] : [sql`CASE WHEN ${m.seriesOrderDate} IS NOT NULL THEN ${books.id} END DESC`]),
          asc(books.id),
        ];
    }
  }
}

/** One-based place of a book in a listing with this order. */
function anchorPosition(orderBy: SQL[]): SQL<number> {
  return sql<number>`row_number() OVER (ORDER BY ${sql.join(orderBy, sql`, `)})`;
}

/** Rows after (`date`, `id`) among books sharing one series label, in ascending series order. */
function followsByPublishedDateThenId(date: string | null, id: number): SQL {
  const published = bookMetadata.publishedDate;
  if (date === null) return and(isNull(published), gt(books.id, id))!;
  return or(gt(published, date), isNull(published), and(eq(published, date), gt(books.id, id)))!;
}

function seriesSearchScore(
  value: typeof authors.name | typeof bookSeries.name,
  query: string,
  exact: number,
  prefix: number,
  contains: number,
  fuzzy: number,
): SQL {
  const normalizedValue = sql`lower(public.bookorbit_unaccent(COALESCE(${value}, '')))`;
  const normalizedQuery = sql`lower(public.bookorbit_unaccent(${query}))`;
  return sql`CASE
    WHEN ${normalizedValue} = ${normalizedQuery} THEN ${exact}
    WHEN ${normalizedValue} LIKE ${normalizedQuery} || '%' THEN ${prefix}
    WHEN ${normalizedValue} LIKE '%' || ${normalizedQuery} || '%' THEN ${contains}
    ELSE similarity(${normalizedValue}, ${normalizedQuery}) * ${fuzzy}
  END`;
}
