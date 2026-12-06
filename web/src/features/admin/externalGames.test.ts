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

  it('rechaza varios GIDs en maps y pide una fila por mapa', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'campeonato-de-elite',
      title: 'Campeonato de Élite',
      maps: [{ gid: '10894382' }, { gid: '10894383' }],
    });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/una fila por mapa/i);
  });

  it('toma el único GID de maps cuando solo hay un mapa', () => {
    const r = validateExternalGame({
      source: 'batallon',
      external_id: 'rey-de-los-pro-2026-12-11',
      title: 'Rey de los Pro',
      maps: [{ gid: '10999999', password: 'BATALLON' }],
    });
    expect(r.ok).toBe(true);
    expect(r.event?.game_id).toBe('10999999');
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
