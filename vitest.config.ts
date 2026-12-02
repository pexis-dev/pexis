import { defineConfig } from 'vitest/config';

// Tests written in .tsx use Pexis's JSX runtime, not React's.
export default defineConfig({
  oxc: {
    jsx: { runtime: 'automatic', importSource: '@pexis/core' },
  },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
