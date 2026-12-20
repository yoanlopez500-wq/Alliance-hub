import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { publicAnonDb as publicDb, getSessionToken } from '../../lib/api';
import { useApi } from '../../hooks/useApi';
import { usePlayerSession } from '../../lib/playerSession';
import {
  getSanctionSummary, isPlayerSanctioned, hasRuleConsent, setRuleConsent,
  type PlayerSanctionState,
} from '../../lib/sanctions';
import { compareMatchResults } from '../../lib/ranking';
import { colors, styles } from '../../theme';
import { formatDate, STATUS_LABELS, STATUS_COLORS, TYPE_LABELS, badgeStyle } from '../../lib/format';
import { MatchTypeBadge, useMatchTypes } from '../../lib/matchTypes';
import Loader from '../../components/Loader';
import MatchQuestions from '../match/MatchQuestions';
import { ResponsiblesCard } from '../match/MatchResponsibles';
import DataTable from '../../components/DataTable';
import Button from '../../components/Button';
import RulesBlocksView from '../../components/RulesBlocksView';
import Reveal from '../../components/Reveal';
import ShareLinkButton from '../../components/ShareLinkButton';
import { DuelCard } from '../../components/PublicDuels';
import { duelSlug, fetchPublicDuels, type PublicDuel } from '../../lib/publicDuels';
import { absoluteUrl, isUuid, matchPath, playerPath, slugSegment } from '../../lib/slugs';
import { buildRuleBlocks } from '../../lib/rulesAcceptance';
import TransparencySection from '../match/TransparencySection';

type Match = {
  id: string; slug: string | null; name: string; description: string | null; status: string;
  match_type: string | null; category: string | null; alliance_id: string | null;
  alliance_a_id: string | null; alliance_b_id: string | null;
  is_private: boolean; winners_declared: boolean;
  requires_approval: boolean; has_password?: boolean; has_game_id?: boolean;
  max_players: number | null; created_at: string;
  csv_imported: boolean; is_official: boolean;
  use_global_rules: boolean; rules_alliance_id: string | null; custom_rules_text: string | null;
  use_teams: boolean; duo_mode: boolean; duo_closed: boolean;
  starts_at: string | null; image_url: string | null;
};
type Team = { id: string; name: string; color: string | null; sort_order: number; max_members: number | null };
type TeamMember = { team_id: string; player_id: number; provisional?: boolean };
type Alliance = { id: string; name: string; tag: string };

/**
 * Partida (puerto de game.js v1): header, gate de privacidad por token,
 * gate de reglas (consentimiento local) antes de mostrar credenciales,
 * veredicto de sancion, ganadores/podium, registrados y resultados
 * con desempate determinista.
 */
