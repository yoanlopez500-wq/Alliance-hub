import { useCallback, useEffect, useMemo, useState } from 'react';
import AdminGate from '../../components/AdminGate';
import Loader from '../../components/Loader';
import { colors, styles } from '../../theme';
import {
  CHANNEL_LABEL,
  fetchAdminDeliveries,
  formatRelativeTime,
  type AdminDelivery,
  type NotifChannel,
} from '../../lib/notifications';

type Filter = 'todos' | 'failed' | 'sent' | 'pending';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'todos', label: 'Todos' },
  { key: 'failed', label: 'Fallos' },
  { key: 'sent', label: 'Enviados' },
  { key: 'pending', label: 'Pendientes' },
];

const STATUS_LABEL: Record<string, { label: string; color: string }> = {
  sent: { label: 'Enviado', color: colors.success },
  failed: { label: 'Falló', color: colors.danger },
  pending: { label: 'Pendiente', color: colors.warning },
  skipped: { label: 'Omitido', color: colors.muted },
};

function channelLabel(channel: string | null): string {
  if (!channel) return '—';
  return CHANNEL_LABEL[channel as NotifChannel] ?? channel;
}

/**
 * Admin → Avisos: últimos envíos y fallos del sistema de notificaciones.
 * Solo metadatos (tipo, canal, estado, intentos, error): nunca el texto
 * del aviso ni datos del destinatario.
 */
export default function AdminNotificationsPage() {
  const [rows, setRows] = useState<AdminDelivery[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('todos');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    const res = await fetchAdminDeliveries(100);
    setRefreshing(false);
    if (res.missing) {
      setUnavailable(true);
      setRows([]);
      return;
    }
    if (res.error) {
      setError('No se pudieron cargar los envíos. Revisa tu conexión e inténtalo de nuevo.');
      setRows([]);
      return;
    }
    setError(null);
    setRows(res.data ?? []);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => {
    if (!rows) return [];
    if (filter === 'todos') return rows;
    return rows.filter((r) => r.status === filter);
  }, [rows, filter]);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { todos: rows?.length ?? 0, failed: 0, sent: 0, pending: 0 };
    for (const r of rows ?? []) {
      if (r.status === 'failed' || r.status === 'sent' || r.status === 'pending') c[r.status] += 1;
    }
    return c;
  }, [rows]);

  return (
    <AdminGate staffOnly>
      <h1 style={{ color: colors.text, margin: '0 0 4px' }}>🔔 Avisos enviados</h1>
      <p style={{ color: colors.muted, fontSize: 13, margin: '0 0 16px' }}>
        Últimos envíos del sistema de notificaciones y sus fallos. Sirve para ver
        de un vistazo si algo dejó de salir.
      </p>

      {rows === null ? (
        <Loader label="Cargando envíos…" />
      ) : unavailable ? (
        <div style={styles.card}>
          <p style={{ color: colors.muted, fontSize: 14, margin: 0 }}>
            Esta vista estará disponible cuando el servidor tenga activo el nuevo
            sistema de avisos.
          </p>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                aria-pressed={filter === f.key}
                style={{
                  minHeight: 44, padding: '10px 16px', borderRadius: 22, cursor: 'pointer',
                  border: `1px solid ${filter === f.key ? colors.accent : colors.border}`,
                  background: filter === f.key ? 'rgba(255,143,0,0.12)' : 'transparent',
                  color: filter === f.key ? colors.accent : colors.muted,
                  fontSize: 13, fontWeight: 700,
                }}
              >
                {f.label} · {counts[f.key]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void load()}
              disabled={refreshing}
              style={{
                minHeight: 44, padding: '10px 16px', borderRadius: 22,
                border: `1px solid ${colors.border}`, background: 'transparent',
                color: colors.text, fontSize: 13, fontWeight: 700,
                cursor: refreshing ? 'wait' : 'pointer',
              }}
            >
              {refreshing ? 'Actualizando…' : '↻ Actualizar'}
            </button>
          </div>

          {error && <p style={{ color: colors.warning, fontSize: 13 }}>⚠️ {error}</p>}

          {!error && visible.length === 0 && (
            <div style={styles.card}>
              <p style={{ color: colors.muted, fontSize: 14, margin: 0 }}>
                {filter === 'todos'
                  ? 'Todavía no hay envíos registrados.'
                  : 'Nada con este estado en los últimos envíos.'}
              </p>
            </div>
          )}

          {visible.map((row) => {
            const status = STATUS_LABEL[row.status] ?? { label: row.status, color: colors.muted };
            return (
              <div key={row.id} style={{ ...styles.card, marginBottom: 8, padding: 12 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong style={{ color: colors.text, fontSize: 13, minWidth: 0, overflowWrap: 'anywhere' }}>{row.eventKey ?? 'Aviso'}</strong>
                  <span style={{
                    fontSize: 11, fontWeight: 800, color: status.color,
                    border: `1px solid ${status.color}`, borderRadius: 10, padding: '2px 8px',
                  }}>
                    {status.label}
                  </span>
                  <span style={{ color: colors.muted, fontSize: 12 }}>
                    {channelLabel(row.channel)} · {formatRelativeTime(row.sentAt ?? row.createdAt)}
                    {row.attempts > 1 ? ` · ${row.attempts} intentos` : ''}
                  </span>
                </div>
                {row.lastError && (
                  <p style={{ color: colors.danger, fontSize: 12, margin: '6px 0 0', overflowWrap: 'anywhere' }}>
                    {row.lastError.slice(0, 240)}
                  </p>
                )}
              </div>
            );
          })}
        </>
      )}
    </AdminGate>
  );
}
