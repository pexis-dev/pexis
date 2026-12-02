// Injection-safe SQL. Values in a sql`` template always become bound
// parameters, never text in the query. Table and column names, which cannot be
// parameters, go through sql.id(), which only accepts plain identifiers.
//
// A query keeps the text between its values, and its identifiers marked, so
// each database's driver can write it the way that database expects:
// "?" or "$1" for values, "name" or `name` for identifiers.

const SQL = Symbol.for('pexis.sql');
// Marks an identifier inside query text until a driver quotes it. It cannot
// appear in a template's own text (checked), so it never collides.
const ID = '\u0001';

export type SqlValue = string | number | bigint | boolean | null | Uint8Array;

export type Dialect = 'sqlite' | 'postgres' | 'mysql';

export interface Sql {
  readonly [SQL]: true;
  /** The text between values: one more piece than there are params. */
  readonly parts: readonly string[];
  readonly params: SqlValue[];
  /** The query with "?" placeholders and "double-quoted" identifiers, as SQLite reads it. */
  readonly text: string;
}

function isSql(v: unknown): v is Sql {
  return typeof v === 'object' && v !== null && SQL in v;
}

function make(parts: string[], params: SqlValue[]): Sql {
  return {
    [SQL]: true,
    parts,
    params,
    get text() {
      return render(this, 'sqlite');
    },
  };
}

const MARKED_ID = new RegExp(`${ID}([A-Za-z0-9_]+)${ID}`, 'g');

/** The query text for one database: its placeholder style and identifier quotes. */
export function render(query: Pick<Sql, 'parts'>, dialect: Dialect): string {
  const quote = dialect === 'mysql' ? '`' : '"';
  return query.parts
    .map((part, i) => (i === 0 ? '' : dialect === 'postgres' ? `$${i}` : '?') + part.replace(MARKED_ID, `${quote}$1${quote}`))
    .join('');
}

function toParam(value: unknown): SqlValue {
  if (value === undefined) throw new Error('sql``: undefined is not a value. Use null.');
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || value instanceof Uint8Array) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  throw new Error(`sql\`\`: cannot use a ${typeof value} as a value. Store objects as JSON text with JSON.stringify.`);
}

function checkText(text: string): string {
  if (text.includes(ID)) throw new Error('sql``: query text cannot contain the character U+0001.');
  return text;
}

/** A query with bound parameters: sql`SELECT * FROM dishes WHERE slug = ${slug}`. Nested sql`` fragments are spliced in safely. */
export function sql(strings: TemplateStringsArray, ...values: unknown[]): Sql {
  const parts = [checkText(strings[0] ?? '')];
  const params: SqlValue[] = [];
  const append = (text: string): void => {
    parts[parts.length - 1] += text;
  };
  values.forEach((value, i) => {
    if (isSql(value)) {
      // Splice a fragment: its first piece joins ours, the rest follow its values.
      append(value.parts[0]!);
      value.parts.slice(1).forEach((part, j) => {
        params.push(value.params[j]!);
        parts.push(part);
      });
    } else {
      params.push(toParam(value));
      parts.push('');
    }
    append(checkText(strings[i + 1] ?? ''));
  });
  return make(parts, params);
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** A table or column name. Only plain identifiers are accepted, and they are quoted. */
sql.id = (name: string): Sql => {
  if (!IDENTIFIER.test(name)) throw new Error(`sql.id: "${name}" is not a plain identifier (letters, digits and underscores).`);
  return make([`${ID}${name}${ID}`], []);
};

/** A comma-separated list of values: sql`... WHERE id IN (${sql.list(ids)})`. */
sql.list = (values: readonly unknown[]): Sql => {
  if (values.length === 0) throw new Error('sql.list: needs at least one value.');
  return make(['', ...values.slice(1).map(() => ', '), ''], values.map(toParam));
};

/** Trusted SQL text, for migrations written by you. Never pass user input. */
sql.raw = (text: string): Sql => make([checkText(text)], []);

export { isSql };
