// The part of Bun's built-in bun:sqlite module this package uses, so it
// type-checks without Bun's own type package.
declare module 'bun:sqlite' {
  type Value = string | number | bigint | boolean | null | Uint8Array;
  interface Statement {
    all(...params: Value[]): unknown[];
    run(...params: Value[]): { changes: number; lastInsertRowid: number | bigint };
  }
  export class Database {
    constructor(filename: string);
    query(sql: string): Statement;
    exec(sql: string): void;
    close(): void;
  }
}
