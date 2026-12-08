<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/cli

The `pexis` command: new, dev, build, check, routes and translate.

```bash
npm install --save-dev @pexis/cli
```

```bash
npx @pexis/cli new my-site   # a starter that passes every check; in a terminal, asks which coding assistant you use (or pass --agent claude|gemini|none)
npx pexis dev             # runs the site; saving a file rebuilds, restarts and reloads the page
npx pexis check           # every check on every page; exits 1 on errors
npx pexis build           # production build (--target bun or cloudflare)
npx pexis routes          # the pages and actions found in pages/, actions/ and controllers/
npx pexis ci              # a CI workflow that type-checks, tests, runs pexis check, builds and audits (GitHub, GitLab, Bitbucket, Azure, CircleCI, Jenkins or Travis)
npx pexis infra           # a Dockerfile and the infrastructure to run it (Terraform, CDK, Pulumi, CloudFormation, SAM or Bicep; EC2, Lambda, Cloud Run, Azure or Workers)
```

`npx pexis <command> --help` prints a command's options and runs nothing. An option a command does not take, such as a misspelled `--minfy`, stops it with a short message and exit code 2, rather than being ignored.

Pages are files in `pages/` (the file name is the URL) and actions are files in `actions/` (named like the action). An optional `pexis.config.ts`, with `files()` and `controllers()` from `@pexis/cli/config`, lets areas of an app keep them elsewhere, and `module()` gives a team its own folder with pages, actions and migrations (experimental). Compiles with esbuild.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/cli
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
