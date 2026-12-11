// IdentificationMovedPage.tsx — el formulario de identificación POR
// ALIANZA se mudó al Panel de Alianzas (Fase B). AllianceHub queda para
// la competición y no recopila números. Esta página recoge los enlaces
// viejos (/alianzas/:id/identificacion y /admin/identificaciones) y
// apunta al Panel, sin huecos: la competición queda en primer plano.
// El formulario por PARTIDA (/partidas/:id/identificacion) sigue aquí,
// intacto. Los datos históricos no se borran: solo se retira la UI.

import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import { isUuid } from '../../lib/slugs';
import { colors, styles } from '../../theme';
import { PANEL_ALIANZAS_URL, fetchPublicAlliancePage, fetchPublicSlugForAlliance } from '../../lib/publicAlliancePage';

export default function IdentificationMovedPage() {
  // Enlace viejo por alianza (/alianzas/<uuid-o-slug>/identificacion,
  // también vía /j/<código viejo>): si la alianza tiene página pública,
  // se va directo a su formulario del Panel, que ya viene con nombre
  // (panel.alliancehub.app/f/<slug-alianza>). form_url se usa tal cual
  // lo devuelve la RPC census; aquí no se construye ninguna URL con token.
  const { id: param } = useParams();
  const [checking, setChecking] = useState(!!param);
  useEffect(() => {
    if (!param) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await publicDb.from('alliances').select('id')
          .eq(isUuid(param) ? 'id' : 'slug', isUuid(param) ? param : param.toLowerCase())
          .maybeSingle();
        const allianceId = (data as { id: string } | null)?.id;
        const slug = allianceId ? await fetchPublicSlugForAlliance(allianceId) : null;
        if (slug) {
          const page = await fetchPublicAlliancePage(slug);
          if (!cancelled && page?.status === 'ok'
            && /^https:\/\/panel\.alliancehub\.app\//.test(page.form_url)) {
            window.location.replace(page.form_url);
            return;
          }
        }
      } catch { /* queda la página informativa */ }
      if (!cancelled) setChecking(false);
    })();
    return () => { cancelled = true; };
  }, [param]);
  if (checking) {
    return <p style={{ color: colors.muted, textAlign: 'center', padding: '48px 0' }}>Abriendo el formulario de tu alianza…</p>;
  }
  const chip: React.CSSProperties = {
    border: `1px solid ${colors.border}`, borderRadius: 20, padding: '9px 16px',
    color: colors.text, textDecoration: 'none', fontSize: 14, fontWeight: 700,
    background: 'rgba(255,255,255,0.04)',
  };
  return (
    <div style={{ maxWidth: 620, margin: '0 auto' }}>
      <div style={{ ...styles.card, textAlign: 'center', padding: '32px 22px' }}>
        <div style={{ fontSize: 44, marginBottom: 8 }}>🦅</div>
        <h1 style={{ color: colors.text, margin: '0 0 10px', fontSize: 24 }}>
          Las identificaciones de alianza viven en el Panel de Alianzas
        </h1>
        <p style={{ color: colors.muted, lineHeight: 1.65, margin: '0 auto', maxWidth: 480 }}>
          El censo y el formulario de tu alianza se gestionan en el Panel de
          Alianzas. AllianceHub queda para lo suyo: la competición — partidas,
          duelos, retos, torneos y rankings — y no recopila números de teléfono.
        </p>
        <a
          href={PANEL_ALIANZAS_URL}
          style={{
            display: 'inline-block', marginTop: 20, background: colors.accentGradient,
            color: '#fff', fontWeight: 800, fontSize: 15, padding: '14px 26px',
            borderRadius: 12, textDecoration: 'none',
          }}
        >
          🦅 Gestionar en Panel de Alianzas
        </a>
      </div>
      <nav aria-label="Competición" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 20 }}>
        <Link to="/partidas" style={chip}>⚔️ Partidas y duelos</Link>
        <Link to="/rankings" style={chip}>🏆 Rankings</Link>
        <Link to="/alianzas" style={chip}>🛡️ Alianzas</Link>
      </nav>
    </div>
  );
}
