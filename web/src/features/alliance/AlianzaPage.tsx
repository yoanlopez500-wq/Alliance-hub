import { useEffect, useState } from 'react';
import { matchDateLabel, STATUS_LABELS } from '../../lib/format';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { publicDb, edgeCallAuthed, fetchMe, type Me } from '../../lib/api';
import { useApi } from '../../hooks/useApi';
import { usePlayerSession } from '../../lib/playerSession';
import { isStaffRole, useAdmin } from '../../lib/admin';
import Loader from '../../components/Loader';
import Badge, { VerificationBadge } from '../../components/Badge';
import Button from '../../components/Button';
import { Select, TextArea } from '../../components/Field';
import { uploadEvidenceFiles } from '../../lib/image';
import { MatchTypeBadge } from '../../lib/matchTypes';
import Section from '../../components/Section';
import { PrestigeBadgeList } from '../../components/PrestigeBadge';
import type { PrestigeDefinition } from '../../lib/prestige';
import { colors, styles } from '../../theme';
import { fetchPublicSlugForAlliance } from '../../lib/publicAlliancePage';
import ShareLinkButton from '../../components/ShareLinkButton';
import { absoluteUrl, alliancePath, isUuid, matchPath } from '../../lib/slugs';

type Alliance = {
  id: string; slug: string | null; name: string; tag: string; description: string | null;
  verification_status: string | null;
  profile: {
    banner_url?: string | null; logo_url?: string | null; accent_color?: string;
    welcome_text?: string | null;
    community_links?: { type: string; label: string; url: string }[];
  } | null;
};

type Membership = { id: string; alliance_id: string; status: string };

const COMMUNITY_COLORS: Record<string, string> = {
  whatsapp: '#25d366', discord: '#5865f2', telegram: '#229ed9', web: colors.muted, // colores de marca (whatsapp/discord/telegram)
};

/**
 * Perfil publico de alianza (v2): hero, comunidad, tablon (suyo + global),
 * reglamento propio, partidas y miembros. Lectura publica via anon key.
 * Con sesion de jugador permite solicitar entrada a la alianza.
 */
