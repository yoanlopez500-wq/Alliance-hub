// PublicDuels.tsx — sección pública de duelos entre alianzas (Fase C).
//
// Cara pública/competición: quién reta a quién, estado, fecha y resultado.
// La gestión (retar, responder, alineación, resultado, strikes) vive en el
// Panel de Alianzas; aquí solo se enlaza. Sin datos privados: la RPC
// census_public_duels no devuelve mensaje, alineación, enlace ni strikes.

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { colors, styles } from '../theme';
import { PANEL_ALIANZAS_URL } from '../lib/publicAlliancePage';
import {
  duelShareUrl,
  duelSlug,
  fetchPublicDuels,
  PUBLIC_DUEL_STATUS_LABEL,
  type PublicDuel,
} from '../lib/publicDuels';
import ShareLinkButton from './ShareLinkButton';

function AllianceName({ name, slug }: { name: string; slug: string | null }) {
  if (!slug) return <>{name}</>;
  return (
    <Link to={`/a/${slug}`} style={{ color: colors.text, textDecoration: 'none', fontWeight: 700 }}>
      {name}
    </Link>
  );
}

export function DuelCard({ duel, highlighted = false }: { duel: PublicDuel; highlighted?: boolean }) {
  const date = duel.proposed_date
    ? new Date(`${duel.proposed_date}T12:00:00`).toLocaleDateString('es-ES',
        { day: 'numeric', month: 'short', year: 'numeric' })
    : null;
  return (
    <article style={{
      ...styles.card, overflowWrap: 'anywhere',
      ...(highlighted ? {
        border: `1px solid ${colors.accent}`,
        boxShadow: '0 0 24px rgba(255,143,0,0.25)',
      } : null),
    }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <h3 style={{ margin: 0, flex: '1 1 200px', fontSize: 16, color: colors.text }}>
          <AllianceName name={duel.challenger_name} slug={duel.challenger_slug} />
          {' '}<span style={{ color: colors.accent }}>vs</span>{' '}
          <AllianceName name={duel.opponent_name} slug={duel.opponent_slug} />
        </h3>
        <span style={{
          border: `1px solid ${colors.border}`, borderRadius: 20,
          padding: '4px 10px', fontSize: 12, fontWeight: 700, color: colors.muted,
          whiteSpace: 'nowrap',
        }}>
          {PUBLIC_DUEL_STATUS_LABEL[duel.status]}
        </span>
      </div>
      <p style={{ margin: '8px 0 0', fontSize: 13, color: colors.muted }}>
        Formato {duel.format}{date ? ` · 📅 ${date}` : ''}
      </p>
      {duel.status === 'played' && (
        <p style={{ margin: '6px 0 0', fontSize: 14, color: colors.text }}>
          {duel.result_disputed
            ? '⚖️ Resultado en disputa, pendiente de resolución.'
            : <>
                🏆 {duel.winner_name ? `Ganó ${duel.winner_name}` : 'Empate'}
                {duel.score_challenger !== null && duel.score_opponent !== null
                  ? ` · ${duel.score_challenger}–${duel.score_opponent}` : ''}
                {duel.result_confirmed ? ' · ✅ Confirmado' : ' · ⏳ Por confirmar'}
              </>}
        </p>
      )}
      {(() => {
        const shareUrl = duelShareUrl(duel);
        const slug = duelSlug(duel);
        if (!shareUrl) return null;
        return (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
            <ShareLinkButton
              small
              url={shareUrl}
              title={`${duel.challenger_name} vs ${duel.opponent_name} · AllianceHub`}
              label="🔗 Compartir duelo"
            />
            {slug && !highlighted && (
              <Link to={`/partidas/${slug}`} style={{ color: colors.accent, fontSize: 13, fontWeight: 700, textDecoration: 'none' }}>
                Ver duelo →
              </Link>
            )}
            <span style={{ color: colors.muted, fontSize: 12, overflowWrap: 'anywhere' }}>
              alliancehub.app/partidas/{slug}
            </span>
          </div>
        );
      })()}
    </article>
  );
}

/**
 * Duelos públicos; con slug, los de esa alianza. Si no hay duelos (o la
 * consulta falla) no renderiza nada, salvo que showEmpty pida el aviso.
 */
export default function PublicDuels({
  slug, showEmpty = false,
}: {
  slug?: string;
  showEmpty?: boolean;
}) {
  const [duels, setDuels] = useState<PublicDuel[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchPublicDuels(slug)
      .then((data) => { if (!cancelled) setDuels(data); })
      .catch(() => { if (!cancelled) setDuels([]); });
    return () => { cancelled = true; };
  }, [slug]);

  if (duels === null) return null;
  if (duels.length === 0 && !showEmpty) return null;

  return (
    <section aria-label="Retos y duelos entre alianzas" style={{ marginTop: 28 }}>
      <h2 style={{ color: colors.text, fontSize: 20, margin: '0 0 6px' }}>
        ⚔️ Retos / Duelos entre alianzas
      </h2>
      <p style={{ color: colors.muted, fontSize: 13, margin: '0 0 14px' }}>
        Retos formales entre alianzas confirmadas (una reta, la otra acepta
        o rechaza en el Panel). Un vs ya declarado con partida creada
        aparece abajo, en Partidas, con su enlace de inscripción. ¿Lideras una?{' '}
        <a href={PANEL_ALIANZAS_URL} style={{ color: colors.accent, fontWeight: 700 }}>
          Gestionar en Panel de Alianzas
        </a>{' '}
        (retar, responder, alineación y resultado).
      </p>
      {duels.length === 0 ? (
        <p style={{ color: colors.muted, fontSize: 14 }}>
          Todavía no hay duelos públicos. El primer reto puede ser el tuyo.
        </p>
      ) : (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))',
          gap: 14,
        }}>
          {duels.map((duel) => <DuelCard key={duel.id} duel={duel} />)}
        </div>
      )}
    </section>
  );
}
