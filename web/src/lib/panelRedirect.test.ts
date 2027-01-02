import { describe, expect, it } from 'vitest';
import { PANEL_AREA_BY_OLD_ROUTE, panelAreaForOldRoute } from './panelRedirect';

describe('redirecciones al Panel (Fase 7)', () => {
  it('cada ruta admin vieja cae en su área del Panel', () => {
    expect(panelAreaForOldRoute('/admin')).toBe('mas');
    expect(panelAreaForOldRoute('/admin/solicitudes-lider')).toBe('admin');
    expect(panelAreaForOldRoute('/admin/reportes')).toBe('moderacion');
    expect(panelAreaForOldRoute('/admin/conducta')).toBe('moderacion');
    expect(panelAreaForOldRoute('/admin/reglas')).toBe('moderacion');
    expect(panelAreaForOldRoute('/admin/jugadores')).toBe('gestion');
    expect(panelAreaForOldRoute('/admin/partidas')).toBe('competicion');
    expect(panelAreaForOldRoute('/admin/eventos-externos')).toBe('competicion');
    expect(panelAreaForOldRoute('/admin/leader-dashboard')).toBe('alianza');
    expect(panelAreaForOldRoute('/mi-espacio')).toBe('alianza');
    expect(panelAreaForOldRoute('/oficial/alianza')).toBe('alianza');
    expect(panelAreaForOldRoute('/alianza/sanciones')).toBe('alianza');
  });

  it('ruta admin desconocida cae en Más, nunca en la cara pública', () => {
    expect(panelAreaForOldRoute('/admin/lo-que-sea')).toBe('mas');
  });

  it('ninguna área destino es inventada', () => {
    const valid = new Set([
      'chats', 'censo', 'partidas', 'reclutamiento', 'conducta',
      'moderacion', 'gestion', 'competicion', 'alianza', 'admin', 'mas',
    ]);
    for (const area of Object.values(PANEL_AREA_BY_OLD_ROUTE)) {
      expect(valid.has(area)).toBe(true);
    }
  });
});
