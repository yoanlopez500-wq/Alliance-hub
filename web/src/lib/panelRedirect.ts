/**
 * Fase 7: la administración vive en el Panel de Alianzas.
 * Mapa ruta vieja de AllianceHub → área equivalente del Panel.
 */
export const PANEL_AREA_BY_OLD_ROUTE: Record<string, string> = {
  '/admin': 'mas',
  '/admin/solicitudes-lider': 'admin', '/admin/leader-requests': 'admin',
  '/admin/certificaciones': 'admin', '/admin/certifications': 'admin',
  '/admin/invites': 'admin', '/admin/admins': 'admin',
  '/admin/audit-log': 'admin',
  '/admin/reportes': 'moderacion', '/admin/reports': 'moderacion',
  '/admin/chat-reports': 'moderacion', '/admin/inbox': 'moderacion',
  '/admin/comite': 'moderacion', '/admin/review-committee': 'moderacion',
  '/admin/creadores': 'moderacion', '/admin/notificaciones': 'moderacion',
  '/admin/conducta': 'moderacion', '/admin/strikes': 'moderacion',
  '/admin/sanciones': 'moderacion', '/admin/reglas': 'moderacion',
  '/admin/rules-editor': 'moderacion',
  '/admin/jugadores': 'gestion', '/admin/alianzas': 'gestion',
  '/admin/miembros': 'gestion', '/admin/alianza-miembros': 'gestion',
  '/admin/prestigios': 'gestion', '/admin/officers': 'alianza',
  '/admin/rankings': 'competicion', '/admin/match-types': 'competicion',
  '/admin/import': 'competicion', '/admin/eventos-externos': 'competicion',
  '/admin/partidas': 'competicion', '/admin/games': 'competicion',
  '/admin/partida': 'competicion', '/admin/duel-manager': 'partidas',
  '/admin/ligas': 'competicion', '/admin/leagues': 'competicion',
  '/admin/chat': 'chats', '/admin/identificaciones': 'censo',
  '/admin/leader-dashboard': 'alianza',
  '/mi-espacio': 'alianza', '/oficial/alianza': 'alianza',
  '/alianza/sanciones': 'alianza',
};

export function panelAreaForOldRoute(pathname: string): string {
  return PANEL_AREA_BY_OLD_ROUTE[pathname] ?? 'mas';
}
