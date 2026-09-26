import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const SCENARIO_TIMEOUT_MS = 60_000;

interface SeededBook {
  bookId: number;
  fileIdsByFormat: Map<string, number>;
}

let inoSequence = 900_000;

async function seedBook(
  ctx: AuthorizationMatrixE2EContext,
  library: CreatedLibrary,
  seriesId: number,
  options: {
    title: string;
    seriesIndex: string | null;
    formats: string[];
    status?: 'present' | 'missing';
    primaryFormat?: string;
    publishedDate?: string;
  },
): Promise<SeededBook> {
  const slug = `${options.title.toLowerCase().replaceAll(' ', '-')}-${randomUUID()}`;

  const [book] = await ctx.db
    .insert(schema.books)
    .values({
      libraryId: library.libraryId,
      libraryFolderId: library.libraryFolderId,
      folderPath: `${library.folderPath}/${slug}`,
      status: options.status ?? 'present',
    })
    .returning({ id: schema.books.id });

  const bookId = book!.id;

  await ctx.db.insert(schema.bookMetadata).values({ bookId, title: options.title, publishedDate: options.publishedDate });

  const fileIdsByFormat = new Map<string, number>();
  for (const format of options.formats) {
    inoSequence += 1;
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId,
        libraryFolderId: library.libraryFolderId,
        absolutePath: `${library.folderPath}/${slug}/${slug}.${format}`,
        relPath: `${slug}/${slug}.${format}`,
        ino: BigInt(inoSequence),
        sizeBytes: 2048,
        format,
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    fileIdsByFormat.set(format, file!.id);
  }

  const primaryFormat = options.primaryFormat ?? options.formats[0];
  const primaryFileId = primaryFormat ? fileIdsByFormat.get(primaryFormat) : undefined;
  if (primaryFileId) {
    await ctx.db.update(schema.books).set({ primaryFileId }).where(eq(schema.books.id, bookId));
  }

  await ctx.db.insert(schema.bookSeriesMemberships).values({ bookId, seriesId, seriesIndex: options.seriesIndex });

  return { bookId, fileIdsByFormat };
}

