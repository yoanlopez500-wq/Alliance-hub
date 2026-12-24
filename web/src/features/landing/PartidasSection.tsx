import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import { colors, styles } from '../../theme';
import { matchDateLabel, STATUS_LABELS, STATUS_COLORS, TYPE_LABELS, badgeStyle } from '../../lib/format';
import Reveal from '../../components/Reveal';
import { VerificationBadge } from '../../components/Badge';
import { matchPath } from '../../lib/slugs';

// Seccion "Partidas" alta del landing: el nucleo de AllianceHub a la vista,
// encima de las estadisticas. Dos fuentes:
// - Partidas de AllianceHub: public_matches_view (abiertas primero, luego
//   en curso; nunca finalizadas ni borradores).
// - Partidas del torneo aliado Batallon Supremacy: external_games
//   (publicadas via la edge function partner-game-sync; el game_id NUNCA
//   esta en esta tabla: vive en external_game_data, sin acceso anon).
// Si no hay nada visible, la seccion no se renderiza.

interface Match {
  id: string;
  slug: string | null;
  name: string;
  status: string;
  match_type: string | null;
  category: string | null;
  alliance_id: string | null;
  max_players: number | null;
  created_at: string;
  event_id?: string | null;
  starts_at?: string | null; starts_mode?: string | null;
  starts_label?: string | null; map_name?: string | null;
  game_speed?: string | null; image_url?: string | null;
}

interface Alliance { id: string; name: string; tag: string; verification_status: string | null }

interface ExternalGame {
  id: string;
  slug: string | null;
  title: string;
  subtitle: string;
  description: string;
  rules: string[];
  image_url: string;
  contact_url: string;
  start_date: string | null;
  end_date: string | null;
}

const STATUS_ORDER: Record<string, number> = { open: 0, in_progress: 1 };

