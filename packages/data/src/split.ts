// Splits trusted SQL (a migration) into single statements, for drivers that
// can only run one statement at a time atomically (Cloudflare D1's batch).
// Semicolons inside strings, quoted names, comments and CREATE TRIGGER ...
// BEGIN ... END bodies do not end a statement.

export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let depth = 0; // BEGIN ... END nesting inside a trigger body
  let i = 0;
  const word = (at: number): string => /^[A-Za-z_]+/.exec(sql.slice(at))?.[0]?.toUpperCase() ?? '';
  const boundary = (at: number): boolean => at === 0 || !/[A-Za-z0-9_]/.test(sql[at - 1]!);

  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      current += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      current += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === close) {
          // A doubled quote is an escaped quote, not the end.
          if (close !== ']' && sql[j + 1] === close) {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      current += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (boundary(i)) {
      const w = word(i);
      if (w === 'BEGIN' && /\bTRIGGER\b/i.test(current)) depth += 1;
      else if (w === 'END' && depth > 0) depth -= 1;
      if (w) {
        current += sql.slice(i, i + w.length);
        i += w.length;
        continue;
      }
    }
    if (ch === ';' && depth === 0) {
      if (current.trim()) statements.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  if (current.trim()) statements.push(current.trim());
  // A statement made only of comments is not a statement.
  return statements.filter((s) => s.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').trim() !== '');
}
