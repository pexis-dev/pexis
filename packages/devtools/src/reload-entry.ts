// Entry point loaded by pages in development. Kept separate from reload.ts so
// the watcher can be imported in tests without starting.
import { watchServer } from './reload.js';

watchServer();
