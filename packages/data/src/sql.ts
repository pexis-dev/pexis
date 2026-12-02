// Injection-safe SQL. Values in a sql`` template always become bound
// parameters, never text in the query. Table and column names, which cannot be
// parameters, go through sql.id(), which only accepts plain identifiers.

const SQL = Symbol.for('pexis.sql');

export type SqlValue = string | number | bigint | boolean | null | Uint8Array;

export interface Sql {
  readonly [SQL]: true;
  readonly text: string;
  readonly params: SqlValue[];
}

function isSql(v: unknown): v is Sql {
  return typeof v === 'object' && v !== null && SQL in v;
}

function make(text: string, params: SqlValue[]): Sql {
  return { [SQL]: true, text, params };
}

function toParam(value: unknown): SqlValue {
  if (value === undefined) throw new Error('sql``: undefined is not a value. Use null.');
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || value instanceof Uint8Array) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  throw new Error(`sql\`\`: cannot use a ${typeof value} as a value. Store objects as JSON text with JSON.stringify.`);
}

/** A query with bound parameters: sql`SELECT * FROM dishes WHERE slug = ${slug}`. Nested sql`` fragments are spliced in safely. */
export function sql(strings: TemplateStringsArray, ...values: unknown[]): Sql {
  let text = strings[0] ?? '';
  const params: SqlValue[] = [];
  values.forEach((value, i) => {
    if (isSql(value)) {
      text += value.text;
      params.push(...value.params);
    } else {
      text += '?';
      params.push(toParam(value));
    }
    text += strings[i + 1] ?? '';
  });
  return make(text, params);
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** A table or column name. Only plain identifiers are accepted, and they are quoted. */
sql.id = (name: string): Sql => {
  if (!IDENTIFIER.test(name)) throw new Error(`sql.id: "${name}" is not a plain identifier (letters, digits and underscores).`);
  return make(`"${name}"`, []);
};

/** A comma-separated list of values: sql`... WHERE id IN (${sql.list(ids)})`. */
sql.list = (values: readonly unknown[]): Sql => {
  if (values.length === 0) throw new Error('sql.list: needs at least one value.');
  return make(values.map(() => '?').join(', '), values.map(toParam));
};

/** Trusted SQL text, for migrations written by you. Never pass user input. */
sql.raw = (text: string): Sql => make(text, []);

export { isSql };
