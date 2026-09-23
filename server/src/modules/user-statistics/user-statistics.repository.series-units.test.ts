import { drizzle } from 'drizzle-orm/node-postgres';

import * as schema from '../../db/schema';
import { UserStatisticsRepository } from './user-statistics.repository';

describe('UserStatisticsRepository finished books by series unit', () => {
  it('counts and dates the My Reading goal by book units, so a serial counts once from its first completion', async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn().mockImplementation((config: { text: string }) => {
        queries.push(config.text);
        return Promise.resolve({ rows: config.text.includes('offset') ? [['2026-04-01']] : [[2]] });
      }),
    };
    const repo = new UserStatisticsRepository(drizzle({ client: client as never, schema }) as never);

    await expect(repo.getFinishedInPeriod(5, [2], '2026-01-01', '2026-12-31', 2)).resolves.toEqual({
      finishedCount: 2,
      goalReachedOn: '2026-04-01',
    });

    const unit =
      `case when "libraries"."count_series_as_one_book" and "book_metadata"."series_id" is not null ` +
      `then 's' || "book_metadata"."series_id" else ("reading_attempts"."id")::text end`;
    const [count, goal] = queries;
    expect(count).toContain(`count(distinct ${unit})`);
    expect(goal).toContain(`group by ${unit}`);
    expect(goal).toContain('select min("reading_attempts"."ended_on")');
  });
});
