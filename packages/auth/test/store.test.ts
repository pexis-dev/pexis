import { describe, it } from 'vitest';
import { memoryOAuthStore } from '../src/server/store.js';
import { checkOAuthStore } from './store-contract.js';

describe('memoryOAuthStore', () => {
  it('meets the store contract', async () => {
    await checkOAuthStore(memoryOAuthStore());
  });
});
