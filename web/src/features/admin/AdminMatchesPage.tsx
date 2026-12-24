import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import AdminGate from '../../components/AdminGate';
import { useAdmin, loadAlliances, allianceById, badge, type Alliance } from '../../lib/admin';
import { formatDate, matchDateLabel, STATUS_LABELS } from '../../lib/format';
import { colors, styles } from '../../theme';
import { MatchTypeBadge } from '../../lib/matchTypes';
import Loader from '../../components/Loader';
import Reveal from '../../components/Reveal';
import AdminMatchRequests from './AdminMatchRequests';
import StaffDiscordCard from './StaffDiscordCard';
import { isStaffRole } from '../../lib/admin';

/** AdminMatchesPage — puerto de admin-matches.js (lista con filtro por alianza para lideres). */
function Matches() {
  const { admin } = useAdmin();
  const isLeader = admin?.role === 'alliance_leader' && !!admin.alliance_id;
  const [alliances, setAlliances] = useState<Alliance[]>([]);
  const [matches, setMatches] = useState<any[] | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [query, setQuery] = useState('');
  const [events, setEvents] = useState<any[] | null>(null);
  const [eventRooms, setEventRooms] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    setMatches(null);
    const als = await loadAlliances();
    setAlliances(als);
    let q = publicDb.from('matches').select('id, slug, name, description, status, match_type, category, alliance_id, alliance_a_id, alliance_b_id, is_private, winners_declared, requires_approval, max_players, created_at, csv_imported, is_official, use_global_rules, rules_alliance_id, custom_rules_text, use_teams, duo_mode, duo_closed, starts_at, starts_mode, starts_label, map_name, game_speed, image_url, event_id, identification_form_enabled, winner_alliance_id, league_id, round, rules_url, show_game_id, whatsapp_url').order('created_at', { ascending: false }).limit(50);
    if (isLeader && admin?.alliance_id) q = q.eq('alliance_id', admin.alliance_id);
    if (statusFilter) q = q.eq('status', statusFilter);
    const { data, error } = await q;
    if (error) { setMatches([]); return; }
    setMatches((data as any[]) ?? []);
  }, [isLeader, admin?.alliance_id, statusFilter]);

  useEffect(() => { load(); }, [load]);

  const canManageEvents = !isLeader && !!admin && isStaffRole(admin.role);
  const loadEvents = useCallback(async () => {
    const [{ data: evs }, { data: ms }] = await Promise.all([
      publicDb.from('match_events').select('*').order('created_at', { ascending: false }).limit(50),
      publicDb.from('matches').select('event_id'),
    ]);
    setEvents((evs as any[]) ?? []);
    const counts: Record<string, number> = {};
    ((ms as any[]) ?? []).forEach((m) => {
      if (m.event_id) counts[m.event_id] = (counts[m.event_id] ?? 0) + 1;
    });
    setEventRooms(counts);
  }, []);
  useEffect(() => { if (canManageEvents) loadEvents(); }, [canManageEvents, loadEvents]);

  async function createEvent(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const name = String(fd.get('name') || '').trim();
    if (!name) return;
    const { error } = await publicDb.from('match_events').insert({
      name,
      description: String(fd.get('description') || '').trim() || '',
      start_date: String(fd.get('start_date') || '') || null,
      end_date: String(fd.get('end_date') || '') || null,
      created_by: admin?.id,
    });
    if (error) { alert('Error: ' + error.message); return; }
    (e.target as HTMLFormElement).reset();
    loadEvents();
  }

  const filtered = (matches ?? []).filter((m) => (m.name || '').toLowerCase().includes(query.toLowerCase()));

  return (
    <div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <h1 style={{ color: colors.text, margin: 0, flex: 1 }}>🎯 Partidas</h1>
        <input placeholder="Buscar..." value={query} onChange={(e) => setQuery(e.target.value)} style={{ ...styles.input, width: 180, marginBottom: 0 }} />
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ ...styles.input, width: 'auto', marginBottom: 0 }}>
          <option value="">Todos los estados</option>
          <option value="draft">Borrador</option>
          <option value="open">Abierta</option>
          <option value="in_progress">En curso</option>
          <option value="closed">Cerrada</option>
          <option value="finished">Finalizada</option>
          <option value="cancelled">Cancelada</option>
          <option value="archived">Archivada</option>
        </select>
        {!isLeader && <Link to="/admin/partida?action=new" style={{ ...styles.btnPrimary, padding: '8px 14px', textDecoration: 'none', fontSize: 13 }}>+ Nueva partida</Link>}
      </div>
      {!isLeader && <AdminMatchRequests />}
      {!isLeader && admin && isStaffRole(admin.role) && <StaffDiscordCard adminId={admin.id} />}
      {canManageEvents && (
        <div style={{ ...styles.card, marginBottom: 16, border: '1px solid rgba(255,193,7,0.35)' }}>
          <h2 style={{ margin: '0 0 4px', color: colors.text, fontSize: 17 }}>🏆 Eventos (varias salas)</h2>
          <p style={{ margin: '0 0 12px', fontSize: 12, color: colors.muted }}>
            Un evento agrupa varias partidas (salas). Crea el evento aquí y luego asigna cada partida a él desde su ficha (&quot;Evento&quot; en crear/editar partida).
          </p>
          <form onSubmit={createEvent} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            <input name="name" required placeholder="Nombre del evento *" style={{ ...styles.input, flex: 1, minWidth: 180, marginBottom: 0 }} />
            <input name="description" placeholder="Descripción (opcional)" style={{ ...styles.input, flex: 2, minWidth: 200, marginBottom: 0 }} />
            <label style={{ fontSize: 12, color: colors.muted }}>Inicio <input name="start_date" type="datetime-local" style={{ ...styles.input, width: 'auto', marginBottom: 0 }} /></label>
            <label style={{ fontSize: 12, color: colors.muted }}>Fin <input name="end_date" type="datetime-local" style={{ ...styles.input, width: 'auto', marginBottom: 0 }} /></label>
            <button type="submit" style={{ ...styles.btnPrimary, padding: '8px 14px', fontSize: 13 }}>+ Crear evento</button>
          </form>
          {(events ?? []).length === 0 ? (
            <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>Todavía no hay eventos. El primero aparecerá aquí y en el dashboard público.</p>
          ) : (
            (events ?? []).map((ev) => (
              <div key={ev.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 10px', marginBottom: 6, borderRadius: 8, background: colors.bg, border: `1px solid ${colors.border}` }}>
                <div>
                  <strong style={{ color: colors.text, fontSize: 13 }}>{ev.name}</strong>
                  <span style={{ color: colors.muted, fontSize: 12, marginLeft: 8 }}>
                    {eventRooms[ev.id] ?? 0} {(eventRooms[ev.id] ?? 0) === 1 ? 'sala' : 'salas'}
                    {ev.start_date ? ` · ${formatDate(ev.start_date)}` : ''}
                  </span>
                </div>
                <span style={{ display: 'flex', gap: 6 }}>{badge(ev.status)}</span>
              </div>
            ))
          )}
        </div>
      )}
      {!matches ? <Loader /> : filtered.length === 0 ? (
        <p style={{ color: colors.muted, textAlign: 'center', padding: '24px 0' }}>No hay partidas. Crea la primera.</p>
      ) : filtered.map((m) => {
        const alli = allianceById(alliances, m.alliance_id);
        return (
          <Link key={m.id} to={`/admin/partida?id=${m.id}`} style={{ textDecoration: 'none' }}>
            <div style={{ ...styles.card, marginBottom: 10 }} className="ah-glow-hover">
              {m.image_url && <img src={m.image_url} alt="" style={{ width: '100%', borderRadius: 10, marginBottom: 10, display: 'block' }} />}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <h3 style={{ margin: '0 0 4px', color: colors.text }}>{m.name || 'Partida'}{alli ? ` [${alli.tag}]` : ''}</h3>
                  <p style={{ margin: 0, fontSize: 12, color: colors.muted }}>
                    📅 {matchDateLabel(m)}{m.map_name ? ` · 🗺️ ${m.map_name}` : ''}{m.game_speed ? ` · ⏩ ${m.game_speed}` : ''}
                    {m.is_private ? ' · 🔒 Privada' : ''} | Max: {m.max_players || '-'} jugadores
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {badge(m.status)}
                  <MatchTypeBadge typeId={m.match_type} />
                </div>
              </div>
            </div>
          </Link>
        );
      })}
    </div>
  );
}

export default function AdminMatchesPage() {
  return (
    <AdminGate>
      <Reveal><Matches /></Reveal>
    </AdminGate>
  );
}
