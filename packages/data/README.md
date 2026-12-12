<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/data

The Pexis data layer: SQLite next to the renderer, or Postgres, MySQL, libSQL or Cloudflare D1; injection-safe queries, migrations and `ctx.db`.

```bash
npm install @pexis/data
```

```ts
import { data, sql } from '@pexis/data';
import { connect } from '@pexis/data/connect';

// file:data.db (SQLite, built into Node and Bun), postgres://, mysql:// or libsql://.
const db = await connect(process.env.DATABASE_URL ?? 'file:data.db');
createApp({ plugins: [data({ db, migrations: [{ id: '001-bookings', sql: 'CREATE TABLE bookings (id INTEGER PRIMARY KEY, name TEXT NOT NULL)' }] })] });

// In load() or run(): every ${value} is a bound parameter.
await ctx.db.run(sql`INSERT INTO bookings (name) VALUES (${input.name})`);
```

Migrations run once each, in order, before the first request, even when several servers start together: on Postgres and MySQL they take turns, and on SQLite, libSQL and D1 a second attempt rolls back. While a deploy rolls out, old and new code share the database, so change tables in steps the old code survives: add, switch, then remove ([the guide](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md#data) shows how).

No ORM and no query builder beyond `sql`; your own queries can use any library instead (Drizzle, Prisma, Kysely), since actions are plain TypeScript. Install only your database's client (`pg`, `mysql2` or `@libsql/client`); SQLite needs nothing. Shared stores for several servers: `sessionStore(db)`, `rateLimitStore(db)`, `approvalStore(db)`, `usageStore(db)`, `auditStore(db)` for the admin's log of staff changes, `oauthStore(db)` for `@pexis/auth/server` grants, `answerStore(db)` for kept model answers, and `undoStore(db)` for agent writes a person can undo, `jobStore(db)` for background jobs, and `webhookStore(db)` for webhook events already handled (all experimental).

DynamoDB, experimental: `dynamoStores({ table })` from `@pexis/data/dynamodb` keeps sessions, rate limits, approvals, undo records, jobs, webhook events, model usage and kept answers in one Amazon DynamoDB table, so an app on AWS Lambda needs no SQL database for them. Install `@aws-sdk/client-dynamodb`; [the guide](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md#shared-state-in-dynamodb) has the table's Terraform and the role's permissions. Accounts, sign-in grants and the audit log stay in SQL.

Live regions across servers, experimental: `postgresRelay({ url })` from `@pexis/data/postgres` carries pushed live regions' changes between server processes through Postgres's LISTEN and NOTIFY (`live([orders], { relay: postgresRelay({ url }) })`), so a change made on one server reaches pages connected to every other. Nothing is stored. Its URL must reach Postgres directly or through a pooler in session mode.

Search, experimental: `searchIndex(db, { name, embedder? })` finds by words on every database (BM25), and by meaning too when given an embedder from `@pexis/ai`, fusing the two and falling back to words when the model is unavailable. Vectors are compared in the server, which suits indexes up to tens of thousands of documents.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/data
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
