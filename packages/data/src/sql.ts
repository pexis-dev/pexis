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

/** A value a query can bind: text, numbers, booleans (stored as 1 or 0), null and bytes. Dates are written as ISO text. */
export type SqlValue = string | number | bigint | boolean | null | Uint8Array;

/** Which SQL a database speaks: its placeholders and identifier quotes. */
export type Dialect = 'sqlite' | 'postgres' | 'mysql';

/** A query from sql``: its text and bound parameters, kept apart. */
export interface Sql {
  /** Marks a query made with sql``; JSON and plain strings never have it, so they cannot pass as queries. */
  readonly [SQL]: true;
  /** The text between values: one more piece than there are params. */
  readonly parts: readonly string[];
  /** The bound values, in order. */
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

/**
 * The query text for one database: its placeholder style and identifier quotes.
 *
 * @category plugins
 * @param query A query from sql``.
 * @param dialect The database's dialect.
 */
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

/**
 * A query with bound parameters. Nested sql`` fragments are spliced in safely.
 * `sql.id(name)` quotes a table or column name, `sql.list(values)` makes a
 * comma-separated list, and `sql.raw(text)` is trusted SQL for migrations.
 *
 * @param strings The query's literal parts.
 * @param values The values, bound as parameters, never written into the text.
 * @example
 * ```ts
 * const dish = await ctx.db.get(sql`SELECT * FROM dishes WHERE slug = ${params.dish}`);
 * ```
 */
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
