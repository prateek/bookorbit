import { drizzle } from 'drizzle-orm/pg-proxy';

import * as schema from '../../db/schema';
import { ScannerRepository } from './scanner.repository';

type RepositoryDb = ConstructorParameters<typeof ScannerRepository>[0];

function repositoryRecordingSql(fileHash: string) {
  const statements: string[] = [];
  const db = drizzle(
    (statement) => {
      statements.push(statement);
      const isFileLookup = statement.startsWith('select') && statement.includes('for update');
      return Promise.resolve({ rows: isFileLookup ? [[fileHash, 1, '2026-09-01T00:00:00Z', '/books/a.epub', 1]] : [] });
    },
    { schema },
  );
  Object.assign(db, { transaction: (run: (tx: typeof db) => unknown) => run(db) });
  return { repo: new ScannerRepository(db as unknown as RepositoryDb), statements };
}

describe('ScannerRepository.updateBookFile', () => {
  it('keeps when the reader last read a file whose bytes a scan found replaced', async () => {
    const { repo, statements } = repositoryRecordingSql('old');

    await repo.updateBookFile(3, { fileHash: 'new' });

    const cleared = statements.find((statement) => statement.startsWith('update "reading_progress"'));
    expect(cleared).toContain('"cfi" = $');
    expect(cleared).toContain('"last_read_at" = "reading_progress"."last_read_at"');
    expect(cleared).toContain('"updated_at" = "reading_progress"."updated_at"');
  });
});
