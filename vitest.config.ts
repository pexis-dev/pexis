import { defineConfig } from 'vitest/config';

// Tests written in .tsx use Pexis's JSX runtime, not React's.
export default defineConfig({
  oxc: {
    jsx: { runtime: 'automatic', importSource: '@pexis/core' },
  },
  test: {
    // .claude/ holds other sessions' checkouts of this repository (often
    // older), whose tests would otherwise run and fail here too.
    exclude: ['**/node_modules/**', '**/dist/**', '**/.claude/**'],
  },
});
