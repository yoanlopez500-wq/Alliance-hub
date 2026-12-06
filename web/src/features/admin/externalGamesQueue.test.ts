import { describe, expect, it, vi } from 'vitest';
import {
  buildQueue,
  retryFailed,
  runQueue,
  MIN_QUEUE_INTERVAL_SECONDS,
} from './externalGamesQueue';

describe('cola de importación de registros por GID', () => {
  it('procesa de uno en uno, en orden, sin paralelismo', async () => {
    const items = buildQueue([
      { gameId: '10894382', label: 'Élite · Mapa 1' },
      { gameId: '10894383', label: 'Élite · Mapa 2' },
      { gameId: '10894384', label: 'Élite · Mapa 3' },
    ]);
    const order: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const fetcher = vi.fn(async (gid: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(gid);
      inFlight -= 1;
      return 100;
    });
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, {
      onUpdate: () => {},
      shouldContinue: () => true,
    }, async () => {});
    expect(order).toEqual(['10894382', '10894383', '10894384']);
    expect(maxInFlight).toBe(1);
    expect(result.every((i) => i.status === 'hecho')).toBe(true);
    expect(result[0].rows).toBe(100);
  });

  it('un fallo no para la cola: queda fallido y se sigue con el siguiente', async () => {
    const items = buildQueue([
      { gameId: '10894382', label: 'Mapa 1' },
      { gameId: '10894383', label: 'Mapa 2' },
    ]);
    const fetcher = vi.fn(async (gid: string) => {
      if (gid === '10894382') throw new Error('Error del proxy (429)');
      return 50;
    });
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, {
      onUpdate: () => {},
      shouldContinue: () => true,
    }, async () => {});
    expect(result[0].status).toBe('fallido');
    expect(result[0].error).toMatch(/429/);
    expect(result[1].status).toBe('hecho');
    const retried = retryFailed(result);
    expect(retried).toHaveLength(1);
    expect(retried[0].gameId).toBe('10894382');
    expect(retried[0].status).toBe('pendiente');
  });

  it('detener la cola no procesa los pendientes', async () => {
    const items = buildQueue([
      { gameId: '10894382', label: 'Mapa 1' },
      { gameId: '10894383', label: 'Mapa 2' },
    ]);
    let calls = 0;
    const fetcher = vi.fn(async () => { calls += 1; return 1; });
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, {
      onUpdate: () => {},
      shouldContinue: () => calls === 0,
    }, async () => {});
    expect(calls).toBe(1);
    expect(result[1].status).toBe('pendiente');
  });
});
