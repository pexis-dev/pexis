// Reloads the page when the development server restarts with new code.
//
// The server streams one "boot" event naming the run it belongs to. When the
// server restarts (pexis dev does on every save), the stream drops, the
// browser reconnects on its own, and the new run names itself: a different
// name means new code, so the page reloads. The browser keeps the scroll
// position across a reload of the same page.

export const RELOAD_PATH = '/pexis/dev/reload';

export interface ReloadOptions {
  url?: string;
  /** Called when the server comes back as a new run. Default: reload the page. */
  onChange?: () => void;
  /** For tests. */
  EventSourceImpl?: typeof EventSource;
}

/** Watches for a new server run. Returns a function that stops watching. */
export function watchServer(options: ReloadOptions = {}): () => void {
  const Impl = options.EventSourceImpl ?? EventSource;
  const onChange = options.onChange ?? (() => location.reload());
  let run: string | null = null;
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const connect = (): void => {
    source = new Impl(options.url ?? RELOAD_PATH);
    source.addEventListener('boot', (event) => {
      const id = (event as MessageEvent<string>).data;
      if (run === null) run = id;
      else if (id !== run) {
        stop();
        onChange();
      }
    });
    source.addEventListener('error', () => {
      // EventSource retries a dropped connection itself, but gives up on an
      // error reply (a server midway through starting). Start again later.
      if (source?.readyState === Impl.CLOSED && !stopped) {
        source.close();
        retry = setTimeout(connect, 1000);
      }
    });
  };

  const stop = (): void => {
    stopped = true;
    clearTimeout(retry);
    source?.close();
  };

  connect();
  return stop;
}
