import { useState } from 'react';
import { Link } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import { useApi } from '../../hooks/useApi';
import { usePlayerSession, useAnyPlayerId } from '../../lib/playerSession';
import { colors, styles } from '../../theme';
import { formatDate, STATUS_LABELS, STATUS_COLORS, TYPE_LABELS, badgeStyle } from '../../lib/format';
import { MatchTypeBadge } from '../../lib/matchTypes';
import Loader from '../../components/Loader';
import EmptyState from '../../components/EmptyState';
import Reveal from '../../components/Reveal';
import PushToggle from '../../components/PushToggle';
import { VerificationBadge } from '../../components/Badge';

type Match = {
  id: string; name: string; status: string; match_type: string | null;
  category: string | null; alliance_id: string | null; max_players: number | null;
  created_at: string; _fromAlliance?: boolean;
};
type MatchRequest = {
  id: string; name: string; description: string | null; match_type: string | null;
  max_players: number | null; status: string; created_at: string;
};
type Alliance = { id: string; name: string; tag: string; verification_status: string | null };
type ExternalGame = {
  id: string; title: string; subtitle: string; description: string;
  contact_url: string; start_date: string | null; end_date: string | null;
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

  const { data, loading, error, reload } = useApi<{ matches: Match[]; alliances: Alliance[]; requests: MatchRequest[]; externals: ExternalGame[] }>(async () => {
    const [{ data: pub, error: e1 }, { data: als, error: e2 }, { data: req, error: e3 }, { data: ext, error: e4 }] = await Promise.all([
      publicDb.from('public_matches_view').select('id, name, status, match_type, category, alliance_id, max_players, created_at').order('created_at', { ascending: false }).limit(50),
      publicDb.from('alliances').select('id, name, tag, verification_status'),
      publicDb.from('public_match_requests_view').select('id, name, description, match_type, max_players, status, created_at').order('created_at', { ascending: false }).limit(20),
      // Torneo aliado Batallon Supremay: republicado via partner-game-sync.
      publicDb.from('external_games').select('id, title, subtitle, description, contact_url, start_date, end_date')
        .eq('source', 'batallon').eq('published', true).order('start_date', { ascending: false }).limit(20),
    ]);
    if (e1) throw new Error(e1.message);
    if (e2) throw new Error(e2.message);
    if (e3) throw new Error(e3.message);
    if (e4) throw new Error(e4.message);
    const matches = [...((pub as Match[] | null) ?? [])];

    // Partidas de la alianza del jugador (append, sin duplicar)
    const pid = session?.playerId ?? Number(localStorage.getItem('ah2_player_id'));
    if (pid) {
      try {
        const { data: player } = await publicDb.from('players').select('id, current_alliance_id').eq('id', pid).maybeSingle();
        if (player?.current_alliance_id) {
          const { data: am } = await publicDb.from('matches')
            .select('id, name, status, match_type, category, alliance_id, max_players, created_at')
            .eq('alliance_id', player.current_alliance_id)
            .order('created_at', { ascending: false }).limit(50);
          const seen = new Set(matches.map((m) => m.id));
          ((am as Match[] | null) ?? []).forEach((m) => {
            if (!seen.has(m.id)) matches.push({ ...m, _fromAlliance: true });
          });
        }
      } catch { /* fallo silencioso: solo publicas, como el v1 */ }
    }
    return { matches, alliances: (als as Alliance[]) ?? [], requests: (req as MatchRequest[]) ?? [], externals: (ext as ExternalGame[]) ?? [] };
  }, [session?.playerId]);

  const alliances = new Map((data?.alliances ?? []).map((a) => [a.id, a]));
  const filtered = (data?.matches ?? []).filter((m) => filter === 'all' || (m.category ?? 'alliance_hub') === filter);
  // Las del torneo aliado aparecen en 'Todas' y en 'Batallon'; en 'Alliance Hub' no.
  const externalVisible = filter !== 'alliance_hub' ? (data?.externals ?? []) : [];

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
      {error && <p style={{ color: colors.danger }}>{error} <button onClick={reload} style={{ ...styles.btnGhost, marginLeft: 8 }}>Reintentar</button></p>}
      {loading && <Loader />}
      {!loading && filtered.length === 0 && externalVisible.length === 0 && <EmptyState message="No hay partidas registradas" />}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 16 }}>
        {filtered.map((m, i) => {
          const al = m.alliance_id ? alliances.get(m.alliance_id) : null;
          const st = STATUS_COLORS[m.status] ?? { bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' };
          return (
            <Reveal key={m.id} delay={Math.min(i, 8) * 40}>
              <Link to={`/partidas/${m.id}`} className="ah-glow-hover" style={{
                display: 'block', borderRadius: 12, padding: 16, textDecoration: 'none',
                background: colors.cardAlt, border: `1px solid ${colors.border}`,
              }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  <span style={badgeStyle(st.bg, st.color)}>{STATUS_LABELS[m.status] ?? m.status}</span>
                  <MatchTypeBadge typeId={m.match_type} />
                  {m.category === 'batallon' && <span style={badgeStyle('rgba(156,39,176,0.15)', colors.purple)}>COMUNIDAD BATALLON</span>}
                  {m._fromAlliance && <span style={badgeStyle('rgba(79,195,247,0.15)', colors.info)}>DE TU ALIANZA</span>}
                </div>
                <h3 style={{ color: colors.text, margin: '0 0 4px' }}>{m.name}{al ? ` [${al.tag}]` : ''}</h3>
                {al && (
                  <div style={{ marginBottom: 4 }}>
                    <VerificationBadge status={al.verification_status} />
                  </div>
                )}
                <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>{formatDate(m.created_at)} | Max: {m.max_players ?? '-'}</p>
              </Link>
            </Reveal>
          );
        })}
        {externalVisible.map((g, i) => (
          <Reveal key={g.id} delay={Math.min(filtered.length + i, 8) * 40}>
            <a href={g.contact_url || BATALLON_URL} target="_blank" rel="noopener noreferrer" className="ah-glow-hover" style={{
              display: 'block', borderRadius: 12, padding: 16, textDecoration: 'none',
              background: colors.cardAlt, border: `1px solid rgba(129,199,132,0.35)`,
            }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                <span style={badgeStyle('rgba(129,199,132,0.15)', colors.success)}>🤝 TORNEO ALIADO</span>
              </div>
              {g.subtitle ? <p style={{ color: colors.accent, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 4px' }}>{g.subtitle}</p> : null}
              <h3 style={{ color: colors.text, margin: '0 0 4px' }}>{g.title}</h3>
              <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 4px' }}>
                {[g.start_date, g.end_date].filter(Boolean).map((d) => formatDate(d)).filter(Boolean).join(' — ')}
              </p>
              {g.description ? <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>{g.description.length > 140 ? g.description.slice(0, 140) + '…' : g.description}</p> : null}
            </a>
          </Reveal>
        ))}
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
