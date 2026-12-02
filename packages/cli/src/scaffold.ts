// `pexis new`: a small, working starter app that passes every check.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const files = (name: string): Record<string, string> => ({
  'package.json': `${JSON.stringify(
    {
      name,
      private: true,
      type: 'module',
      scripts: { dev: 'pexis dev', build: 'pexis build', check: 'pexis check', start: 'NODE_ENV=production node .pexis/build/server.js' },
      dependencies: {
        pexis: '0.0.0',
      },
      devDependencies: { '@pexis/cli': '0.0.0', '@types/node': '^26.6.11', typescript: '^7.0.2' },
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
        jsxImportSource: 'pexis',
        lib: ['ES2023', 'DOM'],
        types: ['node'],
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['**/*.ts', '**/*.tsx'],
      exclude: ['node_modules', '.pexis'],
    },
    null,
    2,
  )}\n`,
  '.gitignore': 'node_modules/\n.pexis/\n.env\n',
  'app.tsx': `import { createApp, defineLayout, globalCss } from 'pexis';
import { devtools, markdown, openapi, siteFiles } from 'pexis/plugins';
import pages from './pages.gen.js';

const base = globalCss\`
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; }
  main { max-width: 40rem; margin: 0 auto; padding: 1rem 1.25rem 3rem; }
\`;

const layout = defineLayout(({ children }) => <main>{children}</main>);

export default createApp({
  // Your public address. Used for canonical links, the sitemap and the checks.
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  layout,
  styles: [base],
  pages,
  plugins: [
    markdown(),
    openapi(),
    siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } }),
    // The dev toolbar: on in pexis dev, off in production builds.
    devtools(),
  ],
});
`,
  'pages/index.tsx': `import { css, definePage } from 'pexis';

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
node_modules/pexis/AGENTS.md. It explains pages, actions, plugins and the rules below.

## Commands

- \`npm run dev\`: runs the site at http://localhost:3000; saving a file reloads the page
- \`npm run check\`: checks every page for search engines, AI agents and accessibility; must pass
- \`npm run build\`: production build

## Rules that matter most

- Pages are files in pages/; the file name is the URL. Never edit pages.gen.ts.
- Every change to data goes through an action (defineAction) with permission or public: true.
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

export function scaffold(dir: string, options: { agent?: AgentTool | null } = {}): string[] {
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    throw new Error(`${dir} is not empty. Choose a new folder.`);
  }
  const name = basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'pexis-site';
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
