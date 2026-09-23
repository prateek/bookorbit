import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';

import * as schema from '../../db/schema';
import { DashboardRepository, groupRecentlyAddedRows } from './dashboard.repository';
import { audiobookProgress, bookFiles, books, readingProgress, userBookStatus } from '../../db/schema';

function makeLimitChain<T>(rows: T) {
  const chain: Record<string, vi.Mock> = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    leftJoin: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    offset: vi.fn(),
  };
  chain.from.mockReturnValue(chain);
  chain.innerJoin.mockReturnValue(chain);
  chain.leftJoin.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  chain.orderBy.mockReturnValue(chain);
  chain.limit.mockResolvedValue(rows);
  return chain;
}

function makeBoundsChain(minId: number | null, maxId: number | null) {
  const chain = {
    from: vi.fn(),
    where: vi.fn(),
  };
  chain.from.mockReturnValue(chain);
  chain.where.mockResolvedValue([{ minId, maxId }]);
  return chain;
}

function collectValues(value: unknown, seen = new WeakSet<object>()): unknown[] {
  if (value === null || typeof value !== 'object') return [value];
  if (seen.has(value)) return [];
  seen.add(value);

  const values: unknown[] = [];
  if ('value' in value) values.push((value as { value: unknown }).value);
  for (const key of Object.getOwnPropertyNames(value)) {
    values.push(...collectValues((value as Record<string, unknown>)[key], seen));
  }
  return values;
}

function compileSql(value: unknown): string {
  return new PgDialect()
    .sqlToQuery(value as SQL)
    .sql.replaceAll(/\s+/g, ' ')
    .trim();
}

