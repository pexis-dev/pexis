import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchServer } from '../src/reload.js';

/** Stands in for the browser's EventSource. */
class FakeSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = FakeSource.CONNECTING;
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeSource.all.push(this);
  }
  boot(id: string) {
    this.readyState = FakeSource.OPEN;
    this.dispatchEvent(new MessageEvent('boot', { data: id }));
  }
  fail(closed: boolean) {
    this.readyState = closed ? FakeSource.CLOSED : FakeSource.CONNECTING;
    this.dispatchEvent(new Event('error'));
  }
  close() {
    this.readyState = FakeSource.CLOSED;
  }
}

afterEach(() => {
  FakeSource.all = [];
  vi.useRealTimers();
});

describe('watchServer', () => {
  const start = () => {
    const onChange = vi.fn();
    const stop = watchServer({ EventSourceImpl: FakeSource as unknown as typeof EventSource, onChange });
    return { onChange, stop };
  };

  it('reloads when the server comes back as a new run, and not before', () => {
    const { onChange } = start();
    const source = FakeSource.all[0]!;
    expect(source.url).toBe('/pexis/dev/reload');
    source.boot('run-1');
    // A dropped connection the browser reopened, to the same run.
    source.fail(false);
    source.boot('run-1');
    expect(onChange).not.toHaveBeenCalled();
    source.boot('run-2');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(source.readyState).toBe(FakeSource.CLOSED);
  });

  it('starts again when the browser gives up on the connection', () => {
    vi.useFakeTimers();
    const { onChange } = start();
    FakeSource.all[0]!.boot('run-1');
    FakeSource.all[0]!.fail(true);
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(2);
    FakeSource.all[1]!.boot('run-2');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('stops', () => {
    vi.useFakeTimers();
    const { stop } = start();
    FakeSource.all[0]!.fail(true);
    stop();
    vi.advanceTimersByTime(5000);
    expect(FakeSource.all).toHaveLength(1);
  });
});
