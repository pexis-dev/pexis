// Entry point loaded by pages in development. Kept separate from toolbar.ts so
// the toolbar can be imported in tests without starting.
import { start } from './toolbar.js';

void start(document.querySelector<HTMLScriptElement>('script[data-pexis-toolbar]'));
