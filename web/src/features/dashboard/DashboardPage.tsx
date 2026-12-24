import { useState } from 'react';
import { Link } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import { useApi } from '../../hooks/useApi';
import { usePlayerSession, useAnyPlayerId } from '../../lib/playerSession';
import { colors, styles } from '../../theme';
import { formatDate, matchDateLabel, STATUS_LABELS, STATUS_COLORS, TYPE_LABELS, badgeStyle } from '../../lib/format';
import { MatchTypeBadge } from '../../lib/matchTypes';
import Loader from '../../components/Loader';
import EmptyState from '../../components/EmptyState';
import Reveal from '../../components/Reveal';
import PushToggle from '../../components/PushToggle';
import { VerificationBadge } from '../../components/Badge';
import PublicDuels from '../../components/PublicDuels';
import ShareLinkButton from '../../components/ShareLinkButton';
import { absoluteUrl, matchPath, slugify } from '../../lib/slugs';

type Match = {
  id: string; slug: string | null; name: string; status: string; match_type: string | null;
  category: string | null; alliance_id: string | null; max_players: number | null;
  alliance_a_id?: string | null; alliance_b_id?: string | null;
  created_at: string; event_id?: string | null; _fromAlliance?: boolean;
  starts_at?: string | null; starts_mode?: string | null; starts_label?: string | null;
  map_name?: string | null; game_speed?: string | null; image_url?: string | null;
};
type MatchRequest = {
  id: string; name: string; description: string | null; match_type: string | null;
  max_players: number | null; status: string; created_at: string;
};
type Alliance = { id: string; name: string; tag: string; verification_status: string | null };
type ExternalGame = {
  id: string; slug: string | null; title: string; subtitle: string; description: string;
  contact_url: string; start_date: string | null; end_date: string | null;
};
type ExternalRoom = {
  external_game_id: string; label: string; status: string;
  max_players: number | null; registered_players: number; sort_order: number;
};
type MatchEvent = {
  id: string; slug: string | null; name: string; description: string; image_url: string;
  start_date: string | null; end_date: string | null; status: string;
  room_count: number; max_players: number | null; registered_players: number;
};
const ROOM_STATUS_META: Record<string, { label: string; bg: string; color: string }> = {
  upcoming: { label: 'Próxima', bg: 'rgba(79,195,247,0.15)', color: colors.info },
  open: { label: 'Inscripciones', bg: 'rgba(129,199,132,0.15)', color: colors.success },
  in_progress: { label: 'En curso', bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' },
  finished: { label: 'Finalizada', bg: 'rgba(158,158,158,0.15)', color: colors.muted },
};
// Web del torneo aliado (boton por defecto cuando el evento no trae contact_url).
const BATALLON_URL = 'https://batallonsupremacy.web.app';

const FILTER_KEY = 'ah_match_filter';
const FILTERS = [
  { value: 'all', label: 'Todas' },
  { value: 'alliance_hub', label: 'Alliance Hub' },
  { value: 'batallon', label: 'Batallon' },
];

function getFilter(): string {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    return (v === 'alliance_hub' || v === 'batallon') ? v : 'all';
  } catch { return 'all'; }
}

/**
 * Dashboard (puerto de dashboard.js v1): partidas publicas + las de la
 * alianza del jugador identificado (al final, badge "DE TU ALIANZA"),
 * filtro por categoria persistente y switch de push.
 */