export default function GamePage() {
  // La ruta acepta slug con nombre (/partidas/torneo-de-las-aguilas),
  // el uuid viejo (redirige al slug) y el slug de un duelo público
  // (/partidas/<retador>-vs-<oponente>).
  const { id: param = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlToken = searchParams.get('token');
  // El token de partida privada no se queda en la URL visible: al
  // aterrizar se guarda en sessionStorage y se limpia de la barra.
  const shareToken = urlToken
    || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`ah_token_${param}`) : null);
  const { session } = usePlayerSession();
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentScroll, setConsentScroll] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);
  const [copied, setCopied] = useState(false);
  const { types: matchTypesList } = useMatchTypes();

  const { data, loading, error, reload } = useApi<{
    match: Match; alliances: Record<string, Alliance>; me: {
      regStatus: string | null; player: PlayerSanctionState | null;
    }; ruleBlocks: { heading: string; content: string }[];
      teams: Team[]; teamMembers: TeamMember[]; teamNames: Record<number, string>; teamRegs: number[];
    creds: { game_id: string | null; password: string | null } | null;
  } | { private: true } | { duel: PublicDuel }>(async () => {
    // Credenciales (game_id/password/share_token) NO se leen de la tabla:
    // salen solo por RPC match_credentials con control por ID en servidor.
    const cols = 'id, slug, name, description, status, match_type, category, alliance_id, alliance_a_id, alliance_b_id, is_private, winners_declared, requires_approval, max_players, created_at, csv_imported, is_official, use_global_rules, rules_alliance_id, custom_rules_text, use_teams, duo_mode, duo_closed, starts_at, image_url';
    const { data: match, error: matchError } = await publicDb.from('matches').select(cols)
      .eq(isUuid(param) ? 'id' : 'slug', isUuid(param) ? param : param.toLowerCase())
      .maybeSingle();
    if (matchError) throw new Error(`Error cargando la partida: ${matchError.message}`);
    if (!match) {
      // ¿Es el slug de un duelo público entre alianzas?
      if (!isUuid(param)) {
        const duels = await fetchPublicDuels();
        const duel = duels.find((d) => duelSlug(d) === param.toLowerCase());
        if (duel) return { duel };
      }
      throw new Error('Partida no encontrada');
    }
    const m = match as Match;
    const { data: access } = await publicDb.rpc('match_access_check', {
      p_match_id: m.id, p_share_token: shareToken,
    });
    m.has_password = !!(access as any)?.has_password;
    m.has_game_id = !!(access as any)?.has_game_id;
    if (m.is_private && !(access as any)?.access_ok) return { private: true };

    const ids = [m.alliance_id, m.alliance_a_id, m.alliance_b_id].filter(Boolean) as string[];
    const alliances: Record<string, Alliance> = {};
    if (ids.length) {
      const { data: als } = await publicDb.from('alliances').select('id, name, tag').in('id', ids);
      (als as Alliance[] | null)?.forEach((a) => { alliances[a.id] = a; });
    }

    const pid = session?.playerId ?? null;
    let me = { regStatus: null as string | null, player: null as PlayerSanctionState | null };
    if (pid) {
      const [{ data: reg }, { data: player }] = await Promise.all([
        publicDb.from('match_registrations').select('status').eq('match_id', m.id).eq('player_id', pid).maybeSingle(),
        publicDb.from('players').select('status, banned_until, suspended_until, suspension_reason').eq('id', pid).maybeSingle(),
      ]);
      me = { regStatus: reg?.status ?? null, player: (player as PlayerSanctionState | null) ?? null };
    }

    const cfg = m as Match;
    const ruleBlocks = buildRuleBlocks({
      useGlobalRules: cfg.use_global_rules,
      allianceName: cfg.rules_alliance_id ? alliances[cfg.rules_alliance_id]?.name : null,
      rulesAllianceId: cfg.rules_alliance_id,
      customRulesText: cfg.custom_rules_text,
    });

    // Credenciales solo si inscrito, sin sanción vigente y reglas aceptadas;
    // el servidor vuelve a comprobar ID + inscripción + sanción en el RPC.
    let creds: { game_id: string | null; password: string | null } | null = null;
    const fingerprint = ruleBlocks.map((b) => `${b.heading}\n${b.content}`).join('\n---\n');
    const regOk = me.regStatus === 'confirmed' || me.regStatus === 'approved';
    if (pid && regOk && !isPlayerSanctioned(me.player)
        && hasRuleConsent(pid, m.id, fingerprint) && getSessionToken()) {
      const { data: credData } = await publicDb.rpc('match_credentials', {
        p_match_id: m.id, p_token: getSessionToken(), p_share_token: shareToken,
      });
      creds = (credData as typeof creds) ?? null;
    }

    // Equipos de la partida (si el staff los activo)
    let teams: Team[] = [];
    let teamMembers: TeamMember[] = [];
    let teamNames: Record<number, string> = {};
    let teamRegs: number[] = [];
    if (cfg.use_teams) {
      const [{ data: t }, { data: tm }] = await Promise.all([
        publicDb.from('match_teams').select('id, name, color, sort_order, max_members').eq('match_id', m.id).order('sort_order'),
        publicDb.from('match_team_members').select('team_id, player_id').eq('match_id', m.id),
      ]);
      teams = (t as Team[] | null) ?? [];
      teamMembers = (tm as TeamMember[] | null) ?? [];
      const { data: regs } = await publicDb.from('match_registrations').select('player_id,status,provisional_team_id').eq('match_id', m.id).in('status', ['confirmed', 'approved', 'pending']);
      const regRows = (regs as { player_id:number;status:string;provisional_team_id:string|null }[]|null) ?? [];
      teamRegs = regRows.filter(r=>r.status!=='pending').map(r=>r.player_id);
      regRows.filter(r=>r.status==='pending'&&r.provisional_team_id).forEach(r=>teamMembers.push({team_id:r.provisional_team_id!,player_id:r.player_id,provisional:true}));
      const ids = [...new Set([...teamMembers.map((x) => x.player_id), ...teamRegs])];
      if (ids.length) {
        const { data: ps } = await publicDb.from('players').select('id, current_username').in('id', ids);
        (ps as { id: number; current_username: string | null }[] | null)?.forEach((p) => { teamNames[p.id] = p.current_username ?? `#${p.id}`; });
      }
    }
    return { match: m, alliances, me, ruleBlocks, teams, teamMembers, teamNames, teamRegs, creds };
  }, [param, session?.playerId]);

  // Canonical: uuid viejo -> slug; token -> sessionStorage y fuera de la URL.
  const loadedMatch = data && 'match' in data ? data.match : null;
  useEffect(() => {
    if (!loadedMatch) return;
    if (urlToken) {
      try {
        sessionStorage.setItem(`ah_token_${loadedMatch.slug ?? loadedMatch.id}`, urlToken);
        sessionStorage.setItem(`ah_token_${loadedMatch.id}`, urlToken);
      } catch { /* noop */ }
    }
    const canonical = matchPath(loadedMatch);
    if (param !== slugSegment(loadedMatch) || urlToken) {
      navigate(canonical, { replace: true });
    }
  }, [loadedMatch, param, urlToken, navigate]);

  if (loading) return <Loader />;
  if (error) return (
    <div style={{ textAlign: 'center', padding: '48px 0' }}>
      <p style={{ color: colors.danger }}>{String(error)}</p>
      <Button onClick={() => reload()}>Reintentar</Button>
    </div>
  );
  if (!data) return null;
  if ('duel' in data) {
    const duel = data.duel;
    return (
      <div style={{ maxWidth: 720, margin: '0 auto' }}>
        <p style={{ color: colors.muted, fontSize: 13, margin: '0 0 8px' }}>
          <Link to="/partidas" style={{ color: colors.accent, fontWeight: 700, textDecoration: 'none' }}>
            ← Partidas y duelos
          </Link>
        </p>
        <h1 style={{ color: colors.text, margin: '0 0 16px', overflowWrap: 'anywhere' }}>
          ⚔️ {duel.challenger_name} <span style={{ color: colors.accent }}>vs</span> {duel.opponent_name}
        </h1>
        <DuelCard duel={duel} highlighted />
        <p style={{ color: colors.muted, fontSize: 13, marginTop: 16 }}>
          Duelo entre alianzas confirmadas. La gestión (retar, responder,
          alineación y resultado) vive en el Panel de Alianzas.
        </p>
      </div>
    );
  }
  if ('private' in data) {
    return (
      <div style={{ textAlign: 'center', padding: '48px 0' }}>
        <div style={{ fontSize: 32, marginBottom: 12 }}>🔒</div>
        <h2 style={{ color: colors.danger }}>Partida Privada</h2>
        <p style={{ color: colors.muted }}>Necesitas un enlace de invitacion.</p>
        <Link to="/partidas" style={{ color: colors.accent, fontWeight: 700 }}>&larr; Volver</Link>
      </div>
    );
  }

  const { match: m, alliances, me, ruleBlocks, teams, teamMembers, teamNames, teamRegs, creds } = data;
  const matchId = m.id;
  const pid = session?.playerId ?? null;
  // Huella del documento de reglas: si el staff cambia las reglas de la partida,
  // el consentimiento previo queda invalidado y hay que re-aceptar.
  const rulesFingerprint = ruleBlocks.map((b) => `${b.heading}\n${b.content}`).join('\n---\n');
  const sanctioned = isPlayerSanctioned(me.player);
  const summary = getSanctionSummary(me.player);
  const confirmed = me.regStatus === 'confirmed' || me.regStatus === 'approved';
  const isRegistered = !!me.regStatus;

  // Texto listo para copiar y pegar e invitar amigos por Discord/WhatsApp.
  const typeNames = new Map((matchTypesList ?? []).map((t) => [t.id, t.name]));
  async function shareMatch(match: Match, typeLabel: string | null | undefined) {
    const regUrl = match.is_private
      ? null
      : `${window.location.origin}/registro?match=${slugSegment(match)}`;
    const lines = [
      `⚔️ ${match.name} — AllianceHub`,
      typeLabel ? `Tipo: ${typeLabel}` : null,
      match.max_players ? `Máx. jugadores: ${match.max_players}` : null,
      match.description ? `\n${match.description}` : null,
      regUrl ? `\nApúntate aquí: ${regUrl}` : '\nPide el enlace de invitación al organizador.',
    ].filter(Boolean);
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback para navegadores sin clipboard API en contexto seguro
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  let allianceLabel = '🌐 Global';
  if (m.match_type === 'internal' && m.alliance_id && alliances[m.alliance_id]) {
    const a = alliances[m.alliance_id];
    allianceLabel = `🚩 ${a.name} [${a.tag}]`;
  } else if (m.match_type === 'duel' && m.alliance_a_id && m.alliance_b_id && alliances[m.alliance_a_id] && alliances[m.alliance_b_id]) {
    allianceLabel = `⚔️ ${alliances[m.alliance_a_id].name} vs ${alliances[m.alliance_b_id].name}`;
  }

  const showCredentials = !sanctioned && confirmed;
  const showWaiting = !sanctioned && me.regStatus === 'pending';
  const hasConsent = pid ? hasRuleConsent(pid, matchId, rulesFingerprint) : false;
  const gidClean = String(creds?.game_id || '').trim();
  const joinUrl = /^\d{5,}$/.test(gidClean) ? `https://www.supremacy1914.es/game.php?bust=1#/game_info/:gameID=${gidClean}` : null;

  return (
    <div>
      <Reveal>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {(() => {
            const st = STATUS_COLORS[m.status] ?? { bg: 'rgba(255,193,7,0.15)', color: '#ffd54f' };
            return <span style={badgeStyle(st.bg, st.color)}>{STATUS_LABELS[m.status] ?? m.status}</span>;
          })()}
          <MatchTypeBadge typeId={m.match_type} />
          {m.is_official && <span style={badgeStyle('rgba(255,213,79,0.15)', '#ffd54f')} title="Arbitrada por el staff de AllianceHub: cuenta en el ranking oficial">🏛 Oficial</span>}
          {(m.has_password) && <span style={badgeStyle('rgba(255,193,7,0.15)', '#ffd54f')} title="Esta partida tiene contraseña: la verás al registrarte (o en la ficha si ya estás dentro)">🔒 con contraseña</span>}
          {m.requires_approval && <span style={badgeStyle('rgba(255,193,7,0.15)', '#ffd54f')} title="Tu registro debe ser aprobado por el staff antes de darte acceso">👁 con aprobación</span>}
          {m.winners_declared && <span style={badgeStyle('rgba(255,235,59,0.15)', '#ffee58')}>🏆 Ganadores</span>}
        </div>
        {m.image_url && <img src={m.image_url} alt="" style={{ width: '100%', borderRadius: 12, marginBottom: 12, display: 'block' }} />}
        <h1 style={{ color: colors.text, margin: '0 0 4px' }}>{m.name}</h1>
        {m.description && <p style={{ color: colors.muted, margin: '0 0 8px', whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{m.description}</p>}
        <p style={{ color: colors.muted, fontSize: 13 }}>
          📅 {m.starts_at ? new Date(m.starts_at).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/New_York' }) : formatDate(m.created_at)} | {allianceLabel} | 👥 Max {m.max_players}{m.duo_mode ? ' · 👥 Dúos' : ''}{m.duo_closed ? ' · 🔒 Dúos cerrados' : ''}
        </p>
        <div style={{ marginTop: 12 }}>
          {m.status === 'open' && !isRegistered && !session && (
            <Link to={`/login?redirect=${encodeURIComponent(`/registro?match=${slugSegment(m)}`)}`}><Button>Identifícate para registrarte</Button></Link>
          )}
          {m.status === 'open' && !isRegistered && session && (
            <Link to={`/registro?match=${slugSegment(m)}`}><Button>Registrarme</Button></Link>
          )}
          {confirmed && <span style={badgeStyle('rgba(76,175,80,0.15)', colors.success)}>✓ Registrado</span>}{' '}
          {me.regStatus === 'pending' && <span style={badgeStyle('rgba(255,193,7,0.15)', '#ffd54f')}>✅ Enlistado provisional · verificación final pendiente</span>}
          {session && (
            <button onClick={() => shareMatch(m, typeNames.get(m.match_type ?? '') ?? m.match_type)} style={{ ...styles.btnGhost, marginLeft: 8 }}>
              {copied ? '✓ Copiado' : '📋 Copiar invitación'}
            </button>
          )}
          {!m.is_private && (
            <span style={{ marginLeft: 8 }}>
              <ShareLinkButton url={absoluteUrl(matchPath(m))} title={`${m.name} · AllianceHub`} label="🔗 Compartir partida" />
            </span>
          )}
        </div>
      </Reveal>

      {sanctioned && (
        <div style={{ ...styles.card, marginTop: 20, textAlign: 'center', borderColor: colors.danger }}>
          <div style={{ fontSize: 36, marginBottom: 8 }}>🚫</div>
          <h2 style={{ color: colors.danger, margin: 0 }}>Cuenta restringida</h2>
          <p style={{ color: colors.muted }}>{summary.reason || 'Has recibido una sancion.'}</p>
          <p style={{ color: '#ffd54f' }}>Tiempo restante: {summary.remainingText || 'permanente'}</p>
        </div>
      )}

      {showCredentials && (
        <div style={{ ...styles.card, marginTop: 20 }} className="ah-glow">
          <h3 style={{ color: colors.text, marginTop: 0 }}>🔑 Credenciales de la partida</h3>
          {hasConsent ? (
            <>
              <p style={{ color: colors.muted }}>ID de partida: <strong style={{ color: colors.text }}>{creds?.game_id || '---'}</strong></p>
              <p style={{ color: colors.muted }}>Contraseña: <strong style={{ color: colors.text }}>{creds?.password || '---'}</strong></p>
              {joinUrl && <a href={joinUrl} target="_blank" rel="noreferrer"><Button>Abrir en Supremacy 1914</Button></a>}
            </>
          ) : (
            <>
              <p style={{ color: colors.muted }}>Debes aceptar el reglamento para ver las credenciales.</p>
              <Button onClick={() => setConsentOpen(true)}>Leer reglamento y aceptar</Button>
            </>
          )}
        </div>
      )}
      {showWaiting && (
        <div style={{ ...styles.card, marginTop: 20 }}>
          <p style={{ color: '#ffd54f', margin: 0 }}>✅ Ya estás en la plantilla provisional: abajo ves tu equipo y tus rivales. Falta la verificación final de un admin/líder; al confirmarte se desbloquea la contraseña. El provisional no ocupa cupo oficial.</p>
        </div>
      )}
      {confirmed && !sanctioned && (
        <div style={{ marginTop: 16 }}>
          <Link to={`/reportar?match_id=${m.id}`} style={{ color: colors.accent, fontWeight: 700 }}>🚨 Reportar jugador de esta partida</Link>
        </div>
      )}
      <div style={{ marginTop: 8 }}>
        <Link to="/reglas" style={{ color: colors.muted }}>📜 Ver reglamento</Link>
      </div>

      {m.winners_declared && <Winners matchId={matchId} />}
      {m.use_teams && m.duo_mode && (
        <DuosBlock matchId={matchId} teams={teams} members={teamMembers} names={teamNames}
          regs={teamRegs} myPlayerId={pid} canPick={!sanctioned && confirmed && !m.duo_closed}
          closed={m.duo_closed} reload={reload} />
      )}
      {m.use_teams && !m.duo_mode && (
        <TeamsBlock
          matchId={matchId}
          teams={teams}
          members={teamMembers}
          names={teamNames}
          regs={teamRegs}
          myPlayerId={pid}
          canPick={!sanctioned && confirmed}
          reload={reload}
        />
      )}
      <div style={{ ...styles.card, marginTop: 20 }}>
        <h3 style={{ color: colors.text, marginTop: 0 }}>❓ Dudas y contactos</h3>
        <ResponsiblesCard matchId={matchId} />
        <MatchQuestions matchId={matchId} matchOpen={m.status === 'open'} canModerate={false} />
      </div>
      <Registrations matchId={matchId} />
      <Results matchId={matchId} csvImported={m.csv_imported} />
      <TransparencySection matchId={matchId} myPlayerId={pid} registered={confirmed} />

      {consentOpen && pid && (
        <RuleGateModal
          blocks={ruleBlocks}
          scrolled={consentScroll}
          onScroll={() => setConsentScroll(true)}
          checked={consentChecked}
          onCheck={setConsentChecked}
          onCancel={() => setConsentOpen(false)}
          onConfirm={() => { setRuleConsent(pid, matchId, rulesFingerprint); setConsentOpen(false); reload(); }}
        />
      )}
    </div>
  );
}

function Winners({ matchId }: { matchId: string }) {
  const { data, loading } = useApi(async () => {
    const [{ data: winners }, { data: regs }] = await Promise.all([
      publicDb.from('public_match_winners_view').select('match_id, player_id, current_username, position').eq('match_id', matchId).order('position', { ascending: true }),
      publicDb.from('match_registrations').select('player_id').eq('match_id', matchId),
    ]);
    const valid = new Set(((regs as { player_id: number }[] | null) ?? []).map((r) => r.player_id));
    return ((winners as { player_id: number; current_username?: string; position: number }[] | null) ?? [])
      .filter((w) => valid.has(w.player_id));
  }, [matchId]);
  if (loading || !data || data.length === 0) return null;
  const medals = ['🥇', '🥈', '🥉'];
  const stylesPodium = [
    'rgba(255,235,59,0.1)', 'rgba(255,255,255,0.04)', 'rgba(255,143,0,0.1)',
  ];
  return (
    <Reveal>
      <div style={{ ...styles.card, marginTop: 24 }}>
        <h3 style={{ color: colors.text, marginTop: 0 }}>🏆 Ganadores</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
          {data.slice(0, 3).map((w, i) => (
            <div key={w.player_id} style={{ borderRadius: 10, padding: 16, textAlign: 'center', background: stylesPodium[i], border: `1px solid ${colors.border}` }}>
              <div style={{ fontSize: 28 }}>{medals[i]}</div>
              <p style={{ fontSize: 11, fontWeight: 700, color: colors.muted, margin: '4px 0' }}>{i + 1} Lugar</p>
              <p style={{ color: colors.text, fontWeight: 700, margin: 0 }}>{w.current_username || `Jugador ${w.player_id}`}</p>
            </div>
          ))}
        </div>
      </div>
    </Reveal>
  );
}

function Registrations({ matchId }: { matchId: string }) {
  type Reg = { id: number; player_id: number; username?: string; slug?: string | null; nation?: string; registered_at: string };
  const { data, loading } = useApi<Reg[]>(async () => {
    const { data: regs, error } = await publicDb.from('match_registrations')
      .select('player_id, nation, registered_at')
      .eq('match_id', matchId).in('status', ['confirmed', 'approved'])
      .order('registered_at', { ascending: false });
    if (error) throw new Error(error.message);
    const list = ((regs as Reg[] | null) ?? []).map((r) => ({ ...r, id: r.player_id }));
    // match_registrations no tiene username (ni FK a players): lookup en players como hace el v1.
    const ids = list.map((r) => r.player_id).filter(Boolean);
    if (ids.length === 0) return list;
    const { data: players } = await publicDb.from('players').select('id, current_username, slug').in('id', ids);
    const byId = new Map(((players as { id: number; current_username: string; slug: string | null }[] | null) ?? []).map((p) => [p.id, p]));
    return list.map((r) => ({ ...r, username: byId.get(r.player_id)?.current_username, slug: byId.get(r.player_id)?.slug ?? null }));
  }, [matchId]);
  if (loading || !data || data.length === 0) return null;
  return (
    <Reveal>
      <div style={{ marginTop: 24 }}>
        <h3 style={{ color: colors.text }}>✅ Registrados</h3>
        <DataTable<Reg>
          rows={data}
          columns={[
            { key: 'player', header: 'Jugador', render: (r) => <Link to={playerPath({ id: r.player_id, slug: r.slug })} style={{ color: colors.accent }}>{r.username || `Jugador ${r.player_id}`}</Link> },
            { key: 'nation', header: 'Nacion', render: (r) => <span style={{ color: colors.muted }}>{r.nation || '-'}</span> },
          ]}
        />
      </div>
    </Reveal>
  );
}

type Result = { id: number; player_id: number; username?: string; slug?: string | null; nation?: string; kills: number; deaths: number; kd_ratio: number };

function Results({ matchId, csvImported }: { matchId: string; csvImported: boolean }) {
  const { data, loading } = useAsyncResults(matchId, csvImported);
  if (!csvImported) {
    return <div style={{ marginTop: 24 }}><EmptyNotice text="Resultados no registrados todavia" /></div>;
  }
  if (loading) return <Loader />;
  if (!data || data.length === 0) return <EmptyNotice text="Resultados no registrados todavia" />;

  return (
    <Reveal>
      <div style={{ marginTop: 24 }}>
        <h3 style={{ color: colors.text }}>📊 Resultados</h3>
        <DataTable<Result>
          rows={data}
          columns={[
            { key: 'pos', header: '#', render: (r) => <PosCell row={r} rows={data} /> },
            { key: 'nation', header: 'Nacion', render: (r) => <span style={{ color: colors.muted }}>{r.nation || '-'}</span> },
            { key: 'player', header: 'Jugador', render: (r) => <Link to={playerPath({ id: r.player_id, slug: r.slug })} style={{ color: colors.accent }}>{r.username}</Link> },
            { key: 'kills', header: 'Bajas', render: (r) => <span style={{ color: colors.success, fontWeight: 700, display: 'block', textAlign: 'right' }}>{(r.kills || 0).toLocaleString()}</span> },
            { key: 'deaths', header: 'Muertes', render: (r) => <span style={{ color: colors.danger, display: 'block', textAlign: 'right' }}>{(r.deaths || 0).toLocaleString()}</span> },
            { key: 'kd', header: 'K/D', render: (r) => <span style={{ color: (r.kd_ratio || 0) >= 1 ? colors.success : '#ffd54f', fontWeight: 700, display: 'block', textAlign: 'right' }}>{r.kd_ratio || 0}</span> },
          ]}
        />
      </div>
    </Reveal>
  );
}

function useAsyncResults(matchId: string, csvImported: boolean) {
  return useApi<(Result & { username: string })[]>(async () => {
    if (!csvImported) return [];
    const [{ data: results }, { data: regs }] = await Promise.all([
      publicDb.from('match_results').select('player_id, nation, kills, deaths, kd_ratio').eq('match_id', matchId).order('kd_ratio', { ascending: false }),
      publicDb.from('match_registrations').select('player_id').eq('match_id', matchId),
    ]);
    const rows = ((results as Result[] | null) ?? []).map((r) => ({ ...r, id: r.player_id }));
    if (rows.length === 0) return [];
    const ids = [...new Set(rows.map((r) => r.player_id))];
    const { data: players } = await publicDb.from('public_players_view').select('id, current_username, slug').in('id', ids);
    const byId = new Map(((players as { id: number; current_username: string; slug: string | null }[] | null) ?? []).map((p) => [p.id, p]));
    return rows
      .map((r) => ({ ...r, username: byId.get(r.player_id)?.current_username || '?', slug: byId.get(r.player_id)?.slug ?? null }))
      .sort(compareMatchResults((r) => (r as Result).username || ''));
  }, [matchId, csvImported]);
}

function PosCell({ row, rows }: { row: { player_id: number }; rows: { player_id: number }[] }) {
  const idx = rows.findIndex((r) => r.player_id === row.player_id);
  return <span style={{ color: idx < 3 ? '#ffee58' : colors.muted, fontWeight: 700 }}>{idx + 1}</span>;
}

function EmptyNotice({ text }: { text: string }) {
  return (
    <div style={{ textAlign: 'center', padding: '24px 16px', color: colors.muted, border: `1px dashed ${colors.border}`, borderRadius: 12 }}>
      {text}
    </div>
  );
}

function RuleGateModal({
  blocks, scrolled, onScroll, checked, onCheck, onCancel, onConfirm,
}: {
  blocks: { heading: string; content: string }[];
  scrolled: boolean;
  onScroll: () => void;
  checked: boolean;
  onCheck: (v: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Cuando cambian los bloques (llegan async), re-evaluar si hay overflow:
  // sin overflow => scrolled automatico, si no el boton quedaria bloqueado.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight <= el.clientHeight + 20) onScroll();
  }, [blocks, onScroll]);
  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 100,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }} onClick={onCancel}>
      <div style={{ ...styles.card, maxWidth: 560, width: '100%', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ color: colors.text, marginTop: 0 }}>📜 Reglamento de la partida</h3>
        <div
          ref={(el) => {
            scrollRef.current = el;
            // Fix: si el documento cabe sin scroll (reglas cortas), el evento
            // onScroll jamas dispara y el boton quedaba bloqueado. Al montar,
            // si no hay overflow se considera "leido hasta el final".
            if (el && el.scrollHeight <= el.clientHeight + 20) onScroll();
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop + el.clientHeight >= el.scrollHeight - 20) onScroll();
          }}
          style={{ overflowY: 'auto', flex: 1, minHeight: 200, color: colors.muted, fontSize: 14, lineHeight: 1.6, paddingRight: 6 }}
        >
          <RulesBlocksView blocks={blocks} />
          <p style={{ marginBottom: 0 }}>Marca la casilla para aceptar las reglas generales de AllianceHub y, si las hay, las de la alianza y las exclusivas de este evento.</p>
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '12px 0', color: colors.text, fontSize: 14 }}>
          <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} />
          Acepto las reglas generales y las de este evento
        </label>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
          <Button disabled={!checked} onClick={onConfirm}>Aceptar y continuar</Button>
        </div>
      </div>
    </div>
  );
}