describe('Series next readable book (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let reader!: TestUserSession;
  let seriesId!: number;
  let otherSeriesId!: number;

  let issue1!: SeededBook;
  let issue2Epub!: SeededBook;
  let issue9!: SeededBook;
  let issue10!: SeededBook;
  let unnumbered!: SeededBook;

  async function requestNext(bookId: number, options: { formatGroup?: string; series?: number; token?: string; includeDjvu?: boolean } = {}) {
    const params = new URLSearchParams();
    if (options.formatGroup) params.set('formatGroup', options.formatGroup);
    if (options.includeDjvu) params.set('includeDjvu', 'true');
    const query = params.size > 0 ? `?${params}` : '';
    return ctx.app.inject({
      method: 'GET',
      url: `/api/v1/series/${options.series ?? seriesId}/books/${bookId}/next${query}`,
      headers: authHeader(options.token ?? reader.accessToken),
    });
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();

    const library = await createLibraryWithFolder(ctx, { name: `series-next-${randomUUID()}` });
    const hiddenLibrary = await createLibraryWithFolder(ctx, { name: `series-next-hidden-${randomUUID()}` });
    reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);

    const [series] = await ctx.db
      .insert(schema.bookSeries)
      .values({ name: 'Orbit Patrol', normalizedName: `orbit patrol ${randomUUID()}` })
      .returning({ id: schema.bookSeries.id });
    seriesId = series!.id;

    const [otherSeries] = await ctx.db
      .insert(schema.bookSeries)
      .values({ name: 'Unrelated Run', normalizedName: `unrelated run ${randomUUID()}` })
      .returning({ id: schema.bookSeries.id });
    otherSeriesId = otherSeries!.id;

    issue1 = await seedBook(ctx, library, seriesId, { title: 'Issue 1', seriesIndex: '1', formats: ['cbz'] });
    issue2Epub = await seedBook(ctx, library, seriesId, { title: 'Issue 2', seriesIndex: '2', formats: ['epub'] });
    await seedBook(ctx, library, seriesId, { title: 'Issue 3', seriesIndex: '3', formats: ['cbz'], status: 'missing' });
    issue9 = await seedBook(ctx, library, seriesId, { title: 'Issue 9', seriesIndex: '9', formats: ['cbz'] });
    issue10 = await seedBook(ctx, library, seriesId, { title: 'Issue 10', seriesIndex: '10', formats: ['cbz', 'cbr'], primaryFormat: 'cbr' });
    unnumbered = await seedBook(ctx, library, seriesId, { title: 'Annual', seriesIndex: null, formats: ['cbz'] });

    await seedBook(ctx, hiddenLibrary, seriesId, { title: 'Issue 11', seriesIndex: '11', formats: ['cbz'] });
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('skips books with no file the same reader can open and books whose files are missing', async () => {
    const response = await requestNext(issue1.bookId, { formatGroup: 'cbx' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      next: {
        bookId: issue9.bookId,
        fileId: issue9.fileIdsByFormat.get('cbz'),
        format: 'cbz',
        title: 'Issue 9',
        seriesIndex: '9',
        seriesUnit: null,
        seriesVolumeIndex: null,
      },
    });
  });

  it('orders issues numerically and hands back the primary file of the next book', async () => {
    const response = await requestNext(issue9.bookId, { formatGroup: 'cbx' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      next: {
        bookId: issue10.bookId,
        fileId: issue10.fileIdsByFormat.get('cbr'),
        format: 'cbr',
        title: 'Issue 10',
        seriesIndex: '10',
        seriesUnit: null,
        seriesVolumeIndex: null,
      },
    });
  });

  it('places unnumbered books after every numbered one', async () => {
    const response = await requestNext(issue10.bookId, { formatGroup: 'cbx' });

    expect(response.json()).toMatchObject({
      next: expect.objectContaining({ bookId: unnumbered.bookId, seriesIndex: null }),
    });
  });

  it('returns no next book at the end of the series, including books in libraries the user cannot see', async () => {
    const response = await requestNext(unnumbered.bookId, { formatGroup: 'cbx' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ next: null, unreadAfter: 0 });
  });

  it('follows the requested reader format group rather than the current book format', async () => {
    const response = await requestNext(issue1.bookId, { formatGroup: 'epub' });

    expect(response.json()).toMatchObject({
      next: expect.objectContaining({ bookId: issue2Epub.bookId, fileId: issue2Epub.fileIdsByFormat.get('epub'), format: 'epub' }),
    });
  });

  it('offers a DjVu continuation only to a caller that opts in, so released iOS builds never receive one', async () => {
    const library = await createLibraryWithFolder(ctx, { name: `series-next-djvu-${randomUUID()}` });
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);
    const [scanned] = await ctx.db
      .insert(schema.bookSeries)
      .values({ name: 'Scanned Run', normalizedName: `scanned run ${randomUUID()}` })
      .returning({ id: schema.bookSeries.id });
    const first = await seedBook(ctx, library, scanned!.id, { title: 'Scan 1', seriesIndex: '1', formats: ['cbz'] });
    const djvu = await seedBook(ctx, library, scanned!.id, { title: 'Scan 2', seriesIndex: '2', formats: ['djvu'] });
    const third = await seedBook(ctx, library, scanned!.id, { title: 'Scan 3', seriesIndex: '3', formats: ['cbz'] });

    const released = await requestNext(first.bookId, { formatGroup: 'cbx', series: scanned!.id });
    const anyFormat = await requestNext(first.bookId, { series: scanned!.id });
    const web = await requestNext(first.bookId, { formatGroup: 'cbx', series: scanned!.id, includeDjvu: true });

    expect(released.json()).toEqual({ next: expect.objectContaining({ bookId: third.bookId, format: 'cbz' }), unreadAfter: 2 });
    expect(anyFormat.json()).toEqual({ next: expect.objectContaining({ bookId: third.bookId, format: 'cbz' }), unreadAfter: 2 });
    expect(web.json()).toEqual({
      next: expect.objectContaining({ bookId: djvu.bookId, fileId: djvu.fileIdsByFormat.get('djvu'), format: 'djvu' }),
      unreadAfter: 2,
    });
  });

  it('returns no next book when the book is not in the requested series', async () => {
    const response = await requestNext(issue1.bookId, { formatGroup: 'cbx', series: otherSeriesId });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ next: null, unreadAfter: 0 });
  });

  it('rejects an unknown format group', async () => {
    const response = await requestNext(issue1.bookId, { formatGroup: 'comics' });

    expect(response.statusCode).toBe(400);
  });

  it('requires authentication', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/series/${seriesId}/books/${issue1.bookId}/next`,
    });

    expect(response.statusCode).toBe(401);
  });

  it('does not leak a series book from a library the user cannot access', async () => {
    const outsider = await createUserAndLogin(ctx);

    const response = await requestNext(issue1.bookId, { formatGroup: 'cbx', token: outsider.accessToken });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ next: null });
  });
});

describe('Series reading order for unnumbered and duplicate chapters (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let reader!: TestUserSession;
  let seriesId!: number;

  let prologue!: SeededBook;
  let dupEarly!: SeededBook;
  let dupLate!: SeededBook;
  let book2Chapter1!: SeededBook;
  let book6Chapter1!: SeededBook;
  let undated!: SeededBook;

  async function requestNext(bookId: number) {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/series/${seriesId}/books/${bookId}/next?formatGroup=epub`,
      headers: authHeader(reader.accessToken),
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as { next: { bookId: number } | null }).next?.bookId ?? null;
  }

  async function listSeries(query: string) {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/series/${seriesId}/books?${query}`,
      headers: authHeader(reader.accessToken),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as { items: { id: number }[]; page: number; seriesInfo: { next: { bookId: number } | null } };
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();

    const library = await createLibraryWithFolder(ctx, { name: `series-release-order-${randomUUID()}` });
    reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);

    const [series] = await ctx.db
      .insert(schema.bookSeries)
      .values({ name: 'Backfilled Serial', normalizedName: `backfilled serial ${randomUUID()}` })
      .returning({ id: schema.bookSeries.id });
    seriesId = series!.id;

    // Seeded in import order, which deliberately disagrees with release order.
    undated = await seedBook(ctx, library, seriesId, { title: 'Side Story', seriesIndex: null, formats: ['epub'] });
    book6Chapter1 = await seedBook(ctx, library, seriesId, {
      title: 'Book 6 - Chapter 1',
      seriesIndex: null,
      formats: ['epub'],
      publishedDate: '2024-06-01',
    });
    dupLate = await seedBook(ctx, library, seriesId, { title: 'Interlude B', seriesIndex: '5', formats: ['epub'], publishedDate: '2024-03-01' });
    book2Chapter1 = await seedBook(ctx, library, seriesId, {
      title: 'Book 2 - Chapter 1',
      seriesIndex: null,
      formats: ['epub'],
      publishedDate: '2023-01-10',
    });
    dupEarly = await seedBook(ctx, library, seriesId, { title: 'Interlude A', seriesIndex: '5', formats: ['epub'], publishedDate: '2024-01-01' });
    prologue = await seedBook(ctx, library, seriesId, { title: 'Prologue', seriesIndex: '1', formats: ['epub'], publishedDate: '2025-01-01' });
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('lists shared and missing indexes by release date, undated chapters last', async () => {
    const page = await listSeries('sort=seriesIndex&order=asc&size=50');

    expect(page.items.map((item) => item.id)).toEqual([
      prologue.bookId,
      dupEarly.bookId,
      dupLate.bookId,
      book2Chapter1.bookId,
      book6Chapter1.bookId,
      undated.bookId,
    ]);
    expect(page.seriesInfo.next?.bookId).toBe(prologue.bookId);
  });

  it('reverses release dates with the listing but keeps undated chapters last', async () => {
    const page = await listSeries('sort=seriesIndex&order=desc&size=50');

    expect(page.items.map((item) => item.id)).toEqual([
      dupLate.bookId,
      dupEarly.bookId,
      prologue.bookId,
      book6Chapter1.bookId,
      book2Chapter1.bookId,
      undated.bookId,
    ]);
  });

  it('opens the anchored page that holds a chapter placed by its release date', async () => {
    expect((await listSeries(`sort=seriesIndex&order=asc&size=2&anchorBookId=${book6Chapter1.bookId}`)).page).toBe(2);
    expect((await listSeries(`sort=seriesIndex&order=asc&size=1&anchorBookId=${dupLate.bookId}`)).page).toBe(2);
    expect((await listSeries(`sort=seriesIndex&order=desc&size=1&anchorBookId=${book2Chapter1.bookId}`)).page).toBe(4);
    expect((await listSeries(`sort=seriesIndex&order=desc&size=1&anchorBookId=${undated.bookId}`)).page).toBe(5);
  });

  it('walks next chapter in the same release order as the listing', async () => {
    const walked: number[] = [prologue.bookId];
    let current: number | null = prologue.bookId;
    while (current !== null && walked.length < 10) {
      current = await requestNext(current);
      if (current !== null) walked.push(current);
    }

    expect(walked).toEqual([prologue.bookId, dupEarly.bookId, dupLate.bookId, book2Chapter1.bookId, book6Chapter1.bookId, undated.bookId]);
  });
});
