import { sql, type Database, type Migration } from '@pexis/data';

// Portable SQL: the same table on SQLite, D1, Postgres and MySQL.
export const migrations: Migration[] = [
  { id: 'trial-001', sql: 'CREATE TABLE trial_notes (body VARCHAR(200) NOT NULL, at BIGINT NOT NULL)' },
];

export interface Note {
  body: string;
  at: number;
}

export async function addNote(db: Database, body: string): Promise<void> {
  await db.run(sql`INSERT INTO trial_notes (body, at) VALUES (${body}, ${Date.now()})`);
}

export async function latestNotes(db: Database, limit = 10): Promise<Note[]> {
  const rows = await db.all<{ body: string; at: number | string }>(sql`SELECT body, at FROM trial_notes ORDER BY at DESC LIMIT ${limit}`);
  return rows.map((r) => ({ body: r.body, at: Number(r.at) }));
}