export default function DashboardPage() {
  const [filter, setFilter] = useState(getFilter());
  const { session } = usePlayerSession();
  const anyPlayerId = useAnyPlayerId();

  const { data, loading, error, reload } = useApi<{ matches: Match[]; alliances: Alliance[]; requests: MatchRequest[]; externals: ExternalGame[]; externalRooms: ExternalRoom[]; events: MatchEvent[]; confirmedByMatch: Map<string, number> }>(async () => {
    const [{ data: pub, error: e1 }, { data: als, error: e2 }, { data: req, error: e3 }, { data: ext, error: e4 }, { data: xrooms, error: e5 }, { data: evs, error: e6 }] = await Promise.all([
      publicDb.from('public_matches_view').select('id, slug, name, status, match_type, category, alliance_id, alliance_a_id, alliance_b_id, max_players, created_at, event_id, starts_at, starts_mode, starts_label, map_name, game_speed, image_url').order('created_at', { ascending: false }).limit(50),
      publicDb.from('alliances').select('id, name, tag, verification_status'),
      publicDb.from('public_match_requests_view').select('id, name, description, match_type, max_players, status, created_at').order('created_at', { ascending: false }).limit(20),
      // Torneo aliado Batallon Supremay: republicado via partner-game-sync.
      publicDb.from('external_games').select('id, slug, title, subtitle, description, contact_url, start_date, end_date')
        .eq('source', 'batallon').eq('published', true).order('start_date', { ascending: false }).limit(20),
      publicDb.from('external_event_matches_view').select('*'),
      publicDb.from('public_match_events_view').select('*').order('created_at', { ascending: false }).limit(20),
    ]);
    if (e1) throw new Error(e1.message);
    if (e2) throw new Error(e2.message);
    if (e3) throw new Error(e3.message);
    if (e4) throw new Error(e4.message);
    if (e5) throw new Error(e5.message);
    if (e6) throw new Error(e6.message);
    const matches = [...((pub as Match[] | null) ?? [])];

    // Partidas de la alianza del jugador (append, sin duplicar)
    const pid = session?.playerId ?? Number(localStorage.getItem('ah2_player_id'));
    if (pid) {
      try {
        const { data: player } = await publicDb.from('players').select('id, current_alliance_id').eq('id', pid).maybeSingle();
        if (player?.current_alliance_id) {
          const { data: am } = await publicDb.from('matches')
            .select('id, slug, name, status, match_type, category, alliance_id, alliance_a_id, alliance_b_id, max_players, created_at, event_id, starts_at, starts_mode, starts_label, map_name, game_speed, image_url')
            .eq('alliance_id', player.current_alliance_id)
            .order('created_at', { ascending: false }).limit(50);
          const seen = new Set(matches.map((m) => m.id));
          ((am as Match[] | null) ?? []).forEach((m) => {
            if (!seen.has(m.id)) matches.push({ ...m, _fromAlliance: true });
          });
        }
      } catch { /* fallo silencioso: solo publicas, como el v1 */ }
    }
    // Inscritos confirmados por sala (para filas de eventos nativos).
    let confirmedByMatch = new Map<string, number>();
    try {
      const { data: regs } = await publicDb.from('match_registrations').select('match_id').eq('status', 'confirmed').limit(1000);
      for (const r of (regs as { match_id: string }[] | null) ?? []) {
        confirmedByMatch.set(r.match_id, (confirmedByMatch.get(r.match_id) ?? 0) + 1);
      }
    } catch { /* sin conteos, no crítico */ }
    return {
      matches, alliances: (als as Alliance[]) ?? [], requests: (req as MatchRequest[]) ?? [],
      externals: (ext as ExternalGame[]) ?? [], externalRooms: (xrooms as ExternalRoom[] | null) ?? [],
      events: (evs as MatchEvent[] | null) ?? [], confirmedByMatch,
    };
  }, [session?.playerId]);

  const alliances = new Map((data?.alliances ?? []).map((a) => [a.id, a]));
  // Salas (partidas) agrupadas por evento nativo; las partidas sueltas van en la grilla normal.
  const eventRooms = new Map<string, Match[]>();
  const looseMatches: Match[] = [];
  for (const m of data?.matches ?? []) {
    if (m.event_id) {
      const list = eventRooms.get(m.event_id) ?? [];
      list.push(m);
      eventRooms.set(m.event_id, list);
    } else {
      looseMatches.push(m);
    }
  }
  const filtered = looseMatches.filter((m) => filter === 'all' || (m.category ?? 'alliance_hub') === filter);
  // Eventos nativos: en 'Todas' y en 'Alliance Hub'; en 'Batallon' no.
  const eventsVisible = filter !== 'batallon' ? (data?.events ?? []) : [];
  // Las del torneo aliado aparecen en 'Todas' y en 'Batallon'; en 'Alliance Hub' no.
  const externalVisible = filter !== 'alliance_hub' ? (data?.externals ?? []) : [];
  const roomsByExternal = new Map<string, ExternalRoom[]>();
  for (const r of data?.externalRooms ?? []) {
    const list = roomsByExternal.get(r.external_game_id) ?? [];
    list.push(r);
    roomsByExternal.set(r.external_game_id, list);
  }
  for (const list of roomsByExternal.values()) list.sort((a, b) => a.sort_order - b.sort_order);

  return (
    <div>
      <Reveal>
        <h1 style={{ color: colors.text }}>🎮 Partidas</h1>
        <div style={{ margin: '12px 0' }}>{anyPlayerId && <PushToggle playerId={anyPlayerId} />}</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
          {anyPlayerId && (
            <Link to="/partidas/nueva" style={{ ...styles.btnPrimary, padding: '6px 12px', textDecoration: 'none', fontSize: 12, order: 99, marginLeft: 'auto' }}>
              + Proponer partida casual
            </Link>
          )}
          {FILTERS.map((f) => {
            const active = f.value === filter;
            return (
              <button key={f.value} onClick={() => { setFilter(f.value); try { localStorage.setItem(FILTER_KEY, f.value); } catch { /* noop */ } }}
                style={{
                  padding: '6px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700,
                  background: active ? colors.accentGradient : colors.cardAlt,
                  color: active ? '#fff' : colors.muted,
                  boxShadow: active ? undefined : `inset 0 0 0 1px ${colors.border}`,
                }}>
                {f.label}
              </button>
            );
          })}
        </div>
      </Reveal>
      {/* Fase C: estado publico de duelos entre alianzas confirmadas;
          la gestion vive en el Panel de Alianzas. */}
      <div style={{ marginBottom: 28 }}><PublicDuels showEmpty /></div>
      {error && <p style={{ color: colors.danger }}>{error} <button onClick={reload} style={{ ...styles.btnGhost, marginLeft: 8 }}>Reintentar</button></p>}
      {loading && <Loader />}
      {!loading && filtered.length === 0 && externalVisible.length === 0 && eventsVisible.length === 0 && <EmptyState message="No hay partidas registradas" />}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 16 }}>
        {filtered.map((m, i) => {
          const al = m.alliance_id ? alliances.get(m.alliance_id) : null;
          const st = STATUS_COLORS[m.status] ?? { bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' };
          return (
            <Reveal key={m.id} delay={Math.min(i, 8) * 40}>
              <Link to={matchPath(m)} className="ah-glow-hover" style={{
                display: 'block', borderRadius: 12, padding: 16, textDecoration: 'none',
                background: colors.cardAlt, border: `1px solid ${colors.border}`,
              }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  <span style={badgeStyle(st.bg, st.color)}>{STATUS_LABELS[m.status] ?? m.status}</span>
                  <MatchTypeBadge typeId={m.match_type} />
                  {m.category === 'batallon' && <span style={badgeStyle('rgba(156,39,176,0.15)', colors.purple)}>COMUNIDAD BATALLON</span>}
                  {m._fromAlliance && <span style={badgeStyle('rgba(79,195,247,0.15)', colors.info)}>DE TU ALIANZA</span>}
                  {(m.match_type === 'duel' || m.alliance_a_id || m.alliance_b_id) && <span style={badgeStyle('rgba(255,143,0,0.15)', colors.accent)}>⚔️ VS DE ALIANZAS</span>}
                </div>
                <h3 style={{ color: colors.text, margin: '0 0 4px' }}>{m.name}{al ? ` [${al.tag}]` : ''}</h3>
                {al && (
                  <div style={{ marginBottom: 4 }}>
                    <VerificationBadge status={al.verification_status} />
                  </div>
                )}
                {m.image_url ? <div style={{ margin: '0 -16px 10px', height: 110, backgroundImage: `url(${m.image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} /> : null}
                <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>
                  📅 {matchDateLabel(m)} | Max: {m.max_players ?? '-'}
                  {m.map_name ? ` | 🗺️ ${m.map_name}` : ''}
                  {m.game_speed ? ` | ⏩ ${m.game_speed}` : ''}
                </p>
              </Link>
            </Reveal>
          );
        })}
        {eventsVisible.map((ev, i) => {
          const rooms = (eventRooms.get(ev.id) ?? []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
          return (
            <Reveal key={ev.id} delay={Math.min(filtered.length + i, 8) * 40}>
              <div id={ev.slug ?? slugify(ev.name, 'evento')} className="ah-glow-hover" style={{
                display: 'block', borderRadius: 12, padding: 16,
                background: colors.cardAlt, border: `1px solid rgba(255,193,7,0.35)`,
              }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  <span style={badgeStyle('rgba(255,193,7,0.15)', '#ffd54f')}>🏆 EVENTO</span>
                  <span style={badgeStyle('rgba(79,195,247,0.15)', colors.info)}>
                    👥 {ev.registered_players}{ev.max_players ? `/${ev.max_players}` : ''} · {ev.room_count} {ev.room_count === 1 ? 'sala' : 'salas'}
                  </span>
                </div>
                <h3 style={{ color: colors.text, margin: '0 0 4px' }}>{ev.name}</h3>
                <p style={{ margin: '0 0 8px' }}>
                  <ShareLinkButton small url={`${absoluteUrl('/partidas')}#${ev.slug ?? slugify(ev.name, 'evento')}`} title={`${ev.name} · AllianceHub`} label="🔗 Compartir evento" />
                </p>
                {ev.description ? <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 8px' }}>{ev.description.length > 140 ? ev.description.slice(0, 140) + '…' : ev.description}</p> : null}
                {rooms.map((r) => {
                  const st = STATUS_COLORS[r.status] ?? { bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' };
                  return (
                    <Link key={r.id} to={matchPath(r)} style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8,
                      padding: '6px 10px', marginBottom: 6, borderRadius: 8, textDecoration: 'none',
                      background: 'rgba(255,255,255,0.03)', border: `1px solid ${colors.border}`,
                    }}>
                      <span style={{ color: colors.text, fontSize: 13, fontWeight: 600 }}>{r.name}</span>
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span style={{ color: colors.muted, fontSize: 11 }}>👥 {data?.confirmedByMatch.get(r.id) ?? 0}{r.max_players ? `/${r.max_players}` : ''}</span>
                        <span style={badgeStyle(st.bg, st.color)}>{STATUS_LABELS[r.status] ?? r.status}</span>
                      </span>
                    </Link>
                  );
                })}
              </div>
            </Reveal>
          );
        })}
        {externalVisible.map((g, i) => {
          const rooms = roomsByExternal.get(g.id) ?? [];
          return (
            <Reveal key={g.id} delay={Math.min(filtered.length + eventsVisible.length + i, 8) * 40}>
              <div id={g.slug ?? slugify(g.title, 'evento')} className="ah-glow-hover" style={{
                display: 'block', borderRadius: 12, padding: 16,
                background: colors.cardAlt, border: `1px solid rgba(129,199,132,0.35)`,
              }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  <span style={badgeStyle('rgba(129,199,132,0.15)', colors.success)}>🤝 TORNEO ALIADO</span>
                  {rooms.length > 0 && (
                    <span style={badgeStyle('rgba(79,195,247,0.15)', colors.info)}>🗝 {rooms.length} {rooms.length === 1 ? 'sala' : 'salas'}</span>
                  )}
                </div>
                {g.subtitle ? <p style={{ color: colors.accent, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 4px' }}>{g.subtitle}</p> : null}
                <h3 style={{ color: colors.text, margin: '0 0 4px' }}>{g.title}</h3>
                <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 6px' }}>
                  {[g.start_date, g.end_date].filter(Boolean).map((d) => formatDate(d)).filter(Boolean).join(' — ')}
                </p>
                {rooms.slice(0, 4).map((r, ri) => {
                  const meta = ROOM_STATUS_META[r.status] ?? ROOM_STATUS_META.upcoming;
                  return (
                    <div key={ri} style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8,
                      padding: '6px 10px', marginBottom: 6, borderRadius: 8,
                      background: 'rgba(255,255,255,0.03)', border: `1px solid ${colors.border}`,
                    }}>
                      <span style={{ color: colors.text, fontSize: 13, fontWeight: 600 }}>{r.label || `Sala ${ri + 1}`}</span>
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span style={{ color: colors.muted, fontSize: 11 }}>👥 {r.registered_players}{r.max_players ? `/${r.max_players}` : ''}</span>
                        <span style={badgeStyle(meta.bg, meta.color)}>{meta.label}</span>
                      </span>
                    </div>
                  );
                })}
                {rooms.length > 4 && <p style={{ color: colors.muted, fontSize: 11, margin: '2px 0 6px' }}>+{rooms.length - 4} salas más…</p>}
                {g.description ? <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 8px' }}>{g.description.length > 140 ? g.description.slice(0, 140) + '…' : g.description}</p> : null}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <a href={g.contact_url || BATALLON_URL} target="_blank" rel="noopener noreferrer" style={{ ...styles.btnPrimary, display: 'inline-block', padding: '6px 12px', textDecoration: 'none', fontSize: 12 }}>
                    Contactar / Inscribirse
                  </a>
                  <ShareLinkButton small url={`${absoluteUrl('/partidas')}#${g.slug ?? slugify(g.title, 'evento')}`} title={`${g.title} · AllianceHub`} label="🔗 Compartir torneo" />
                </div>
              </div>
            </Reveal>
          );
        })}
      </div>
      {(data?.requests?.length ?? 0) > 0 && (
        <div style={{ marginTop: 32 }}>
          <h2 style={{ color: colors.text, fontSize: 18 }}>📨 Partidas propuestas por jugadores</h2>
          <p style={{ color: colors.muted, fontSize: 13 }}>Estas partidas están pendientes de validación por el staff. Cuando se aprueben aparecerán arriba para inscribirse.</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 16 }}>
            {data!.requests.map((r, i) => (
              <Reveal key={r.id} delay={Math.min(i, 8) * 40}>
                <div style={{
                  display: 'block', borderRadius: 12, padding: 16,
                  background: colors.cardAlt, border: `1px dashed ${colors.border}`,
                }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                    <span style={badgeStyle('rgba(255,193,7,0.15)', '#ffd54f')}>⏳ Pendiente de validación</span>
                    <MatchTypeBadge typeId={r.match_type} />
                  </div>
                  <h3 style={{ color: colors.text, margin: '0 0 4px' }}>{r.name}</h3>
                  {r.description && <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 6px' }}>{r.description.length > 140 ? r.description.slice(0, 140) + '…' : r.description}</p>}
                  <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>{formatDate(r.created_at)} | Max: {r.max_players ?? '-'}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