describe('DashboardRepository', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('returns empty results without querying when no libraries are accessible', async () => {
    const db = { select: vi.fn(), execute: vi.fn() };
    const repo = new DashboardRepository(db as never);

    await expect(repo.findRecentlyAddedBookIds([], 1, 20)).resolves.toEqual([]);
    await expect(repo.findContinueReadingBookIds([], 1, 20)).resolves.toEqual([]);
    await expect(repo.findContinueListeningBookIds([], 1, 20)).resolves.toEqual([]);
    await expect(repo.findWantToReadBookIds([], 1, 20)).resolves.toEqual([]);
    await expect(repo.findUpNextInSeriesBookIds([], 1, 20)).resolves.toEqual([]);
    await expect(repo.findRandomBookIds([], 1, 20)).resolves.toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('maps recently added rows to id list', async () => {
    const listChain = makeLimitChain([{ id: 5 }, { id: 2 }]);
    const db = { select: vi.fn().mockReturnValue(listChain) };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findRecentlyAddedBookIds([10], 3, 2);

    expect(result).toEqual([5, 2]);
    expect(listChain.limit).toHaveBeenCalledWith(2);
    const where = compileSql(listChain.where.mock.calls[0]?.[0]);
    expect(where).toContain('not exists ( select 1 from "user_unfollowed_series"');
    expect(collectValues(listChain.where.mock.calls[0]?.[0])).toContain(3);
  });

  it('groups recently added rows by series and orders each group by series index', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
    const groups = groupRecentlyAddedRows(
      [
        { id: 30, seriesId: 4, seriesIndex: '12', addedAt: at(9) },
        { id: 29, seriesId: 4, seriesIndex: '10', addedAt: at(8) },
        { id: 12, seriesId: null, seriesIndex: null, addedAt: at(7) },
        { id: 28, seriesId: 4, seriesIndex: '11', addedAt: at(6) },
        { id: 40, seriesId: 5, seriesIndex: '2', addedAt: at(5) },
        { id: 30, seriesId: 4, seriesIndex: '12', addedAt: at(9) },
        { id: 41, seriesId: 6, seriesIndex: '1', addedAt: at(4) },
      ],
      3,
    );

    expect(groups).toEqual([
      { bookId: 29, seriesId: 4, magazineName: null, bookIds: [29, 28, 30], bookCount: 3, lastBookId: 30, latestAddedAt: at(9) },
      { bookId: 12, seriesId: null, magazineName: null, bookIds: [12], bookCount: 1, lastBookId: 12, latestAddedAt: at(7) },
      { bookId: 40, seriesId: 5, magazineName: null, bookIds: [40], bookCount: 1, lastBookId: 40, latestAddedAt: at(5) },
    ]);
  });

  it('gives a magazine an entry per arrival when stacked, led by its latest issue, and per issue otherwise', () => {
    const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour));
    const issue = (id: number, hour: number) => ({ id, seriesId: 4, seriesIndex: String(id), addedAt: at(hour), magazineName: 'Wired' });
    const rows = [issue(9, 100), { id: 8, seriesId: null, seriesIndex: null, addedAt: at(99) }, issue(7, 98), issue(3, 20)];
    const entries = (stackIssues: boolean) => groupRecentlyAddedRows(rows, 10, stackIssues).map(({ bookId, bookCount }) => [bookId, bookCount]);

    expect(entries(true)).toEqual([
      [9, 2],
      [8, 1],
      [3, 1],
    ]);
    expect(entries(false)).toEqual([
      [9, 1],
      [8, 1],
      [7, 1],
      [3, 1],
    ]);
  });

  it('reads on past a full shelf while the scan ends among stacked issues, and keeps earlier arrivals', async () => {
    const row = (id: number, seriesId: number | null, day: number, magazineName: string | null) => ({
      id,
      seriesId,
      seriesIndex: null,
      addedAt: new Date(Date.UTC(2026, 0, day)),
      addedAtKey: `2026-01-${day} 00:00:00+00`,
      magazineName,
    });
    const firstChain = makeLimitChain([row(900, null, 21, null), ...Array.from({ length: 99 }, (_, index) => row(800 - index, 4, 20, 'Wired'))]);
    const secondChain = makeLimitChain([row(700, 4, 20, 'Wired'), row(600, 4, 10, 'Wired')]);
    const db = { select: vi.fn().mockReturnValueOnce(firstChain).mockReturnValueOnce(secondChain), execute: vi.fn() };
    const repo = new DashboardRepository(db as never);

    const groups = await repo.findRecentlyAddedGroups([10], 3, 2, undefined, true);

    expect(groups.map(({ bookId, bookCount }) => [bookId, bookCount])).toEqual([
      [900, 1],
      [800, 100],
    ]);
    expect(compileSql(secondChain.where.mock.calls[0]?.[0])).not.toContain('not in');
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('pages past a series that fills the first recently added page', async () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: 1000 - index,
      seriesId: 4,
      seriesIndex: String(900 - index),
      addedAt: at(59),
      addedAtKey: '2026-01-01 00:59:00.123456+00',
    }));
    const secondPage = [{ id: 7, seriesId: null, seriesIndex: null, addedAt: at(1), addedAtKey: '2026-01-01 00:01:00+00' }];
    const firstChain = makeLimitChain(firstPage);
    const secondChain = makeLimitChain(secondPage);
    const db = {
      select: vi.fn().mockReturnValueOnce(firstChain).mockReturnValueOnce(secondChain),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new DashboardRepository(db as never);

    const groups = await repo.findRecentlyAddedGroups([10], 3, 2);
    const secondWhere = compileSql(secondChain.where.mock.calls[0]?.[0]);

    expect(groups.map((group) => [group.bookId, group.bookIds.length])).toEqual([
      [901, 100],
      [7, 1],
    ]);
    expect(firstChain.limit).toHaveBeenCalledWith(100);
    expect(secondWhere).toContain('::timestamptz');
    expect(secondWhere).toContain('not in');
    expect(compileSql(firstChain.where.mock.calls[0]?.[0])).toContain('"user_unfollowed_series"."series_id" = "book_metadata"."series_id"');
    expect(collectValues(secondChain.where.mock.calls[0]?.[0])).toEqual(expect.arrayContaining(['2026-01-01 00:59:00.123456+00', 4]));
  });

  // A series' drop is every entry added since the earlier of its oldest scanned entry and one day
  // before its newest entry. A 600-chapter import scanned 200 rows deep must still read "600 new"
  // and open at chapter 1, not at the oldest of the scanned 200 (chapter 401).
  it('counts a large series drop past the scanned pages and opens it at its first chapter in reading order', async () => {
    const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, second));
    const scanned = Array.from({ length: 200 }, (_, index) => ({
      id: 5600 - index,
      seriesId: 4,
      seriesIndex: String(600 - index),
      addedAt: at(59),
      addedAtKey: index === 0 ? '2026-01-01 12:00:59.900000+00' : '2026-01-01 12:00:59.100000+00',
    }));
    const firstChain = makeLimitChain(scanned);
    const secondChain = makeLimitChain([{ id: 7, seriesId: null, seriesIndex: null, addedAt: at(1), addedAtKey: '2026-01-01 12:00:01+00' }]);
    const db = {
      select: vi.fn().mockReturnValueOnce(firstChain).mockReturnValueOnce(secondChain),
      execute: vi.fn().mockResolvedValue({ rows: [{ seriesId: 4, bookCount: 600, firstBookId: 5001, lastBookId: 5600 }] }),
    };
    const repo = new DashboardRepository(db as never);

    const groups = await repo.findRecentlyAddedGroups([10], 3, 20);

    expect(groups.map(({ bookId, seriesId, bookCount, lastBookId }) => ({ bookId, seriesId, bookCount, lastBookId }))).toEqual([
      { bookId: 5001, seriesId: 4, bookCount: 600, lastBookId: 5600 },
      { bookId: 7, seriesId: null, bookCount: 1, lastBookId: 7 },
    ]);
    expect(groups[0]?.bookIds).toHaveLength(200);
    expect(db.execute).toHaveBeenCalledTimes(1);
    const summaryQuery = db.execute.mock.calls[0]?.[0];
    const summarySql = compileSql(summaryQuery);
    expect(summarySql).toContain(
      'with drop_windows(series_id, window_start) as ( values ($1::integer, least($2::timestamptz, $3::timestamptz - $4::interval)) )',
    );
    expect(summarySql).toContain('select distinct on ("book_metadata"."series_id")');
    expect(summarySql).toContain('count(*) over (partition by "book_metadata"."series_id")');
    expect(summarySql).toContain('"books"."added_at" >= drop_windows.window_start');
    expect(summarySql).toContain('"book_metadata"."published_date" ASC NULLS LAST');
    expect(summarySql).toContain('"user_unfollowed_series"');
    expect(summarySql).toMatch(/order by "book_metadata"."series_id", \(CASE WHEN "book_metadata"."series_unit" IN/);
    expect(collectValues(summaryQuery)).toEqual(
      expect.arrayContaining([4, '2026-01-01 12:00:59.100000+00', '2026-01-01 12:00:59.900000+00', '24 hours', 10, 3]),
    );
  });

  it('skips the drop summary query when no recently added group belongs to a series', async () => {
    const listChain = makeLimitChain([{ id: 7, seriesId: null, seriesIndex: null, addedAt: new Date(), addedAtKey: '2026-01-01 00:01:00+00' }]);
    const db = { select: vi.fn().mockReturnValue(listChain), execute: vi.fn() };
    const repo = new DashboardRepository(db as never);

    await expect(repo.findRecentlyAddedGroups([10], 3, 20)).resolves.toHaveLength(1);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('maps continue-reading rows to id list and requires a reading or rereading status', async () => {
    const listChain = makeLimitChain([{ id: 40 }, { id: 9 }]);
    const db = { select: vi.fn().mockReturnValue(listChain) };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findContinueReadingBookIds([8], 55, 10);
    const whereArg = listChain.where.mock.calls[0]?.[0];
    const whereSql = compileSql(whereArg);
    const whereValues = collectValues(whereArg);

    expect(result).toEqual([40, 9]);
    expect(listChain.leftJoin).toHaveBeenCalledTimes(2);
    expect(listChain.leftJoin.mock.calls[0]?.[0]).toBe(bookFiles);
    expect(listChain.leftJoin.mock.calls[1]?.[0]).toBe(readingProgress);
    expect(listChain.innerJoin).toHaveBeenCalledTimes(1);
    expect(listChain.innerJoin.mock.calls[0]?.[0]).toBe(userBookStatus);
    expect(listChain.leftJoin.mock.calls.some((call) => call[0] === audiobookProgress)).toBe(false);
    expect(whereSql).toContain('"user_book_status"."status" in');
    expect(whereSql).not.toContain('"user_book_status"."book_id" is null');
    expect(whereValues).toEqual(expect.arrayContaining(['reading', 'rereading']));
    expect(listChain.orderBy).toHaveBeenCalledTimes(1);
    expect(listChain.limit).toHaveBeenCalledWith(10);
  });

  it('counts continue-reading books with the same status gate as the id query', async () => {
    const countChain = { from: vi.fn(), leftJoin: vi.fn(), innerJoin: vi.fn(), where: vi.fn() };
    countChain.from.mockReturnValue(countChain);
    countChain.leftJoin.mockReturnValue(countChain);
    countChain.innerJoin.mockReturnValue(countChain);
    countChain.where.mockResolvedValue([{ value: 3 }]);
    const listChain = makeLimitChain([]);
    const db = { select: vi.fn().mockReturnValueOnce(countChain).mockReturnValueOnce(listChain) };
    const repo = new DashboardRepository(db as never);

    await expect(repo.countContinueReadingBooks([8], 55)).resolves.toBe(3);
    await repo.findContinueReadingBookIds([8], 55, 10);

    expect(countChain.innerJoin.mock.calls[0]?.[0]).toBe(userBookStatus);
    expect(compileSql(countChain.where.mock.calls[0]?.[0])).toBe(compileSql(listChain.where.mock.calls[0]?.[0]));
  });

  describe('continue listening', () => {
    /** A repository over a database with no client: it records the SQL each query compiles to and answers with `rows`. */
    function repositoryAnswering(rows: unknown[]) {
      const db = drizzle.mock({ schema });
      const queries: { sql: string; params: unknown[] }[] = [];
      vi.spyOn((db as unknown as { session: { prepareQuery: (...args: unknown[]) => unknown } }).session, 'prepareQuery').mockImplementation(
        (query: unknown) => {
          const { sql, params } = query as { sql: string; params: unknown[] };
          queries.push({ sql: sql.replaceAll(/\s+/g, ' '), params });
          const prepared = { setToken: () => prepared, execute: () => Promise.resolve(rows) };
          return prepared;
        },
      );
      return { repo: new DashboardRepository(db as never), queries };
    }

    it('lists audiobooks and played read-along narration, newest listening first, without unread or terminal statuses', async () => {
      const { repo, queries } = repositoryAnswering([{ id: 41 }, { id: 10 }]);

      await expect(repo.findContinueListeningBookIds([8], 55, 10)).resolves.toEqual([41, 10]);

      const { sql, params } = queries[0]!;
      expect(sql).toContain('"audiobook_progress"');
      expect(sql).toContain(' union all ');
      expect(sql).toContain('"book_files"."media_overlay_available" = $');
      expect(sql).toContain('lower("book_files"."format") = \'epub\'');
      expect(sql).toContain('"reading_progress"."narration_percentage" > 0 and "reading_progress"."narration_percentage" < 100');
      expect(sql).toContain('group by "books"."id"');
      expect(sql).toContain('order by max("listened_at") desc, "books"."id" desc');
      expect(params).toEqual(expect.arrayContaining([55, 8, 10, 'unread', 'read', 'skimmed', 'abandoned']));
    });

    // Reading moves the narration marker to the page and clears its seconds. Only playing the
    // narration leaves them, so only that counts as listening.
    it('counts narration only when playing it saved the position', async () => {
      const { repo, queries } = repositoryAnswering([{ id: 41 }]);

      await repo.findContinueListeningBookIds([8], 55, 10);

      const narration = queries[0]!.sql.split(' union all ')[1] ?? '';
      expect(narration).toContain('"reading_progress"."position_seconds" is not null');
      expect(narration).toContain('"reading_progress"."narration_updated_at" is not null');
    });

    it('counts each book once when it has an audiobook and narration under way', async () => {
      const { repo, queries } = repositoryAnswering([{ value: 3 }]);

      await expect(repo.countContinueListeningBooks([8], 55)).resolves.toBe(3);

      expect(queries[0]!.sql).toContain('count(distinct "books"."id")');
      expect(queries[0]!.sql).toContain(' union all ');
    });
  });

  it('maps want-to-read rows to id list, joins user status and keeps one edition per work', async () => {
    const marked = { id: sql`id`, updatedAt: sql`updated_at`, workRank: sql`work_rank` };
    const markedChain = { ...makeLimitChain([]), as: vi.fn().mockReturnValue(marked) };
    markedChain.from.mockReturnValue(markedChain);
    markedChain.innerJoin.mockReturnValue(markedChain);
    markedChain.where.mockReturnValue(markedChain);
    const listChain = makeLimitChain([{ id: 77 }, { id: 12 }]);
    const db = { select: vi.fn().mockReturnValueOnce(markedChain).mockReturnValue(listChain) };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findWantToReadBookIds([12], 55, 6);

    expect(result).toEqual([77, 12]);
    expect(markedChain.innerJoin).toHaveBeenCalledTimes(1);
    expect(markedChain.innerJoin.mock.calls[0]?.[0]).toBe(userBookStatus);
    expect(compileSql((db.select.mock.calls[0]?.[0] as { workRank: { sql: SQL } }).workRank.sql)).toContain(
      "partition by coalesce('g' || (SELECT bl.group_id FROM book_links bl",
    );
    expect(compileSql(listChain.where.mock.calls[0]?.[0])).toBe('work_rank = 1');
    expect(listChain.leftJoin).not.toHaveBeenCalled();
    expect(listChain.orderBy).toHaveBeenCalledTimes(1);
    expect(listChain.limit).toHaveBeenCalledWith(6);
  });

  it('returns empty random ids when there are no candidates', async () => {
    const boundsChain = makeBoundsChain(1, 100);
    const listChain = makeLimitChain([]);
    const db = {
      select: vi.fn().mockReturnValueOnce(boundsChain).mockReturnValue(listChain),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findRandomBookIds([5], 7, 20);

    expect(result).toEqual([]);
    expect(db.select).toHaveBeenCalledTimes(3);
    expect(db.execute).toHaveBeenCalledTimes(1);
    expect(listChain.leftJoin).not.toHaveBeenCalled();
    expect(listChain.orderBy).toHaveBeenCalledTimes(2);
    expect(listChain.limit).toHaveBeenCalledTimes(2);
    expect(listChain.limit).toHaveBeenNthCalledWith(1, 20);
    expect(listChain.limit).toHaveBeenNthCalledWith(2, 20);
  });

  it('samples random rows from independent pivots and excludes active or finished read statuses', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const boundsChain = makeBoundsChain(1, 100);
    const subqueryChain = makeLimitChain([]);
    const db = {
      select: vi.fn().mockReturnValueOnce(boundsChain).mockReturnValue(subqueryChain),
      execute: vi.fn().mockResolvedValue({
        rows: [
          { sampleIndex: 0, id: 21 },
          { sampleIndex: 1, id: 3 },
          { sampleIndex: 2, id: 15 },
        ],
      }),
    };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findRandomBookIds([5], 7, 3);
    const query = new PgDialect().sqlToQuery(db.execute.mock.calls[0]?.[0] as SQL);
    const queryText = query.sql.replaceAll(/\s+/g, ' ');

    expect(result).toEqual([21, 3, 15]);
    expect(db.select).toHaveBeenCalledTimes(1);
    expect(db.execute).toHaveBeenCalledTimes(1);
    expect(query.params).toEqual(expect.arrayContaining(['reading', 'rereading', 'on_hold', 'read', 'skimmed', 'abandoned']));
    // The forward and wrap probes each carry the progress, status, magazine and series subqueries, and every
    // one must reach PostgreSQL with its OFFSET 0 or it is flattened into a rescanning anti-join.
    expect(queryText).toMatch(
      /not exists \( select 1 from "reading_progress" where "reading_progress"\."book_file_id" = "books"\."primary_file_id" and .*? offset 0 \)/,
    );
    expect(queryText).toMatch(
      /not exists \( select 1 from "user_book_status" where "user_book_status"\."book_id" = "books"\."id" and .*? offset 0 \)/,
    );
    expect(queryText).toMatch(
      /case when exists \( select 1 from "book_metadata" issue_metadata inner join "book_series" issue_series on issue_series\.id = issue_metadata\.series_id where issue_metadata\.book_id = "books"\."id" and issue_series\.kind = 'periodical' offset 0 \) then false else not exists \( select 1 from "book_metadata" candidate_metadata .*? offset 0 \) end/,
    );
    expect(queryText.match(/offset 0/g)).toHaveLength(10);
    expect(queryText).not.toContain('left join "user_book_status"');
    expect(queryText).toContain('where forward_candidate.id is null');
    expect(queryText).toContain('order by "books"."id" desc');
    expect(queryText).toContain('earlier_metadata.series_index is not distinct from candidate_metadata.series_index');
    expect(queryText).toContain("coalesce(earlier_metadata.published_date, 'infinity'::date)");
    expect(queryText).toContain('inner join "user_unfollowed_series" on "user_unfollowed_series"."series_id" = unfollowed_meta.series_id');
    expect(queryText).toContain('where unfollowed_meta.book_id = "books"."id"');
    expect(collectValues(db.execute.mock.calls[0]?.[0])).toContain(7);
    expect(Math.random).toHaveBeenCalledTimes(9);
  });

  it('bounds each pivot by the next one and lets only the highest wrap', async () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.5).mockReturnValueOnce(0.1).mockReturnValueOnce(0.5);
    const boundsChain = makeBoundsChain(1, 100);
    const subqueryChain = makeLimitChain([]);
    const db = {
      select: vi.fn().mockReturnValueOnce(boundsChain).mockReturnValue(subqueryChain),
      execute: vi.fn().mockResolvedValue({ rows: [{ sampleIndex: 1, id: 12 }] }),
    };
    const repo = new DashboardRepository(db as never);

    await repo.findRandomBookIds([5], 7, 1);
    const query = new PgDialect().sqlToQuery(db.execute.mock.calls[0]?.[0] as SQL);
    const queryText = query.sql.replaceAll(/\s+/g, ' ');

    expect(query.params.slice(0, 12)).toEqual([1, 11, 50, false, 0, 51, 50, false, 2, 51, 2147483647, true]);
    expect(queryText).toContain('"books"."id" >= p.pivot_id and "books"."id" <= p.last_id');
    expect(queryText).toContain('where forward_candidate.id is null and p.wraps and');
  });

  it('only offers a series at its first present volume in the library', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const boundsChain = makeBoundsChain(1, 100);
    const subqueryChain = makeLimitChain([]);
    const db = {
      select: vi.fn().mockReturnValueOnce(boundsChain).mockReturnValue(subqueryChain),
      execute: vi.fn().mockResolvedValue({ rows: [{ sampleIndex: 0, id: 4 }] }),
    };
    const repo = new DashboardRepository(db as never);

    await repo.findRandomBookIds([5], 7, 1);
    const queryText = compileSql(db.execute.mock.calls[0]?.[0]);

    expect(queryText).toContain('not exists ( select 1 from "book_metadata" candidate_metadata');
    expect(queryText).toContain('inner join "book_metadata" earlier_metadata on earlier_metadata.series_id = candidate_metadata.series_id');
    expect(queryText).toContain('split_part(earlier_metadata.series_index::text');
    expect(queryText).toContain('where candidate_metadata.book_id = "books"."id"');
    expect(queryText).toContain('earlier_book.library_id = "books"."library_id"');
    expect(queryText).toContain("earlier_book.status = 'present' offset 0 )");
  });

  it('caps distributed candidate probes for large limits', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const boundsChain = makeBoundsChain(1, 1000);
    const subqueryChain = makeLimitChain([]);
    const db = {
      select: vi.fn().mockReturnValueOnce(boundsChain).mockReturnValue(subqueryChain),
      execute: vi.fn().mockResolvedValue({
        rows: Array.from({ length: 50 }, (_, index) => ({ sampleIndex: index, id: index + 1 })),
      }),
    };
    const repo = new DashboardRepository(db as never);

    await expect(repo.findRandomBookIds([5], 7, 50)).resolves.toHaveLength(50);

    expect(Math.random).toHaveBeenCalledTimes(60);
  });

  it('fills a sparse distributed sample from the nearest lower ids', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const boundsChain = makeBoundsChain(1, 100);
    const afterPivot = makeLimitChain([]);
    const beforePivot = makeLimitChain([{ id: 9 }, { id: 2 }]);
    const db = {
      select: vi.fn().mockReturnValueOnce(boundsChain).mockReturnValueOnce(afterPivot).mockReturnValueOnce(beforePivot),
      execute: vi.fn().mockResolvedValue({
        rows: [
          { sampleIndex: 0, id: 100 },
          { sampleIndex: 1, id: 100 },
          { sampleIndex: 2, id: 100 },
        ],
      }),
    };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findRandomBookIds([5], 7, 3);

    expect(result).toEqual([100, 9, 2]);
    expect(afterPivot.limit).toHaveBeenCalledWith(2);
    expect(beforePivot.limit).toHaveBeenCalledWith(2);
    expect(collectValues(afterPivot.orderBy.mock.calls[0]?.[0])).toContain(' asc');
    expect(collectValues(beforePivot.orderBy.mock.calls[0]?.[0])).toContain(' desc');
    expect(beforePivot.orderBy.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ queryChunks: expect.arrayContaining([books.id]) }));
  });

  it('returns empty random ids and does not query when limit is zero', async () => {
    const db = { select: vi.fn() };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findRandomBookIds([3, 4], 99, 0);

    expect(result).toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('maps up-next-in-series rows to id list', async () => {
    const db = {
      select: vi.fn(),
      execute: vi.fn().mockResolvedValue({ rows: [{ id: 17 }, { id: 4 }] }),
    };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findUpNextInSeriesBookIds([9], 55, 10);

    expect(result).toEqual([17, 4]);
    expect(db.execute).toHaveBeenCalledTimes(1);
    const query = new PgDialect().sqlToQuery(db.execute.mock.calls[0]?.[0] as SQL);
    expect(query.sql.replaceAll(/\s+/g, ' ')).toContain(
      'not exists ( select 1 from "user_unfollowed_series" where "user_unfollowed_series"."user_id" = $',
    );
    expect(query.params).toContain(55);
  });

  it('offers only up-next volumes with no read status, unread or want to read, gated after the series window', async () => {
    const db = {
      select: vi.fn(),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new DashboardRepository(db as never);

    await repo.findUpNextInSeriesBookIds([9], 55, 10);
    const query = compileSql(db.execute.mock.calls[0]?.[0]);
    const gate = 'and os.work_unstarted';

    expect(query).toContain('"user_book_status"."status" as read_status');
    expect(query).toContain(
      "bool_and(ssb.read_status is null or ssb.read_status in ('unread', 'want_to_read')) over (partition by ssb.work_key) as work_unstarted",
    );
    expect(query.indexOf(gate)).toBeGreaterThan(query.indexOf('from ordered_series os'));
    expect(query.split(gate)).toHaveLength(2);
  });

  it('judges up-next volumes by their whole work and offers one edition per work', async () => {
    const db = {
      select: vi.fn(),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new DashboardRepository(db as never);

    await repo.findUpNextInSeriesBookIds([9], 55, 10);
    const query = compileSql(db.execute.mock.calls[0]?.[0]);

    expect(query).toContain('bool_or(ssb.is_completed) over (partition by ssb.work_key) as work_completed');
    expect(query).toContain('lag(ssb.work_completed) over');
    expect(query).toContain('and os.work_progress = 0');
    expect(query).toContain('select distinct on (nc.work_key) nc.id');
  });

  it('returns empty up-next-in-series ids and does not query when limit is zero', async () => {
    const db = {
      select: vi.fn(),
      execute: vi.fn(),
    };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findUpNextInSeriesBookIds([9], 55, 0);

    expect(result).toEqual([]);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('returns empty up-next-in-series ids when query returns no rows', async () => {
    const db = {
      select: vi.fn(),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new DashboardRepository(db as never);

    const result = await repo.findUpNextInSeriesBookIds([2], 101, 20);

    expect(result).toEqual([]);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });
});