export default function AlianzaPage() {
  // Acepta slug con nombre (/alianzas/los-guerreros-aguila) y el
  // uuid viejo (redirige al slug).
  const { id: param = '' } = useParams();
  const navigate = useNavigate();
  const [resolved, setResolved] = useState<{ id: string; slug: string | null } | null>(
    isUuid(param) ? { id: param, slug: null } : null,
  );
  const [resolveFailed, setResolveFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await publicDb.from('alliances').select('id, slug')
        .eq(isUuid(param) ? 'id' : 'slug', isUuid(param) ? param : param.toLowerCase())
        .maybeSingle();
      if (cancelled) return;
      if (!data) { setResolveFailed(true); return; }
      const row = data as { id: string; slug: string | null };
      setResolved(row);
      if (row.slug && param !== row.slug) {
        navigate(alliancePath(row), { replace: true });
      }
    })().catch(() => { if (!cancelled) setResolveFailed(true); });
    return () => { cancelled = true; };
  }, [param, navigate]);
  const id = resolved?.id ?? '';
  const { session } = usePlayerSession();
  const { admin } = useAdmin();
  const playerId = session?.playerId ?? null;
  const [joining, setJoining] = useState(false);
  const [joinMsg, setJoinMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  // Reclamo de usurpacion/duplicado (auto-registro): solo un lider de OTRA
  // alianza (o staff) puede reclamar. No da permisos, solo abre el reclamo.
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimType, setClaimType] = useState<'usurpation' | 'duplicate'>('usurpation');
  const [claimNotes, setClaimNotes] = useState('');
  const [claimFiles, setClaimFiles] = useState<File[]>([]);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimMsg, setClaimMsg] = useState('');
  const canClaim = !!admin && !!admin.alliance_id && admin.alliance_id !== id;

  // Acceso a la administracion de ESTA alianza (boton «Administrar»): solo
  // quien la gestiona — su lider, un co-lider o staff vinculado a ella.
  // El lider/staff va al panel de lider; el co-lider (oficial sin fila
  // admin) a «Gestion de mi alianza».
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    fetchMe().then(setMe).catch(() => setMe(null));
  }, []);
  // Pagina publica con slug vanity (/a/<slug>), si la alianza confirmada la tiene.
  const [publicSlug, setPublicSlug] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    fetchPublicSlugForAlliance(id)
      .then((slug) => { if (!cancelled) setPublicSlug(slug); })
      .catch(() => { if (!cancelled) setPublicSlug(null); });
    return () => { cancelled = true; };
  }, [id]);
  const isOwnLeader = admin?.role === 'alliance_leader' && admin?.alliance_id === id;
  const isOwnColeader = me?.officerRole === 'co_leader' && me?.managedAllianceId === id;
  const isStaffOfThis = isStaffRole(admin?.role) && admin?.alliance_id === id;
  const canManage = isOwnLeader || isOwnColeader || isStaffOfThis;
  const manageTo = isOwnColeader && !isOwnLeader && !isStaffOfThis ? '/oficial/alianza' : '/admin/leader-dashboard';

  const { data, loading, error } = useApi(async () => {
    const [a, ann, rules, members, matches, flags, claims] = await Promise.all([
      publicDb.from('alliances').select('id, slug, name, tag, description, profile, verification_status').eq('id', id).single(),
      publicDb.from('public_alliance_announcements_view')
        .select('id, alliance_id, title, body, image_url, is_pinned, created_at')
        .or(`alliance_id.eq.${id},alliance_id.is.null`)
        .order('is_pinned', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(21),
      publicDb.from('rule_sections').select('id, title, content').eq('alliance_id', id).eq('is_active', true).order('order_index'),
      publicDb.from('alliance_memberships')
        .select('player_id, players:player_id(current_username)')
        .eq('alliance_id', id).eq('status', 'approved'),
      publicDb.from('public_matches_view').select('id, slug, name, match_type, status, starts_at, starts_mode, starts_label, map_name, game_speed, image_url').eq('alliance_id', id).limit(12),
      // Parecidos pendientes con esta alianza (en ambos sentidos).
      publicDb.from('alliance_similarity_flags')
        .select('id, alliance_id, similar_to_alliance_id, level, reason')
        .eq('status', 'pending')
        .or(`alliance_id.eq.${id},similar_to_alliance_id.eq.${id}`),
      publicDb.from('alliance_claims')
        .select('id').eq('target_alliance_id', id).in('status', ['open', 'under_review']).limit(1),
    ]);
    if (a.error) throw new Error(a.error.message);
    // Nombre de la alianza parecida (si el flag apunta hacia fuera).
    const flagRows = ((flags.data as { similar_to_alliance_id: string; alliance_id: string; level: string; reason: string | null }[]) ?? []);
    let similarName: string | null = null;
    let similarId: string | null = null;
    let similarSlug: string | null = null;
    const otherId = flagRows.map((f) => (f.alliance_id === id ? f.similar_to_alliance_id : f.alliance_id))[0];
    if (otherId) {
      const { data: other } = await publicDb.from('alliances').select('id, slug, name').eq('id', otherId).maybeSingle();
      similarName = (other as { name: string } | null)?.name ?? null;
      similarSlug = (other as { slug: string | null } | null)?.slug ?? null;
      similarId = otherId;
    }
    return {
      alliance: a.data as Alliance,
      announcements: ann.data ?? [],
      rules: rules.data ?? [],
      members: members.data ?? [],
      matches: matches.data ?? [],
      similarName,
      similarId,
      similarSlug,
      claimOpen: ((claims.data as unknown[]) ?? []).length > 0,
    };
  }, [id], { skip: !id });

  // Prestigios de alianza desbloqueados (evaluados en vivo por formula)
  const { data: prestiges } = useApi<PrestigeDefinition[]>(async () => {
    if (!id) return [];
    const { data, error: pErr } = await publicDb.rpc('alliance_prestiges', { p_alliance_id: id });
    if (pErr) return [];
    return (data ?? []) as PrestigeDefinition[];
  }, [id]);

  // Membresia del jugador para saber que boton mostrar (solo con sesion de jugador)
  const { data: membership, reload: reloadMembership } = useApi<Membership | null>(async () => {
    if (!playerId) return null;
    const { data: m, error: mErr } = await publicDb.from('alliance_memberships')
      .select('id, alliance_id, status')
      .eq('player_id', playerId)
      .order('requested_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (mErr) throw new Error(mErr.message);
    return (m as Membership) || null;
  }, [playerId], { skip: !playerId });

  async function requestJoin() {
    if (!playerId) return;
    setJoining(true);
    setJoinMsg(null);
    try {
      const { error: e } = await publicDb.from('alliance_memberships').insert({
        player_id: playerId,
        alliance_id: id,
        status: 'pending',
      });
      if (e) { setJoinMsg({ tone: 'err', text: e.message }); return; }
      setJoinMsg({ tone: 'ok', text: '¡Solicitud enviada! El líder la revisará pronto.' });
      reloadMembership();
    } finally {
      setJoining(false);
    }
  }

  if (resolveFailed) return <p style={{ color: colors.danger }}>Alianza no encontrada</p>;
  if (loading || !id) return <Loader />;
  if (error || !data) return <p style={{ color: colors.danger }}>{error ?? 'Alianza no encontrada'}</p>;

  const { alliance, announcements, rules, members, matches, similarName, similarId, similarSlug, claimOpen: hasOpenClaim } = data;
  const p = alliance.profile ?? {};
  const banner = p.banner_url;
  const logo = p.logo_url;
  const accent = /^#[0-9a-f]{6}$/i.test(p.accent_color ?? '') ? p.accent_color! : colors.accent;
  const links = (Array.isArray(p.community_links) ? p.community_links : []).filter((l) => l.url?.startsWith('https://'));

  // Widget de union (solo sesiones de jugador)
  const mine = membership?.alliance_id === alliance.id ? membership : null;
  const joinWidget = !playerId ? null : mine?.status === 'approved' ? (
    <span style={{
      background: 'rgba(129,199,132,0.15)', border: '1px solid #81c784', color: '#81c784',
      padding: '10px 16px', borderRadius: 10, fontSize: 14, fontWeight: 700,
    }}>✓ Eres miembro de esta alianza</span>
  ) : mine?.status === 'pending' ? (
    <span style={{
      background: 'rgba(255,213,79,0.12)', border: '1px solid #ffd54f', color: '#ffd54f',
      padding: '10px 16px', borderRadius: 10, fontSize: 14, fontWeight: 600,
    }}>⏳ Solicitud pendiente de aprobación</span>
  ) : membership && membership.status === 'pending' ? (
    <span style={{ color: colors.muted, fontSize: 13 }}>
      Ya tienes una solicitud pendiente en otra alianza. Cancela la anterior para pedir entrar aquí.
    </span>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
      <button
        onClick={requestJoin}
        disabled={joining}
        style={{
          ...styles.btnPrimary, border: 'none', cursor: 'pointer',
          opacity: joining ? 0.6 : 1, fontSize: 15, padding: '12px 22px', fontWeight: 700,
        }}
      >
        {joining ? 'Enviando…' : '🚩 Solicitar entrada'}
      </button>
      {joinMsg && (
        <span style={{ color: joinMsg.tone === 'ok' ? colors.success : colors.danger, fontSize: 13 }}>
          {joinMsg.text}
        </span>
      )}
    </div>
  );

  return (
    <div>
      <div style={{
        borderRadius: 16, overflow: 'hidden', border: `1px solid ${colors.border}`, marginBottom: 20,
        background: banner ? `center/cover url(${banner})` : colors.cardAlt,
        minHeight: 180, display: 'flex', alignItems: 'flex-end',
      }}>
        <div style={{
          width: '100%', padding: 20,
          background: 'linear-gradient(transparent, rgba(4,6,20,0.92))',
          display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap',
        }}>
          {logo && <img src={logo} alt={alliance.name} style={{ width: 64, height: 64, borderRadius: 12, border: `2px solid ${accent}` }} />}
          <div style={{ flex: 1, minWidth: 200 }}>
            <h1 style={{ margin: 0, color: '#fff' }}>{alliance.name}</h1>
            <p style={{ margin: '2px 0 0', color: colors.muted }}>[{alliance.tag}] · {members.length} miembros</p>
            <div style={{ marginTop: 8 }}>
              <VerificationBadge status={alliance.verification_status} claimOpen={hasOpenClaim} similarTo={similarName} />
            </div>
            {prestiges && prestiges.length > 0 && (
              <div style={{ marginTop: 8 }}><PrestigeBadgeList prestiges={prestiges} /></div>
            )}
            {p.welcome_text && <p style={{ margin: '6px 0 0', color: colors.text, fontSize: 14 }}>{p.welcome_text}</p>}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {links.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer" style={{
                background: COMMUNITY_COLORS[l.type] ?? colors.muted, color: '#fff',
                padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 700, textDecoration: 'none',
              }}>{l.label || l.type}</a>
            ))}
          </div>
          {joinWidget}
        </div>
      </div>

      {alliance.description && (
        <p style={{ color: colors.muted, marginTop: -8 }}>{alliance.description}</p>
      )}

      <p style={{ margin: '0 0 16px', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <ShareLinkButton
          url={absoluteUrl(publicSlug ? `/a/${publicSlug}` : alliancePath(alliance))}
          title={`${alliance.name} · AllianceHub`}
          label="🔗 Compartir alianza"
        />
        <span style={{ color: colors.muted, fontSize: 13, overflowWrap: 'anywhere' }}>
          alliancehub.app{publicSlug ? `/a/${publicSlug}` : alliancePath(alliance)}
        </span>
      </p>
      {publicSlug && (
        <p style={{ margin: '0 0 16px', fontSize: 14 }}>
          <Link to={`/a/${publicSlug}`} style={{ color: colors.accent, fontWeight: 800, textDecoration: 'none', overflowWrap: 'anywhere' }}>
            🌐 Página pública: alliancehub.app/a/{publicSlug}
          </Link>
        </p>
      )}

      {similarName && similarId && (
        <div style={{
          background: 'rgba(156,39,176,0.08)', border: `1px solid ${colors.purple}55`,
          borderRadius: 10, padding: '10px 14px', fontSize: 13, marginBottom: 16,
        }}>
          ⚠ Nombre similar a{' '}
          <Link to={alliancePath({ id: similarId, slug: similarSlug })} style={{ color: colors.accent, fontWeight: 700 }}>{similarName}</Link>.
          Revisa que sea la alianza que buscas.
        </div>
      )}

      {canManage && (
        <div style={{ marginBottom: 16 }}>
          <Link to={manageTo} style={{
            ...styles.btnPrimary, display: 'inline-block', textDecoration: 'none',
            padding: '10px 18px', borderRadius: 10, fontSize: 14, fontWeight: 700,
          }}>
            ⚙️ Administrar esta alianza
          </Link>
        </div>
      )}

      {canClaim && (
        <div style={{ marginBottom: 16 }}>
          <Button variant="ghost" style={{ fontSize: 13 }} onClick={() => { setClaimOpen(true); setClaimMsg(''); }}>
            🚩 Reclamar usurpación / Reportar duplicado
          </Button>
          <p style={{ fontSize: 12, color: colors.muted, margin: '6px 0 0' }}>
            Si esta alianza usa el nombre de la tuya o se hace pasar por ella, repórtalo con
            evidencia. El reclamo no da permisos: solo lo revisa el admin.
          </p>
        </div>
      )}

      {claimOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }} onClick={() => setClaimOpen(false)}>
          <div style={{ background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 16, padding: 24, maxWidth: 520, width: '100%', maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, color: colors.text }}>🚩 Reportar duplicado — {alliance.name}</h3>
            <p style={{ fontSize: 13, color: colors.muted, marginTop: -6 }}>
              El reclamo lo revisa el admin. No obtienes permisos por reclamar, y mientras esté
              abierto solo se congela la certificación y la transferencia de esta alianza.
            </p>
            <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Tipo</label>
            <Select value={claimType} onChange={(e) => setClaimType(e.target.value as 'usurpation' | 'duplicate')} style={{ width: '100%', marginBottom: 12 }}>
              <option value="usurpation">Usurpación — usa el nombre de mi alianza</option>
              <option value="duplicate">Duplicado — es la misma alianza dos veces</option>
            </Select>
            <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>¿Por qué crees que es usurpación? *</label>
            <TextArea value={claimNotes} onChange={(e) => setClaimNotes(e.target.value)} rows={3} style={{ width: '100%', marginBottom: 12 }} placeholder="Ej: mi alianza es Los Guerreros Águila desde 2022 y esta copia el nombre y el tag…" />
            <label style={{ display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 }}>Capturas de evidencia (máx. 4)</label>
            <input
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => setClaimFiles(Array.from(e.target.files || []).slice(0, 4))}
              style={{ width: '100%', marginBottom: 12, padding: 8 }}
            />
            {claimMsg && <p style={{ fontSize: 13, color: claimMsg.startsWith('✓') ? colors.success : colors.danger }}>{claimMsg}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button variant="ghost" onClick={() => setClaimOpen(false)}>Cancelar</Button>
              <Button
                disabled={claimBusy || !claimNotes.trim()}
                onClick={async () => {
                  setClaimBusy(true);
                  setClaimMsg('');
                  try {
                    let evidenceUrls: string[] = [];
                    if (claimFiles.length > 0) evidenceUrls = await uploadEvidenceFiles(claimFiles, 'claims');
                    await edgeCallAuthed('alliance-claims', {
                      action: 'create_claim',
                      type: claimType,
                      target_alliance_id: id,
                      notes: claimNotes.trim(),
                      evidence_urls: evidenceUrls,
                    });
                    setClaimMsg('✓ Reclamo enviado. El admin lo revisará.');
                    setClaimNotes('');
                    setClaimFiles([]);
                  } catch (e: any) {
                    setClaimMsg('Error: ' + (e.message || e));
                  } finally {
                    setClaimBusy(false);
                  }
                }}
              >{claimBusy ? 'Enviando…' : 'Enviar reclamo'}</Button>
            </div>
          </div>
        </div>
      )}

      <Section title="Tablón de anuncios">
        {announcements.length === 0 && <p style={{ color: colors.muted }}>Sin anuncios vigentes.</p>}
        {announcements.map((an: any) => (
          <div key={an.id} style={{ ...stylesCard, marginBottom: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
              {an.is_pinned && <Badge label="fijado" tone="internal_standard" />}
              {!an.alliance_id && <Badge label="AllianceHub" tone="global" />}
              <h3 style={{ margin: 0, color: '#fff', fontSize: 16 }}>{an.title}</h3>
            </div>
            {an.image_url && <img src={an.image_url} alt="" style={{ width: '100%', borderRadius: 8, marginBottom: 8 }} />}
            {an.body && <p style={{ color: colors.text, margin: 0, fontSize: 14, whiteSpace: 'pre-wrap' }}>{an.body}</p>}
          </div>
        ))}
      </Section>

      {rules.length > 0 && (
        <Section title="Reglamento de la alianza">
          {rules.map((r: any) => (
            <details key={r.id} style={{ ...stylesCard, marginBottom: 8 }}>
              <summary style={{ color: accent, fontWeight: 700, cursor: 'pointer' }}>{r.title}</summary>
              <p style={{ color: colors.text, fontSize: 14, whiteSpace: 'pre-wrap' }}>{r.content}</p>
            </details>
          ))}
        </Section>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
        <Section title={`Partidas (${matches.length})`}>
          {matches.map((m: any) => (
            <div key={m.id} style={{ padding: '8px 0', borderBottom: `1px solid ${colors.border}`, fontSize: 14 }}>
              {m.image_url && <img src={m.image_url} alt="" style={{ width: '100%', borderRadius: 10, marginBottom: 8, display: 'block' }} />}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <Link to={matchPath(m)} style={{ color: colors.text, textDecoration: 'none', fontWeight: 600 }}>{m.name}</Link>
                <span style={{ display: 'flex', gap: 6 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: colors.muted }}>{STATUS_LABELS[m.status] ?? m.status}</span>
                  <MatchTypeBadge typeId={m.match_type} />
                </span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: colors.muted }}>
                📅 {matchDateLabel(m)}{m.map_name ? ` · 🗺️ ${m.map_name}` : ''}{m.game_speed ? ` · ⏩ ${m.game_speed}` : ''}
              </p>
            </div>
          ))}
        </Section>
        <Section title={`Miembros (${members.length})`}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {(members as any[]).map((m) => (
              <span key={m.player_id} style={{
                background: colors.cardAlt, border: `1px solid ${colors.border}`, borderRadius: 20,
                padding: '6px 12px', fontSize: 13, color: colors.text,
              }}>{m.players?.current_username ?? `#${m.player_id}`}</span>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}

const stylesCard: React.CSSProperties = {
  background: colors.cardAlt, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 14,
};
