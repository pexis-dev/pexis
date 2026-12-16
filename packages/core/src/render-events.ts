// How long a page's load() and its async components took, for api.onRender
// listeners such as @pexis/telemetry (PEX-158). The listeners ride on the
// request's context, so the JSX runtime finds them without knowing the app.

import type { Context, RenderEvent } from './types.js';

/**
 * The app's onRender listeners, on each request's context when there are any.
 * A registered symbol, so a second copy of the JSX runtime (an app bundling
 * the core twice) still finds them.
 */
export const RENDER_LISTENERS = Symbol.for('pexis.renderListeners');

type Listeners = readonly ((event: RenderEvent) => void)[];

/** The listeners for a request, or undefined when nobody listens. */
export function renderListeners(ctx: Context | undefined): Listeners | undefined {
  return ctx ? (ctx as Context & { [RENDER_LISTENERS]?: Listeners })[RENDER_LISTENERS] : undefined;
}

/** Tells each listener. A listener that throws is logged and never breaks the page. */
export function emitRender(listeners: Listeners, event: RenderEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      console.error('[pexis] onRender listener failed:', error);
    }
  }
}

/** Reports how long a promise took to settle, from start (performance.now()). */
export function timeRender(listeners: Listeners, kind: RenderEvent['kind'], name: string, start: number, promise: Promise<unknown>): void {
  const done = (failed: boolean) => emitRender(listeners, { kind, name, durationMs: performance.now() - start, failed });
  promise.then(() => done(false), () => done(true));
}