interface ExternalRoom {
  external_game_id: string; label: string; status: string;
  max_players: number | null; registered_players: number; sort_order: number;
}
interface MatchEvent {
  id: string; name: string; description: string;
  start_date: string | null; end_date: string | null; status: string;
  room_count: number; max_players: number | null; registered_players: number;
}
const ROOM_STATUS_META: Record<string, { label: string; bg: string; color: string }> = {
  upcoming: { label: 'Próxima', bg: 'rgba(79,195,247,0.15)', color: colors.info },
  open: { label: 'Inscripciones', bg: 'rgba(129,199,132,0.15)', color: colors.success },
  in_progress: { label: 'En curso', bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' },
  finished: { label: 'Finalizada', bg: 'rgba(158,158,158,0.15)', color: colors.muted },
};

// Web del torneo aliado (boton por defecto cuando el evento no trae contact_url).
const BATALLON_URL = 'https://batallonsupremacy.web.app';

function fmtDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function PartidasSection() {
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [externals, setExternals] = useState<ExternalGame[] | null>(null);
  const [alliances, setAlliances] = useState<Record<string, Alliance>>({});
  const [events, setEvents] = useState<MatchEvent[] | null>(null);
  const [eventRooms, setEventRooms] = useState<Record<string, Match[]>>({});
  const [externalRooms, setExternalRooms] = useState<Record<string, ExternalRoom[]>>({});

  useEffect(() => {
    (async () => {
      try {
        const [{ data: pub }, { data: als }, { data: ext }, { data: xrooms }, { data: evs }] = await Promise.all([
          publicDb.from('public_matches_view')
            .select('id, slug, name, status, match_type, category, alliance_id, max_players, created_at, event_id, starts_at, starts_mode, starts_label, map_name, game_speed, image_url')
            .order('created_at', { ascending: false })
            .limit(50),
          publicDb.from('alliances').select('id, name, tag, verification_status'),
          publicDb.from('external_games')
            .select('id, slug, title, subtitle, description, rules, image_url, contact_url, start_date, end_date')
            .eq('source', 'batallon')
            .order('start_date', { ascending: false })
            .limit(3),
          publicDb.from('external_event_matches_view').select('*'),
          publicDb.from('public_match_events_view').select('*').order('created_at', { ascending: false }).limit(6),
        ]);
        const all = (pub ?? []) as Match[];
        const roomsByEvent: Record<string, Match[]> = {};
        const loose = all.filter((m) => {
          if (!m.event_id) return true;
          (roomsByEvent[m.event_id] = roomsByEvent[m.event_id] ?? []).push(m);
          return false;
        });
        const visible = loose
          .filter((m) => m.status === 'open' || m.status === 'in_progress')
          .sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9))
          .slice(0, 6);
        setMatches(visible);
        setEventRooms(roomsByEvent);
        const map: Record<string, Alliance> = {};
        ((als ?? []) as Alliance[]).forEach((a) => { map[a.id] = a; });
        setAlliances(map);
        setExternals((ext as ExternalGame[]) ?? []);
        const xr: Record<string, ExternalRoom[]> = {};
        ((xrooms ?? []) as ExternalRoom[]).forEach((r) => { (xr[r.external_game_id] = xr[r.external_game_id] ?? []).push(r); });
        Object.values(xr).forEach((list) => list.sort((a, b) => a.sort_order - b.sort_order));
        setExternalRooms(xr);
        setEvents((evs as MatchEvent[]) ?? []);
      } catch (e) {
        console.error('[PartidasSection]', e);
        setMatches([]);
        setExternals([]);
        setEvents([]);
      }
    })();
  }, []);

  const total = (matches?.length ?? 0) + (externals?.length ?? 0) + (events?.length ?? 0);
  if (total === 0) return null;

  const cta: React.CSSProperties = {
    display: 'inline-block', padding: '15px 30px', borderRadius: 12, fontWeight: 800, fontSize: 16,
    textDecoration: 'none', background: colors.accentGradient, color: '#fff', transition: 'transform 0.15s',
  };

  return (
    <section style={{ padding: '56px 16px', borderTop: `1px solid ${colors.border}` }}>
      <div style={{ maxWidth: 960, margin: '0 auto' }}>
        <Reveal>
          <h2 style={{ fontSize: 28, textAlign: 'center', color: colors.text, margin: '0 0 8px' }}>⚔️ Partidas</h2>
          <p style={{ textAlign: 'center', color: colors.muted, margin: '0 auto 40px', maxWidth: 560 }}>
            Partidas organizadas en AllianceHub y torneos aliados republicados aqui. Inscribete y compite.
          </p>
        </Reveal>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20 }}>
          {(matches ?? []).map((m, i) => {
            const st = STATUS_COLORS[m.status] ?? { bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' };
            const al = m.alliance_id ? alliances[m.alliance_id] : null;
            return (
              <Reveal key={m.id} delay={i * 60}>
                <div style={{ ...styles.card, background: colors.bg, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} className="ah-glow-hover">
                  {m.image_url ? (
                    <div style={{ margin: '-16px -16px 14px', height: 140, backgroundImage: `url(${m.image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
                  ) : null}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                    <span style={badgeStyle(st.bg, st.color)}>{STATUS_LABELS[m.status] ?? m.status}</span>
                    {m.match_type ? <span style={badgeStyle('rgba(255,143,0,0.15)', colors.accent)}>{TYPE_LABELS[m.match_type] ?? m.match_type}</span> : null}
                  </div>
                  <h3 style={{ fontSize: 18, fontWeight: 800, color: colors.text, margin: '0 0 8px' }}>{m.name}</h3>
                  {al ? <div style={{ fontSize: 12, color: colors.muted, marginBottom: 8 }}>🏴 {al.tag} · {al.name} <VerificationBadge status={al.verification_status} /></div> : null}
                  <div style={{ flex: 1 }} />
                  <div style={{ fontSize: 12, color: colors.muted, marginBottom: 8 }}>
                    📅 {matchDateLabel(m)}
                    {m.map_name ? ` · 🗺️ ${m.map_name}` : ''}
                    {m.game_speed ? ` · ⏩ ${m.game_speed}` : ''}
                  </div>
                  {m.max_players ? <div style={{ fontSize: 12, color: colors.muted, marginBottom: 12 }}>👥 Hasta {m.max_players} jugadores</div> : null}
                  <Link to={matchPath(m)} style={{ alignSelf: 'flex-start', padding: '10px 18px', borderRadius: 10, fontSize: 13, fontWeight: 700, textDecoration: 'none', background: colors.accentGradient, color: '#fff' }}>
                    Ver partida →
                  </Link>
                </div>
              </Reveal>
            );
          })}
          {(events ?? []).map((ev, i) => {
            const rooms = (eventRooms[ev.id] ?? []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
            return (
              <Reveal key={ev.id} delay={(matches?.length ?? 0) * 60 + i * 60}>
                <div style={{ ...styles.card, background: colors.bg, height: '100%', display: 'flex', flexDirection: 'column', border: '1px solid rgba(255,193,7,0.35)' }} className="ah-glow-hover">
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                    <span style={badgeStyle('rgba(255,193,7,0.15)', '#ffd54f')}>🏆 Evento</span>
                    <span style={badgeStyle('rgba(79,195,247,0.15)', colors.info)}>
                      👥 {ev.registered_players}{ev.max_players ? `/${ev.max_players}` : ''} · {ev.room_count} {ev.room_count === 1 ? 'sala' : 'salas'}
                    </span>
                  </div>
                  <h3 style={{ fontSize: 18, fontWeight: 800, color: colors.text, margin: '0 0 8px' }}>{ev.name}</h3>
                  {ev.description ? <p style={{ fontSize: 13, color: colors.muted, margin: '0 0 12px', lineHeight: 1.6, flex: 1 }}>{ev.description.length > 160 ? ev.description.slice(0, 160) + '…' : ev.description}</p> : <div style={{ flex: 1 }} />}
                  {rooms.slice(0, 4).map((r) => {
                    const st = STATUS_COLORS[r.status] ?? { bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' };
                    return (
                      <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 10px', marginBottom: 6, borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: `1px solid ${colors.border}` }}>
                        <span style={{ color: colors.text, fontSize: 13, fontWeight: 600 }}>{r.name}</span>
                        <span style={badgeStyle(st.bg, st.color)}>{STATUS_LABELS[r.status] ?? r.status}</span>
                      </div>
                    );
                  })}
                  <Link to="/partidas" style={{ alignSelf: 'flex-start', marginTop: 4, padding: '10px 18px', borderRadius: 10, fontSize: 13, fontWeight: 700, textDecoration: 'none', background: colors.accentGradient, color: '#fff' }}>
                    Ver salas →
                  </Link>
                </div>
              </Reveal>
            );
          })}
          {(externals ?? []).map((g, i) => {
            const dates = [fmtDate(g.start_date), fmtDate(g.end_date)].filter(Boolean).join(' — ');
            const rooms = externalRooms[g.id] ?? [];
            return (
              <Reveal key={g.id} delay={(matches?.length ?? 0) * 60 + (events?.length ?? 0) * 60 + i * 60}>
                <div style={{ ...styles.card, background: colors.bg, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} className="ah-glow-hover">
                  {g.image_url ? (
                    <div style={{ margin: '-16px -16px 14px', height: 140, backgroundImage: `url(${g.image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
                  ) : null}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                    <span style={badgeStyle('rgba(129,199,132,0.15)', colors.success)}>🤝 Torneo aliado</span>
                    {rooms.length > 0 && (
                      <span style={badgeStyle('rgba(79,195,247,0.15)', colors.info)}>🗝 {rooms.length} {rooms.length === 1 ? 'sala' : 'salas'}</span>
                    )}
                  </div>
                  {g.subtitle ? <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: colors.accent, marginBottom: 6 }}>{g.subtitle}</div> : null}
                  <h3 style={{ fontSize: 18, fontWeight: 800, color: colors.text, margin: '0 0 8px' }}>{g.title}</h3>
                  {dates ? <div style={{ fontSize: 12, color: colors.muted, marginBottom: 8 }}>📅 {dates}</div> : null}
                  <p style={{ fontSize: 13, color: colors.muted, margin: '0 0 12px', lineHeight: 1.6, flex: 1 }}>{g.description}</p>
                  {rooms.slice(0, 4).map((r, ri) => {
                    const meta = ROOM_STATUS_META[r.status] ?? ROOM_STATUS_META.upcoming;
                    return (
                      <div key={ri} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 10px', marginBottom: 6, borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: `1px solid ${colors.border}` }}>
                        <span style={{ color: colors.text, fontSize: 13, fontWeight: 600 }}>{r.label || `Sala ${ri + 1}`}</span>
                        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <span style={{ color: colors.muted, fontSize: 11 }}>👥 {r.registered_players}{r.max_players ? `/${r.max_players}` : ''}</span>
                          <span style={badgeStyle(meta.bg, meta.color)}>{meta.label}</span>
                        </span>
                      </div>
                    );
                  })}
                  {Array.isArray(g.rules) && g.rules.length > 0 ? (
                    <ul style={{ margin: '0 0 14px', paddingLeft: 18, fontSize: 12, color: colors.muted, lineHeight: 1.7 }}>
                      {g.rules.slice(0, 4).map((r) => <li key={r}>{r}</li>)}
                    </ul>
                  ) : null}
                  {/* Enlace especifico del evento; si no vino, el boton por
                      defecto lleva a la web del torneo aliado para que nadie
                      se quede sin a donde ir. */}
                  <a href={g.contact_url || BATALLON_URL} target="_blank" rel="noopener noreferrer" style={{ alignSelf: 'flex-start', padding: '10px 18px', borderRadius: 10, fontSize: 13, fontWeight: 700, textDecoration: 'none', background: colors.accentGradient, color: '#fff' }}>
                    {g.contact_url ? 'Inscribirse / Contacto' : 'Ver en Batallon Supremacy →'}
                  </a>
                </div>
              </Reveal>
            );
          })}
        </div>
        <Reveal>
          <div style={{ textAlign: 'center', marginTop: 36 }}>
            <Link to="/partidas" style={cta}>Ver todas las partidas →</Link>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
