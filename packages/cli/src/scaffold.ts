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
        '@pexis/admin': '0.0.0',
        '@pexis/core': '0.0.0',
        '@pexis/markdown': '0.0.0',
        '@pexis/node': '0.0.0',
        '@pexis/openapi': '0.0.0',
        '@pexis/site-files': '0.0.0',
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
        jsxImportSource: '@pexis/core',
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
  'app.tsx': `import { devtools } from '@pexis/admin/dev';
import { createApp, defineLayout, globalCss } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { openapi } from '@pexis/openapi';
import { siteFiles } from '@pexis/site-files';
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
  'pages/index.tsx': `import { css, definePage } from '@pexis/core';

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
        This page was made with Pexis. Edit pages/index.tsx and save; pexis dev rebuilds and restarts the server.
      </p>
      <p>
        Every page here gets its title, description, canonical link and a Markdown version for AI readers without extra work.
      </p>
    </>
  ),
});
`,
});

export function scaffold(dir: string): string[] {
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    throw new Error(`${dir} is not empty. Choose a new folder.`);
  }
  const name = basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'pexis-site';
  const written: string[] = [];
  for (const [file, content] of Object.entries(files(name))) {
    const full = join(dir, file);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
    written.push(file);
  }
  return written;
}
