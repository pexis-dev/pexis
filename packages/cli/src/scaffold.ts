// `pexis new`: a small, working starter app that passes every check.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

// Every Pexis package ships at one version, so a new app asks for the version of the
// command that created it. A number written here would go stale at the next release
// The path works from both src/ and dist/, one folder below package.json.
const cliVersion: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const files = (name: string): Record<string, string> => ({
  'package.json': `${JSON.stringify(
    {
      name,
      private: true,
      type: 'module',
      scripts: {
        dev: 'pexis dev',
        build: 'pexis build',
        check: 'pexis check',
        start: 'NODE_ENV=production node .pexis/build/server.js',
        // Writes pexis.gen.ts after npm install, so editors see the page and action lists.
        prepare: 'pexis routes',
      },
      // The core, the Node server and the plugins app.tsx adds, each its own package.
      dependencies: Object.fromEntries(['@pexis/core', '@pexis/markdown', '@pexis/node', '@pexis/openapi', '@pexis/site-files'].map((name) => [name, `^${cliVersion}`])),
      // The dev toolbar is added by pexis dev, so a production install leaves it out.
      devDependencies: { '@pexis/cli': `^${cliVersion}`, '@pexis/devtools': `^${cliVersion}`, '@types/node': '^26.6.11', typescript: '^7.0.2' },
      // npm 11 skips dependencies' install scripts unless allowScripts names them, and warns.
      // esbuild (through @pexis/cli) is the only one; its binary runs on every build anyway,
      // so its postinstall check adds no trust. By name, not version, so an upgrade does not warn again.
      allowScripts: { esbuild: true },
    },
    null,
    2,
  )}\n`,
  'tsconfig.json': `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2023',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        jsx: 'react-jsx',
        jsxImportSource: '@pexis/core',
        lib: ['ES2023', 'DOM'],
        types: ['node', '@pexis/cli/raw'],
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['**/*.ts', '**/*.tsx'],
      exclude: ['node_modules', '.pexis'],
    },
    null,
    2,
  )}\n`,
  // pexis.gen.ts is rewritten by every pexis command, so it is never committed:
  // adding a page or an action changes only that page's or action's file.
  '.gitignore': 'node_modules/\n.pexis/\npexis.gen.ts\n.env\n.env.local\n',
  'app.tsx': `import { createApp, globalCss } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { openapi } from '@pexis/openapi';
import { siteFiles } from '@pexis/site-files';
// Every file in pages/ and actions/, found for you. Nothing to add here for a new one.
import { actions, pages } from './pexis.gen.js';
import { site } from './layouts/site.js';

const base = globalCss\`
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; }
  main { max-width: 40rem; margin: 0 auto; padding: 1rem 1.25rem 3rem; }
\`;

export default createApp({
  // Your public address. Used for canonical links, the sitemap and the checks.
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  layout: site,
  styles: [base],
  pages,
  actions,
  plugins: [
    markdown(),
    openapi(),
    siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } }),
  ],
});
`,
  'actions/say_hello.ts': `import { defineAction, field } from '@pexis/core';
import { greeting } from '../lib/greeting.js';

// Each file in actions/ is one action, named like the file. It becomes the
// form on the page, a tool AI agents can call, and the endpoint
// /actions/say_hello. A read like this is safe to repeat, so it is a GET form.
export default defineAction({
  name: 'say_hello',
  title: 'Say hello',
  description: 'Greets someone by name. Returns the greeting.',
  risk: 'read',
  input: { name: field.text({ label: 'Your name', min: 1, max: 80, autocomplete: 'given-name' }) },
  run: (input) => ({ message: greeting(input.name) }),
});
`,
  'lib/greeting.ts': `// lib/ holds logic and data that work without a page: actions and pages both use it.
export function greeting(name: string): string {
  return \`Hello, \${name.trim()}!\`;
}
`,
  'components/callout.tsx': `import { css, type Child } from '@pexis/core';

// A component: a plain function of props that returns markup. No hooks, no state.
const box = css\`
  border-left: 4px solid #1b3a5c;
  padding: 0.25rem 1rem;
  margin: 1.5rem 0;
  h2 { margin-top: 0.5rem; }
\`;

export function Callout({ title, children }: { title: string; children?: Child }) {
  return (
    <section class={box}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
`,
  'layouts/site.tsx': `import { css, defineLayout } from '@pexis/core';

// The page shell every page shares. Layouts use components and lib/, never pages or actions.
const links = [{ href: '/', label: 'Home' }];

const nav = css\`
  display: flex;
  gap: 1rem;
  padding: 1rem 1.25rem;
  a[aria-current='page'] { font-weight: 600; }
\`;

export const site = defineLayout(({ children, ctx }) => (
  <>
    <header>
      <nav class={nav} aria-label="Main">
        {links.map((link) => (
          <a href={link.href} aria-current={ctx.url.pathname === link.href ? 'page' : undefined}>
            {link.label}
          </a>
        ))}
      </nav>
    </header>
    <main>{children}</main>
  </>
));
`,
  'pages/index.tsx': `import { ActionForm, css, definePage } from '@pexis/core';
import sayHello from '../actions/say_hello.js';
import { Callout } from '../components/callout.js';

const intro = css\`
  font-size: 1.125rem;
  color: #444;
\`;

export default definePage({
  head: {
    title: 'Welcome',
    description: 'A new site built with Pexis: one definition for people, search engines and AI agents.',
    // Tells search engines and AI assistants what this is. Change it to describe your site.
    structuredData: { '@type': 'WebSite', name: 'My Pexis site' },
  },
  render: () => (
    <>
      <h1>Welcome</h1>
      <p class={intro}>
        This page was made with Pexis. Edit pages/index.tsx and save; pexis dev rebuilds, restarts the server and reloads this page.
      </p>
      <p>
        Every page here gets its title, description, canonical link and a Markdown version for AI readers without extra work.
      </p>
      <Callout title="An action">
        <p>This form is actions/say_hello.ts. AI agents see the same action as a tool.</p>
        <ActionForm action={sayHello} />
      </Callout>
    </>
  ),
});
`,
});

