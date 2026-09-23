import 'reflect-metadata';

import { PATH_METADATA } from '@nestjs/common/constants';

import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { FORBIDDEN_PERMISSION_KEY } from '../../common/decorators/forbid-permission.decorator';
import { SeriesController } from './series.controller';
import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';

function makeUser(overrides?: Partial<RequestUser>): RequestUser {
  return {
    id: 11,
    username: 'series-reader',
    name: 'Series Reader',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    ...overrides,

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function makeController() {
  const seriesService = {
    findAll: vi.fn(),
    findBooks: vi.fn(),
    findNextBook: vi.fn(),
    countByKind: vi.fn(),
    markRead: vi.fn(),
    setFollowing: vi.fn(),
  };
  const magazineService = {
    findYears: vi.fn(),
    findIssueDates: vi.fn(),
    updateIssueDates: vi.fn(),
  };

  const controller = new SeriesController(seriesService as any, magazineService as any);
  return { controller, seriesService, magazineService };
}

describe('SeriesController', () => {
  it('findAll delegates to service', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const dto = { page: 0, size: 50 };
    const expected = { items: [], total: 0, page: 0, size: 50 };
    seriesService.findAll.mockResolvedValue(expected);

    const result = await controller.findAll(user, dto as any);

    expect(seriesService.findAll).toHaveBeenCalledWith(user, dto);
    expect(result).toBe(expected);
  });

  it('findBooks delegates to service with numeric series id', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const dto = { page: 0, size: 50 };
    const expected = {
      items: [],
      total: 0,
      page: 0,
      size: 50,
      seriesInfo: { id: 42, name: 'Harry Potter', bookCount: 0, readCount: 0, authors: [], possibleGaps: [] },
    };
    seriesService.findBooks.mockResolvedValue(expected);

    const result = await controller.findBooks(user, 42, dto as any);

    expect(seriesService.findBooks).toHaveBeenCalledWith(user, 42, dto);
    expect(result).toBe(expected);
  });
  it('findNextBook delegates to service with numeric series and book ids', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const dto = { formatGroup: 'cbx' as const };
    const expected = { next: { bookId: 91, fileId: 501, format: 'cbz', title: 'Issue 10', seriesIndex: '10' } };
    seriesService.findNextBook.mockResolvedValue(expected);

    const result = await controller.findNextBook(user, 42, 90, dto);

    expect(seriesService.findNextBook).toHaveBeenCalledWith(user, 42, 90, dto);
    expect(result).toBe(expected);
  });

  it('countByKind delegates to service', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const expected = { books: 3, periodicals: 1 };
    seriesService.countByKind.mockResolvedValue(expected);

    expect(await controller.countByKind(user)).toBe(expected);
    expect(seriesService.countByKind).toHaveBeenCalledWith(user);
  });

  it('names the counts route before the ones that take a series id', () => {
    const paths = Object.getOwnPropertyNames(SeriesController.prototype)
      .map((name) => Reflect.getMetadata(PATH_METADATA, SeriesController.prototype[name as keyof SeriesController]) as string | undefined)
      .filter((path) => path !== undefined);

    expect(paths).toContain('counts');
    expect(paths.indexOf('counts')).toBeLessThan(paths.findIndex((path) => path.startsWith(':seriesId')));
  });

  it.each(['findYears', 'findIssueDates', 'updateIssueDates'] as const)(
    '%s hands the user, the series and the request to the magazine service',
    async (method) => {
      const { controller, magazineService } = makeController();
      const user = makeUser();
      const dto = {};
      const expected = {};
      magazineService[method].mockResolvedValue(expected);

      expect(await controller[method](user, 42, dto)).toBe(expected);
      expect(magazineService[method]).toHaveBeenCalledWith(user, 42, dto);
    },
  );

  it('asks for the right to edit metadata to see or set the dates of issues, and for nothing to read the rest', () => {
    const permissions = Object.fromEntries(
      (['findIssueDates', 'updateIssueDates', 'findAll', 'countByKind', 'findYears', 'findBooks', 'findNextBook'] as const).map((method) => [
        method,
        Reflect.getMetadata(PERMISSION_KEY, SeriesController.prototype[method]) as unknown,
      ]),
    );

    expect(permissions).toEqual({
      findIssueDates: Permission.LibraryEditMetadata,
      updateIssueDates: Permission.LibraryEditMetadata,
      findAll: undefined,
      countByKind: undefined,
      findYears: undefined,
      findBooks: undefined,
      findNextBook: undefined,
    });
  });

  it('markRead delegates to service and is closed to demo-restricted accounts', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    seriesService.markRead.mockResolvedValue({ updated: 12 });

    const result = await controller.markRead(user, 42, { upToIndex: '12' });

    expect(seriesService.markRead).toHaveBeenCalledWith(user, 42, { upToIndex: '12' });
    expect(result).toEqual({ updated: 12 });
    expect(Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, SeriesController.prototype.markRead)).toMatchObject({
      permission: Permission.DemoRestricted,
    });
  });

  it("follow and unfollow set the current user's follow state for the series", async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    seriesService.setFollowing.mockImplementation((_user, seriesId: number, following: boolean) => Promise.resolve({ seriesId, following }));

    await expect(controller.follow(user, 42)).resolves.toEqual({ seriesId: 42, following: true });
    await expect(controller.unfollow(user, 42)).resolves.toEqual({ seriesId: 42, following: false });
    expect(seriesService.setFollowing.mock.calls).toEqual([
      [user, 42, true],
      [user, 42, false],
    ]);
  });
});
