/** format.ts — utilidades de formato compartidas (puerto de base.js). */

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export type MatchStatus = 'open' | 'in_progress' | 'finished' | string;

export const STATUS_LABELS: Record<string, string> = {
  open: 'ABIERTA',
  closed: 'CERRADA',
  in_progress: 'EN CURSO',
  finished: 'FINALIZADA',
  cancelled: 'CANCELADA',
  draft: 'BORRADOR',
  archived: 'ARCHIVADA',
};

/** Etiqueta pública de fecha: la etiqueta editable manda; si no,
 *  próximamente / por anunciar según el modo; si no, la fecha real. */
export function matchDateLabel(m: {
  starts_at?: string | null; starts_mode?: string | null;
  starts_label?: string | null;
}): string {
  if (m.starts_label?.trim()) return m.starts_label.trim();
  if (m.starts_mode === 'soon') return 'Próximamente';
  if (m.starts_mode === 'tba') return 'Fecha por anunciar';
  if (m.starts_at) {
    const d = new Date(m.starts_at);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString('es-ES', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York',
        timeZoneName: 'short',
      });
    }
  }
  return 'Fecha por anunciar';
}

export const STATUS_COLORS: Record<string, { bg: string; color: string }> = {
  draft: { bg: 'rgba(255,183,77,0.16)', color: '#ffb74d' },
  archived: { bg: 'rgba(120,144,156,0.2)', color: '#b0bec5' },
  open: { bg: 'rgba(76,175,80,0.15)', color: '#81c784' },
  closed: { bg: 'rgba(158,158,158,0.18)', color: '#bdbdbd' },
  cancelled: { bg: 'rgba(244,67,54,0.15)', color: '#ef9a9a' },
  in_progress: { bg: 'rgba(33,150,243,0.15)', color: '#4fc3f7' },
  finished: { bg: 'rgba(156,39,176,0.15)', color: '#ce93d8' },
};

export function badgeStyle(bg: string, color: string): React.CSSProperties {
  return { background: bg, color, padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700 };
}

export const TYPE_LABELS: Record<string, string> = {
  duel: 'DUELO',
  internal: 'INTERNA',
};

export function compareSectionNumber(a: { section_number?: string | null; order_index?: number }, b: { section_number?: string | null; order_index?: number }): number {
  const partsA = String(a.section_number ?? a.order_index ?? '0').split('.').map(Number);
  const partsB = String(b.section_number ?? b.order_index ?? '0').split('.').map(Number);
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i++) {
    const valA = partsA[i] || 0;
    const valB = partsB[i] || 0;
    if (valA !== valB) return valA - valB;
  }
  return 0;
}
