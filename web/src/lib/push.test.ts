// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({ publicDb: {} }));
import { friendlyPushError, waitForSw } from './push';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('notificaciones push', () => {
  it('deja de esperar si el service worker nunca se activa', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { serviceWorker: { ready: new Promise(() => {}) } });
    const result = waitForSw(100);
    const assertion = expect(result).rejects.toThrow('sw-ready-timeout');
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
  });

  it('traduce los tiempos de espera al mensaje correspondiente', () => {
    expect(friendlyPushError(new Error('timeout:permiso'))).toContain('permiso');
    expect(friendlyPushError(new Error('timeout:sw'))).toContain('service worker');
  });
});
