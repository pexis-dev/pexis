// Each test is its own visitor. The test server trusts one proxy hop
// (PEXIS_TRUSTED_PROXIES=1), and every request a test makes says it came from
// that test's own address, so rate limits count per test, as they would per
// person behind a load balancer, instead of all tests counting as one client.
import { test as base } from '@playwright/test';

export { expect } from '@playwright/test';

function addressFor(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  // 198.18.0.0/15 is reserved for testing, so it can never be a real client.
  return `198.${18 + ((hash >> 16) & 1)}.${(hash >> 8) & 255}.${(hash & 255) || 1}`;
}

export const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    await context.setExtraHTTPHeaders({ 'x-forwarded-for': addressFor(`${testInfo.testId}-${testInfo.repeatEachIndex}`) });
    await use(context);
  },
});