// ---- Bloque de equipos de la partida (lectura publica; auto-gestion del jugador) ----
function TeamsBlock({ matchId, teams, members, names, regs, myPlayerId, canPick, reload }: {
  matchId: string;
  teams: { id: string; name: string; color: string | null; sort_order: number; max_members: number | null }[];
  members: TeamMember[];
  names: Record<number, string>;
  regs: number[];
  myPlayerId: number | null;
  canPick: boolean;
  reload: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [inviteTarget, setInviteTarget] = useState('');
  const [inviteMsg, setInviteMsg] = useState('');
  const myTeam = myPlayerId ? members.find((x) => x.player_id === myPlayerId)?.team_id ?? null : null;

  async function invite(teamId: string) {
    const token = getSessionToken();
    const target = Number(inviteTarget);
    if (!token || !target) return;
    setBusy(true);
    const { error } = await publicDb.rpc('player_invite_to_team', { p_match_id: matchId, p_team_id: teamId, p_target_player_id: target, p_token: token });
    setBusy(false);
    if (error) window.alert(error.message);
    else {
      setInviteMsg(`✓ ${names[target] ?? `#${target}`} añadido a tu equipo`);
      setInviteTarget('');
      setTimeout(() => setInviteMsg(''), 2500);
    }
    reload();
  }

  async function join(teamId: string) {
    const token = getSessionToken();
    if (!token) return;
    setBusy(true);
    const { error } = await publicDb.rpc('player_join_team', { p_match_id: matchId, p_team_id: teamId, p_token: token });
    setBusy(false);
    if (error) window.alert(error.message);
    reload();
  }
  async function leave() {
    const token = getSessionToken();
    if (!token) return;
    setBusy(true);
    const { error } = await publicDb.rpc('player_leave_team', { p_match_id: matchId, p_token: token });
    setBusy(false);
    if (error) window.alert(error.message);
    reload();
  }

  return (
    <div style={{ ...styles.card, marginTop: 20 }}>
      <h3 style={{ color: colors.text, marginTop: 0 }}>🛡 Equipos</h3>
      {teams.length === 0 && <p style={{ color: colors.muted, margin: 0 }}>Los equipos de esta partida aún no se han configurado.</p>}
      {teams.map((t) => {
        const roster = members.filter((x) => x.team_id === t.id); const official = roster.filter(x=>!x.provisional); const provisional = roster.filter(x=>x.provisional);
        const full = t.max_members !== null && roster.filter(x=>!x.provisional).length >= t.max_members;
        return (
          <div key={t.id} style={{ marginBottom: 12, padding: 10, borderRadius: 8, background: colors.bg, border: `1px solid ${full ? colors.warning : colors.border}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <strong style={{ flex: 1, color: colors.text, fontSize: 14 }}>
                {t.color ? <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: t.color, marginRight: 6 }} /> : null}
                {t.name}
                <span style={{ fontWeight: 400, color: full ? colors.warning : colors.muted }}> · {official.length}{t.max_members !== null ? `/${t.max_members}` : ''}{provisional.length ? ` + ${provisional.length} provisional${provisional.length>1?'es':''}` : ''}{full ? ' (lleno)' : ''}</span>
              </strong>
              {canPick && myTeam !== t.id && (
                <Button disabled={busy || full} onClick={() => join(t.id)} style={{ padding: '4px 10px', fontSize: 12 }}>
                  {myTeam ? 'Cambiarme aquí' : 'Unirme'}
                </Button>
              )}
              {canPick && myTeam === t.id && (
                <Button variant="ghost" disabled={busy} onClick={leave} style={{ padding: '4px 10px', fontSize: 12 }}>Salir del equipo</Button>
              )}
            </div>
            {roster.length === 0 && <p style={{ margin: 0, fontSize: 13, color: colors.muted }}>Sin miembros todavía.</p>}
            {roster.map((x) => (
              <p key={x.player_id} style={{ margin: '0 0 3px', fontSize: 13, color: colors.text }}>
                • {names[x.player_id] ?? `#${x.player_id}`}{myPlayerId === x.player_id ? ' (tú)' : ''}{x.provisional ? ' ⏳ provisional' : ''}
              </p>
            ))}
            {canPick && myTeam === t.id && (() => {
              const teamed = new Set(members.map((x) => x.player_id));
              const candidates = regs.filter((pid) => !teamed.has(pid) && pid !== myPlayerId);
              return (
                <div style={{ marginTop: 8, paddingTop: 8, borderTop: `1px dashed ${colors.border}` }}>
                  {inviteMsg && <p style={{ margin: '0 0 6px', fontSize: 12, color: colors.success }}>{inviteMsg}</p>}
                  {candidates.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 12, color: colors.muted }}>No quedan jugadores registrados sin equipo para invitar.</p>
                  ) : (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <select value={inviteTarget} onChange={(e) => setInviteTarget(e.target.value)} style={{ ...styles.input, flex: 1, minWidth: 140, marginBottom: 0, padding: '6px 8px', fontSize: 12 }}>
                        <option value="">Invitar a un jugador…</option>
                        {candidates.map((pid) => <option key={pid} value={String(pid)}>{names[pid] ?? `#${pid}`}</option>)}
                      </select>
                      <Button disabled={busy || !inviteTarget || full} onClick={() => invite(t.id)} style={{ padding: '4px 10px', fontSize: 12 }}>Invitar</Button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        );
      })}
      {canPick && !myTeam && <p style={{ fontSize: 12, color: colors.muted, margin: '4px 0 0' }}>Elige tu equipo con "Unirme". Puedes cambiarte hasta que la partida empiece.</p>}
    </div>
  );
}

// ---- Dúos: solicitud + confirmación del compañero (nadie entra sin aceptar) ----
type DuoRequest = { id: string; from_player_id: number; to_player_id: number };
function DuosBlock({ matchId, teams, members, names, regs, myPlayerId, canPick, closed, reload }: {
  matchId: string;
  teams: { id: string; name: string }[];
  members: TeamMember[];
  names: Record<number, string>;
  regs: number[];
  myPlayerId: number | null;
  canPick: boolean;
  closed: boolean;
  reload: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState('');
  const [msg, setMsg] = useState('');
  const [requests, setRequests] = useState<DuoRequest[]>([]);
  const roster = (tid: string) => members.filter((x) => x.team_id === tid).map((x) => x.player_id);
  const complete = teams.filter((t) => roster(t.id).length >= 2);
  const incomplete = teams.filter((t) => roster(t.id).length === 1);
  const teamed = new Set(members.map((x) => x.player_id));
  const solo = regs.filter((pid) => !teamed.has(pid));
  const myTeam = myPlayerId ? members.find((x) => x.player_id === myPlayerId)?.team_id ?? null : null;
  const myComplete = myTeam ? roster(myTeam).length >= 2 : false;
  const name = (pid: number) => names[pid] ?? `#${pid}`;

  useEffect(() => {
    const token = getSessionToken();
    if (!token || !myPlayerId) return;
    publicDb.rpc('player_duo_requests', { p_match_id: matchId, p_token: token })
      .then(({ data }) => setRequests((data as DuoRequest[] | null) ?? []));
  }, [matchId, myPlayerId, members.length]);

  async function act(fn: () => PromiseLike<{ error: { message: string } | null }>, ok: string) {
    setBusy(true); setMsg('');
    const { error } = await fn();
    setBusy(false);
    if (error) window.alert(error.message); else setMsg(ok);
    reload();
  }
  const candidates = regs.filter((pid) => pid !== myPlayerId
    && !(teamed.has(pid) && roster(members.find((x) => x.player_id === pid)!.team_id).length >= 2));

  return (
    <div style={{ ...styles.card, marginTop: 20 }}>
      <h3 style={{ color: colors.text, marginTop: 0 }}>👥 Dúos · {complete.length} completos · {incomplete.length + solo.length} buscando</h3>
      <p style={{ color: colors.muted, fontSize: 13, marginTop: 0 }}>
        Inscríbete solo y queda en «Buscando dúo», o envía solicitud a tu compañero: el dúo se confirma solo cuando él acepta. Nadie puede meterte en un dúo sin tu confirmación.
        {closed ? ' 🔒 Inscripciones de dúos cerradas por la organización.' : ''}
      </p>
      {msg && <p style={{ color: colors.success, fontSize: 13 }}>{msg}</p>}
      {requests.map((r) => (
        <div key={r.id} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', padding: 10, marginBottom: 8, borderRadius: 8, border: `1px solid ${colors.warning}` }}>
          {r.to_player_id === myPlayerId ? (
            <>
              <span style={{ flex: 1, fontSize: 13, color: colors.text }}>🤝 <strong>{name(r.from_player_id)}</strong> quiere ser tu dúo</span>
              <Button disabled={busy || closed} onClick={() => act(() => publicDb.rpc('player_duo_respond', { p_request_id: r.id, p_accept: true, p_token: getSessionToken() }), '✓ ¡Dúo confirmado!')} style={{ padding: '6px 12px', fontSize: 12 }}>Aceptar</Button>
              <Button variant="ghost" disabled={busy} onClick={() => act(() => publicDb.rpc('player_duo_respond', { p_request_id: r.id, p_accept: false, p_token: getSessionToken() }), 'Solicitud rechazada')} style={{ padding: '6px 12px', fontSize: 12 }}>Rechazar</Button>
            </>
          ) : (
            <>
              <span style={{ flex: 1, fontSize: 13, color: colors.muted }}>⏳ Esperando que <strong>{name(r.to_player_id)}</strong> confirme tu solicitud</span>
              <Button variant="ghost" disabled={busy} onClick={() => act(() => publicDb.rpc('player_duo_cancel', { p_request_id: r.id, p_token: getSessionToken() }), 'Solicitud cancelada')} style={{ padding: '6px 12px', fontSize: 12 }}>Cancelar</Button>
            </>
          )}
        </div>
      ))}
      {canPick && !myComplete && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          <select value={target} onChange={(e) => setTarget(e.target.value)} style={{ ...styles.input, flex: 1, minWidth: 180, marginBottom: 0 }}>
            <option value="">Elige a tu compañero de dúo…</option>
            {candidates.map((pid) => <option key={pid} value={String(pid)}>{name(pid)}{teamed.has(pid) ? ' (dúo incompleto)' : ' (buscando dúo)'}</option>)}
          </select>
          <Button disabled={busy || !target} onClick={() => act(() => publicDb.rpc('player_duo_request', { p_match_id: matchId, p_target_player_id: Number(target), p_token: getSessionToken() }), '✓ Solicitud enviada: falta que tu compañero acepte')}>
            Enviar solicitud
          </Button>
          {myTeam && <Button variant="ghost" disabled={busy} onClick={() => act(() => publicDb.rpc('player_leave_team', { p_match_id: matchId, p_token: getSessionToken() }), 'Saliste del dúo')}>Salir de mi dúo</Button>}
        </div>
      )}
      {complete.length > 0 && <h4 style={{ color: colors.success, margin: '10px 0 6px', fontSize: 13 }}>✅ Dúos completos</h4>}
      {complete.map((t) => (
        <p key={t.id} style={{ margin: '0 0 4px', fontSize: 13, color: colors.text }}>
          👑 <strong>{t.name}</strong>: {roster(t.id).map(name).join(' + ')}
        </p>
      ))}
      {(incomplete.length > 0 || solo.length > 0) && <h4 style={{ color: colors.warning, margin: '12px 0 6px', fontSize: 13 }}>🔎 Buscando dúo</h4>}
      {incomplete.map((t) => (
        <p key={t.id} style={{ margin: '0 0 4px', fontSize: 13, color: colors.muted }}>• {name(roster(t.id)[0])} <span>({t.name}, 1/2)</span></p>
      ))}
      {solo.map((pid) => (
        <p key={pid} style={{ margin: '0 0 4px', fontSize: 13, color: colors.muted }}>• {name(pid)}{pid === myPlayerId ? ' (tú)' : ''}</p>
      ))}
      {regs.length === 0 && <p style={{ color: colors.muted, fontSize: 13 }}>Aún no hay inscritos. Sé el primer imperio.</p>}
    </div>
  );
}
