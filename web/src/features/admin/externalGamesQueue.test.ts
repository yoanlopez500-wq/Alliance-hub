import { describe, expect, it, vi } from 'vitest';
import {
  buildQueue,
  isFetchedToday,
  nextAllowedAtFor,
  nyDateString,
  retryFailed,
  runQueue,
  DEFAULT_QUEUE_INTERVAL_SECONDS,
  MANOLO_MIN_INTERVAL_SECONDS,
  MIN_QUEUE_INTERVAL_SECONDS,
  type PrecheckResult,
} from './externalGamesQueue';

const NOW = new Date('2026-12-06T15:00:00-05:00'); // 6 dic 2026, 15:00 en Nueva York
const noSleep = async () => {};
const cbs = { onUpdate: () => {}, shouldContinue: () => true };

describe('cola de importación de registros por GID', () => {
  it('límites confirmados: Yoan 90 s por defecto y mínimo 90 s; Manolo 10 s solo documentado', () => {
    expect(DEFAULT_QUEUE_INTERVAL_SECONDS).toBe(90);
    expect(MIN_QUEUE_INTERVAL_SECONDS).toBe(90);
    expect(MANOLO_MIN_INTERVAL_SECONDS).toBe(10);
  });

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
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, cbs, noSleep, { now: NOW });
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
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, cbs, noSleep, { now: NOW });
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
    }, noSleep, { now: NOW });
    expect(calls).toBe(1);
    expect(result[1].status).toBe('pendiente');
  });

  it('el día del límite 1/día se cuenta en Nueva York, no en UTC', () => {
    // 6 dic 01:00 UTC = 5 dic 20:00 en Nueva York: NO es hoy.
    expect(isFetchedToday('2026-12-06T01:00:00.000Z', NOW)).toBe(false);
    // 6 dic 10:00 en Nueva York: sí es hoy.
    expect(isFetchedToday('2026-12-06T10:00:00-05:00', NOW)).toBe(true);
    expect(isFetchedToday('2026-12-05T23:00:00-05:00', NOW)).toBe(false);
    expect(isFetchedToday(null, NOW)).toBe(false);
  });

  it('próxima permitida: si se obtuvo hoy, mañana 00:00 de Nueva York', () => {
    const next = nextAllowedAtFor('2026-12-06T10:00:00-05:00', NOW);
    // 7 dic 00:00 EST = 05:00 UTC.
    expect(next).toBe('2026-12-07T05:00:00.000Z');
    expect(nyDateString(new Date(next!))).toBe('2026-12-07');
  });

  it('próxima permitida: si fue hace menos de 90 s pero ya es otro día, última + 90 s; si no, null', () => {
    // Última obtención ayer 23:59:30 NY, ahora hoy 00:00:30 NY: faltan 30 s.
    expect(nextAllowedAtFor('2026-12-05T23:59:30-05:00', new Date('2026-12-06T00:00:30-05:00'))).toBe('2026-12-06T05:01:00.000Z');
    expect(nextAllowedAtFor('2026-12-05T10:00:00-05:00', NOW)).toBe(null);
    expect(nextAllowedAtFor(null, NOW)).toBe(null);
  });

  it('un GID ya obtenido hoy no se vuelve a pedir: queda marcado, sin gastar petición', async () => {
    const items = buildQueue([
      { gameId: '10894382', label: 'Mapa 1', lastFetchedAt: '2026-12-06T10:00:00-05:00' },
      { gameId: '10894383', label: 'Mapa 2' },
    ]);
    const fetcher = vi.fn(async () => 100);
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, cbs, noSleep, { now: NOW });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('10894383');
    expect(result[0].status).toBe('ya obtenido hoy');
    expect(result[0].note).toMatch(/mañana/);
    expect(result[0].nextAllowedAt).toBe('2026-12-07T05:00:00.000Z');
    expect(result[1].status).toBe('hecho');
  });

  it('al pedir con éxito se guarda la última obtención y su próxima permitida', async () => {
    const items = buildQueue([{ gameId: '10894382', label: 'Mapa 1' }]);
    const result = await runQueue(items, async () => 42, MIN_QUEUE_INTERVAL_SECONDS, cbs, noSleep, { now: NOW });
    expect(result[0].status).toBe('hecho');
    expect(result[0].lastFetchedAt).toBe(NOW.toISOString());
    expect(result[0].nextAllowedAt).toBe('2026-12-07T05:00:00.000Z');
  });

  it('precheck del servidor: si dice ya obtenido hoy, no se dispara la petición', async () => {
    const items = buildQueue([
      { gameId: '10894382', label: 'Mapa 1' },
      { gameId: '10894383', label: 'Mapa 2' },
    ]);
    const fetcher = vi.fn(async () => 10);
    const precheck = vi.fn(async (gid: string): Promise<PrecheckResult> => (
      gid === '10894382'
        ? { allowed: false, reason: 'ya_obtenido_hoy', retryAfterSeconds: 0, nextAllowedAt: '2026-12-07T05:00:00.000Z', lastFetchedAt: '2026-12-06T10:00:00-05:00' }
        : { allowed: true, reason: 'ok', retryAfterSeconds: 0, nextAllowedAt: null, lastFetchedAt: null }
    ));
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, cbs, noSleep, { now: NOW, precheck });
    expect(precheck).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result[0].status).toBe('ya obtenido hoy');
    expect(result[0].lastFetchedAt).toBe('2026-12-06T10:00:00-05:00');
    expect(result[1].status).toBe('hecho');
  });

  it('precheck del servidor: si faltan segundos, la cola los espera y luego pide', async () => {
    const items = buildQueue([{ gameId: '10894382', label: 'Mapa 1' }]);
    const fetcher = vi.fn(async () => 7);
    const sleeps: number[] = [];
    const precheck = async (): Promise<PrecheckResult> => (
      { allowed: false, reason: 'espera', retryAfterSeconds: 45, nextAllowedAt: '2026-12-06T20:00:45.000Z', lastFetchedAt: null }
    );
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, cbs, async (ms) => { sleeps.push(ms); }, { now: NOW, precheck });
    expect(sleeps).toEqual([45000]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result[0].status).toBe('hecho');
  });

  it('si el chequeo del servidor falla, no se pide nada (el freno manda)', async () => {
    const items = buildQueue([{ gameId: '10894382', label: 'Mapa 1' }]);
    const fetcher = vi.fn(async () => 1);
    const precheck = async (): Promise<PrecheckResult> => { throw new Error('check_fetch no responde'); };
    const result = await runQueue(items, fetcher, MIN_QUEUE_INTERVAL_SECONDS, cbs, noSleep, { now: NOW, precheck });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result[0].status).toBe('fallido');
    expect(result[0].note).toMatch(/servidor/);
  });

  it('reintentar fallidos no revive los ya obtenidos hoy', () => {
    const items = buildQueue([
      { gameId: '10894382', label: 'Mapa 1', lastFetchedAt: '2026-12-06T10:00:00-05:00' },
    ]);
    items[0].status = 'ya obtenido hoy';
    expect(retryFailed(items)).toHaveLength(0);
  });
});
