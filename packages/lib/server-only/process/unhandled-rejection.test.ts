import { describe, expect, it, vi } from 'vitest';

import {
  getUnhandledRejectionCount,
  installUnhandledRejectionHandler,
  logUnhandledRejection,
} from './unhandled-rejection';

describe('unhandled rejection handler', () => {
  it('installs one listener, however often it is called', () => {
    const before = process.listenerCount('unhandledRejection');

    installUnhandledRejectionHandler();
    installUnhandledRejectionHandler();

    expect(process.listenerCount('unhandledRejection')).toBe(before + 1);

    process.off('unhandledRejection', logUnhandledRejection);
  });

  it('logs a bounded line and counts', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const before = getUnhandledRejectionCount();

    logUnhandledRejection(new Error('x'.repeat(100_000)));
    logUnhandledRejection('plain');

    expect(getUnhandledRejectionCount()).toBe(before + 2);
    expect(String(spy.mock.calls[0][0]).length).toBeLessThan(4200);
    expect(String(spy.mock.calls[1][0])).toContain('plain');

    spy.mockRestore();
  });
});
