import { describe, expect, it } from 'vitest';
import { briefShareDescription, buildMatchShareText, matchShareUrl } from './shareMatch';

const SUPA = 'https://ejemplo.supabase.co';

describe('matchShareUrl', () => {
  it('pública: alliancehub.app con slug, sin token', () => {
    expect(matchShareUrl(SUPA, 'los-21-imperios'))
      .toBe('https://alliancehub.app/partidas/los-21-imperios');
  });
  it('privada: lleva el token de invitación', () => {
    expect(matchShareUrl(SUPA, 'vs-privado', 'tok123'))
      .toBe('https://alliancehub.app/partidas/vs-privado?token=tok123');
  });
  it('sin Supabase cae al canónico', () => {
    expect(matchShareUrl('', 'los-21-imperios'))
      .toBe('https://alliancehub.app/partidas/los-21-imperios');
  });
});

describe('buildMatchShareText', () => {
  it('nombre, fecha etiqueta, mapa, velocidad, descripción y enlace', () => {
    const text = buildMatchShareText({
      name: 'LOS 21 IMPERIOS',
      description: '21 dúos · 42 jugadores. Día de Reyes.',
      starts_mode: 'tba', starts_label: '7 de enero de 2027',
      map_name: 'Europa 1914', game_speed: 'x2',
    }, matchShareUrl(SUPA, 'los-21-imperios'));
    expect(text).toContain('*LOS 21 IMPERIOS*');
    expect(text).toContain('📅 7 de enero de 2027');
    expect(text).toContain('🗺️ Europa 1914');
    expect(text).toContain('⏩ x2');
    expect(text).toContain('21 dúos');
    expect(text).toContain('https://alliancehub.app/partidas/los-21-imperios');
  });

  it('privada con invitación: nombre y descripción sí, ID/contraseña nunca', () => {
    const text = buildMatchShareText({
      name: 'VS privado',
      description: 'Duelo cerrado.\nContraseña: secreto123\nID de partida: 10984012',
      is_private: true,
    }, matchShareUrl(SUPA, 'vs-privado', 'tok123'));
    expect(text).toContain('*VS privado*');
    expect(text).toContain('Duelo cerrado.');
    expect(text).not.toContain('secreto123');
    expect(text).not.toContain('10984012');
    expect(text).toContain('enlace de invitación');
    expect(text).toContain('?token=tok123');
  });

  it('sin fecha real no inventa «fecha por anunciar»', () => {
    const text = buildMatchShareText(
      { name: 'X', starts_mode: 'tba' }, 'https://alliancehub.app/partidas/x');
    expect(text).not.toContain('📅');
  });
});

describe('briefShareDescription', () => {
  it('recorta y quita líneas de contraseña', () => {
    const out = briefShareDescription(`Hola\npassword: abc\n${'a'.repeat(400)}`, 50);
    expect(out).not.toContain('abc');
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.endsWith('…')).toBe(true);
  });
});
