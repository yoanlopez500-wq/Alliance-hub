import { describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({ publicDb: { rpc: vi.fn() } }));

import {
  alliancePath, isNumericId, isUuid, matchPath, matchShortLinkName,
  playerPath, slugify,
} from './slugs';
import { duelShareUrl, duelSlug, type PublicDuel } from './publicDuels';

describe('slugify', () => {
  it('quita acentos, emojis y símbolos', () => {
    expect(slugify('Torneo de las Águilas')).toBe('torneo-de-las-aguilas');
    expect(slugify('⚔️ LOS 21 IMPERIOS ⚔️')).toBe('los-21-imperios');
    expect(slugify('CAMPEONATO DE ÉLITE — BATALLON')).toBe('campeonato-de-elite-batallon');
    expect(slugify('⚔️⚔️', 'partida')).toBe('partida');
  });
});

describe('rutas con nombre', () => {
  it('usa el slug de BD y nunca inventa uno si falta', () => {
    expect(matchPath({ id: 'uuid-1', slug: 'torneo-de-las-aguilas' }))
      .toBe('/partidas/torneo-de-las-aguilas');
    expect(alliancePath({ id: 'uuid-2', slug: 'los-guerreros-aguila' }))
      .toBe('/alianzas/los-guerreros-aguila');
    expect(playerPath({ id: 56020966, slug: 'nanix500' })).toBe('/jugador/nanix500');
    // Sin slug: id (la página redirige al slug al abrir), no un inventado.
    expect(matchPath({ id: 'uuid-1', slug: null, name: 'Otra cosa' })).toBe('/partidas/uuid-1');
  });

  it('nombre del enlace /j/ de partida y formulario', () => {
    const m = { id: 'uuid-1', slug: 'torneo-de-las-aguilas', name: 'Torneo de las Águilas' };
    expect(matchShortLinkName(m, 'match')).toBe('torneo-de-las-aguilas');
    expect(matchShortLinkName(m, 'identification')).toBe('torneo-de-las-aguilas-identificacion');
  });

  it('distingue uuid e id numérico viejos del slug', () => {
    expect(isUuid('123e4567-e89b-12d3-a456-426614174000')).toBe(true);
    expect(isUuid('torneo-de-las-aguilas')).toBe(false);
    expect(isNumericId('56020966')).toBe(true);
    expect(isNumericId('nanix500')).toBe(false);
  });
});

describe('duelos públicos: enlace con nombre', () => {
  const duel: PublicDuel = {
    id: 'd1', slug: 'los-guerreros-aguila-vs-mort-imperium',
    share_url: 'https://alliancehub.app/partidas/los-guerreros-aguila-vs-mort-imperium',
    challenger_name: 'Los Guerreros Águila', challenger_slug: 'los-guerreros-aguila',
    opponent_name: 'Mort Imperium', opponent_slug: 'mort-imperium',
    format: '5v5', proposed_date: null, status: 'accepted',
    winner_name: null, winner_slug: null,
    score_challenger: null, score_opponent: null,
    result_confirmed: false, result_disputed: false,
    created_at: '2026-12-11T00:00:00Z',
  };

  it('usa share_url de la RPC tal cual', () => {
    expect(duelShareUrl(duel))
      .toBe('https://alliancehub.app/partidas/los-guerreros-aguila-vs-mort-imperium');
    expect(duelSlug(duel)).toBe('los-guerreros-aguila-vs-mort-imperium');
  });

  it('sin share_url/slug (despliegue en curso) arma <retador>-vs-<oponente>', () => {
    const bare = { ...duel, slug: null, share_url: null };
    expect(duelSlug(bare)).toBe('los-guerreros-aguila-vs-mort-imperium');
    expect(duelShareUrl(bare)).toContain('/partidas/los-guerreros-aguila-vs-mort-imperium');
  });

  it('rechaza share_url fuera de alliancehub.app/partidas/<slug>', () => {
    const bad = { ...duel, share_url: 'https://evil.example/partidas/x' };
    expect(duelShareUrl(bad)).toContain('/partidas/los-guerreros-aguila-vs-mort-imperium');
  });
});
