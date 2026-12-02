# @pexis/admin

Pexis admin: checks, actions, recent activity and plugin panels, read-only and behind a password.

```bash
npm install @pexis/admin
```

```ts
import { admin } from '@pexis/admin';
createApp({ plugins: [admin({ password: process.env.PEXIS_ADMIN_PASSWORD })] });
```

At `/pexis/admin`. Opt-in only, never part of the `pexis` bundle. Read-only and script-free; the password must be at least 12 characters and come from the environment. An address is locked out for 15 minutes after 10 wrong passwords. Activity shows field names only, never values.

## More

- The guide for building with Pexis: [`AGENTS.md` in the `pexis` package](https://github.com/pexis-dev/pexis/blob/main/packages/pexis/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI. Not published to npm yet.
