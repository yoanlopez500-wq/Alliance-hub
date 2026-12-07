import { describe, expect, it } from 'vitest';
import {
  parseExternalGameJson,
  REY_DE_LOS_PRO_JSON,
  validateExternalGame,
} from './externalGames';

describe('panel de eventos externos: validación del JSON', () => {
  it('acepta el ejemplo de Rey de los Pro tal cual', () => {
    const r = parseExternalGameJson(REY_DE_LOS_PRO_JSON);
    expect(r.ok).toBe(true);
    expect(r.event?.external_id).toBe('rey-de-los-pro-2026-12-11');
    expect(r.event?.payload.registered_players).toBe(64);
    expect(r.event?.rules).toHaveLength(7);
    expect(r.event?.game_id).toBeNull();
  });

  it('rechaza la lista de jugadores y solo deja el conteo', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'prueba',
      title: 'Prueba',
      published: true,
      players: [{ username: 'Nani', id: 56020966 }],
      payload: { registered_players: 1 },
    });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/lista de jugadores/i);
  });

  it('convierte rules como texto largo en array por líneas y avisa', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'prueba',
      title: 'Prueba',
      rules: 'Sin Goldmark\nSin cartas\nSin pushing',
    });
    expect(r.ok).toBe(true);
    expect(r.event?.rules).toEqual(['Sin Goldmark', 'Sin cartas', 'Sin pushing']);
    expect(r.warnings.join(' ')).toMatch(/texto largo/i);
  });

  it('rechaza un game_id que no son solo dígitos', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'prueba',
      title: 'Prueba',
      game_id: 'ABC123',
    });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/dígitos/);
  });

  it('acepta un game_id numérico de 8 dígitos', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'prueba',
      title: 'Prueba',
      game_id: '10894382',
    });
    expect(r.ok).toBe(true);
    expect(r.event?.game_id).toBe('10894382');
    expect(r.gameIdTouched).toBe(true);
  });

  it('convierte varios GIDs en maps en salas del evento', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'campeonato-de-elite',
      title: 'Campeonato de Élite',
      maps: [{ gid: '10894382', map: 1 }, { gid: '10894383', map: 2 }],
    });
    expect(r.ok).toBe(true);
    expect(r.event?.rooms).toHaveLength(2);
    expect(r.event?.rooms?.[0]).toMatchObject({ game_id: '10894382', label: 'Mapa 1', sort_order: 1 });
  });

  it('rechaza GIDs duplicados en maps', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'campeonato-de-elite',
      title: 'Campeonato de Élite',
      maps: [{ gid: '10894382' }, { gid: '10894382' }],
    });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/duplicados/i);
  });

  it('toma el único GID de maps cuando solo hay un mapa', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'rey-de-los-pro-2026-12-11',
      title: 'Rey de los Pro',
      maps: [{ gid: '10999999', password: 'BATALLON' }],
    });
    expect(r.ok).toBe(true);
    expect(r.event?.rooms).toHaveLength(1);
    expect(r.event?.rooms?.[0].game_id).toBe('10999999');
  });

  it('valida rooms: GID, status y max_players', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'torneo-x',
      title: 'Torneo X',
      rooms: [
        { game_id: '10894382', label: 'Mapa 1', status: 'open', max_players: 100, registered_players: 64 },
        { game_id: 'ABC', status: 'open' },
        { game_id: '10894383', status: 'loquesea' },
        { game_id: '10894384', max_players: -5 },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/rooms\[1\].game_id/);
    expect(r.errors.join(' ')).toMatch(/rooms\[2\].status/);
    expect(r.errors.join(' ')).toMatch(/rooms\[3\].max_players/);
  });

  it('rechaza JSON con sintaxis rota con mensaje claro', () => {
    const r = parseExternalGameJson('{esto no es json');
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/JSON inválido/);
  });

  it('exige title cuando se publica', () => {
    const r = validateExternalGame({ source: 'batallon', external_id: 'prueba', published: true });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/title es obligatorio/);
  });

  it('quita game_id del payload y avisa (es dato privado)', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'prueba',
      title: 'Prueba',
      payload: { game_id: '10894382', registered_players: 3 },
    });
    expect(r.ok).toBe(true);
    expect(r.event?.payload).not.toHaveProperty('game_id');
    expect(r.warnings.join(' ')).toMatch(/dato privado/);
  });
});