// Instructions for coding agents. AGENTS.md is the shared standard most of
// them read; it stays short and points at the full guide that ships with the
// installed pexis version, so it never goes out of date.
const AGENTS = `# Agent instructions

This is a website built with Pexis. Before writing code, read the guide for the installed version:
node_modules/@pexis/core/AGENTS.md. It explains pages, actions, plugins and the rules below.

## Commands

- \`npm run dev\`: runs the site at http://localhost:3000; saving a file reloads the page
- \`npm run check\`: checks every page for search engines, AI agents and accessibility; must pass
- \`npm run build\`: production build

## Rules that matter most

- Pages are files in pages/; the file name is the URL.
- Actions are files in actions/, one per file, named after the action (actions/book_table.ts).
- pexis.gen.ts is generated from those folders; never edit or commit it.
- Every change to data goes through an action with permission or public: true.
- Pages must work without JavaScript. No React hooks or client state.
- Render anything written by users inside <Untrusted>.
- Never use alert(), confirm() or prompt().
- Secrets come from environment variables.
- When npm run check reports an error, fix the page; do not turn the rule off.
`;

/** Coding assistants that need a file of their own to read AGENTS.md. Others read it directly. */
export const AGENT_TOOLS = {
  // Claude Code reads CLAUDE.md, which can import other files.
  claude: { name: 'Claude Code', files: { 'CLAUDE.md': '@AGENTS.md\n' } },
  // Gemini CLI reads GEMINI.md unless its settings name other context files.
  gemini: { name: 'Gemini CLI', files: { '.gemini/settings.json': `${JSON.stringify({ context: { fileName: ['AGENTS.md', 'GEMINI.md'] } }, null, 2)}\n` } },
} as const;

export type AgentTool = keyof typeof AGENT_TOOLS;

/**
 * Writes a starter app into a new or empty folder: app.tsx, a page, a layout,
 * a component, an action, lib/, package.json, tsconfig.json, .gitignore and
 * an AGENTS.md for coding assistants. What `pexis new` runs. Throws when the
 * folder is not empty.
 *
 * @category plugins
 * @param dir The folder to write into. Its name, made lowercase with hyphens, is the package name.
 * @param options Which coding assistant's file to add. Default: none.
 * @returns The files written, relative to dir.
 */
export function scaffold(
  dir: string,
  options: {
    /**
     * A coding assistant that needs its own file to read AGENTS.md: "claude"
     * adds CLAUDE.md, "gemini" adds .gemini/settings.json. Null or left out
     * adds neither.
     */
    agent?: AgentTool | null;
  } = {},
): string[] {
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    throw new Error(`${dir} is not empty. Choose a new folder.`);
  }
  const name = basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pexis-site';
  const written: string[] = [];
  const extra = options.agent ? AGENT_TOOLS[options.agent].files : {};
  for (const [file, content] of Object.entries({ ...files(name), 'AGENTS.md': AGENTS, ...extra })) {
    const full = join(dir, file);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
    written.push(file);
  }
  return written;
}

/**
 * The package manager that ran this command, from npm_config_user_agent
 * ("pnpm/9.1.0 npm/? node/v24..."), so a new app installs the way its author
 * already works. npm when it cannot tell.
 */
export function packageManager(userAgent: string | undefined): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  const name = (userAgent ?? '').split('/')[0];
  return name === 'pnpm' || name === 'yarn' || name === 'bun' ? name : 'npm';
}

/** The command that runs a package script with that package manager. */
export function runScript(manager: 'npm' | 'pnpm' | 'yarn' | 'bun', script: string): string {
  return manager === 'npm' ? `npm run ${script}` : `${manager} ${script}`;
}
