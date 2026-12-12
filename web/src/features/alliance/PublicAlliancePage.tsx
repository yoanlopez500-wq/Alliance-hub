// PublicAlliancePage.tsx — página pública de alianza: alliancehub.app/a/<slug>
//
// Cara pública de la alianza (Fase B): banner de portada con el logo
// de perfil superpuesto, nombre, descripción, mensaje
// de reclutamiento y enlaces, editados por su líder en el Panel de
// Alianzas. Botón al formulario del Panel (identificarse / unirse).
// Slug antiguo (alias) redirige al actual. Slug inexistente o alianza sin
// confirmar: 404 amable, sin filtrar si existe. Solo campos públicos:
// aquí nunca llegan teléfonos ni datos del censo.

import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { colors, styles } from '../../theme';
import PublicDuels from '../../components/PublicDuels';
import ShareLinkButton from '../../components/ShareLinkButton';
import { absoluteUrl } from '../../lib/slugs';
import {
  PANEL_ALIANZAS_URL,
  fetchPublicAlliancePage,
  type PublicAlliancePage as PageData,
} from '../../lib/publicAlliancePage';

function CompetitionLinks() {
  const chip: React.CSSProperties = {
    border: `1px solid ${colors.border}`, borderRadius: 20, padding: '8px 14px',
    color: colors.text, textDecoration: 'none', fontSize: 13, fontWeight: 700,
    background: 'rgba(255,255,255,0.04)',
  };
  return (
    <nav aria-label="Competición" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 20 }}>
      <Link to="/partidas" style={chip}>⚔️ Partidas y duelos</Link>
      <Link to="/rankings" style={chip}>🏆 Rankings</Link>
      <Link to="/alianzas" style={chip}>🛡️ Alianzas</Link>
    </nav>
  );
}

export default function PublicAlliancePage() {
  const { slug = '' } = useParams();
  const [page, setPage] = useState<PageData | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    setPage(undefined);
    fetchPublicAlliancePage(slug)
      .then((data) => { if (!cancelled) setPage(data); })
      .catch(() => { if (!cancelled) setPage(null); });
    return () => { cancelled = true; };
  }, [slug]);

  if (page === undefined) {
    return <p style={{ color: colors.muted, textAlign: 'center', padding: '48px 0' }}>Cargando página…</p>;
  }

  if (page?.status === 'redirect') {
    return <Navigate to={`/a/${page.slug}`} replace />;
  }

  if (!page) {
    return (
      <div style={{ maxWidth: 560, margin: '0 auto', textAlign: 'center', padding: '32px 0' }}>
        <div style={{ fontSize: 48, marginBottom: 8 }}>🛡️</div>
        <h1 style={{ color: colors.text, margin: '0 0 8px' }}>Esta página no existe</h1>
        <p style={{ color: colors.muted, margin: 0 }}>
          El enlace puede estar mal escrito, o la alianza aún no tiene página pública.
          Mira las alianzas y la competición en AllianceHub:
        </p>
        <CompetitionLinks />
      </div>
    );
  }

  if (page.status === 'unpublished') {
    return (
      <div style={{ maxWidth: 560, margin: '0 auto', textAlign: 'center', padding: '32px 0' }}>
        <div style={{ fontSize: 48, marginBottom: 8 }}>🛡️</div>
        <h1 style={{ color: colors.text, margin: '0 0 8px', overflowWrap: 'anywhere' }}>{page.name}</h1>
        <p style={{ color: colors.muted, margin: 0 }}>
          Esta alianza todavía no ha publicado su página. Mientras tanto, la
          competición sigue aquí:
        </p>
        <CompetitionLinks />
        <p style={{ marginTop: 24, fontSize: 12 }}>
          <a href={PANEL_ALIANZAS_URL} style={{ color: colors.muted }}>
            ¿Eres de esta alianza? Gestionar en Panel de Alianzas
          </a>
        </p>
      </div>
    );
  }

  return (
    <article style={{ maxWidth: 640, margin: '0 auto' }}>
      <div style={{ ...styles.card, padding: 0, overflow: 'hidden' }}>
        {page.banner_url ? (
          <img
            src={page.banner_url}
            alt=""
            style={{ width: '100%', aspectRatio: '16 / 7', objectFit: 'cover', display: 'block' }}
          />
        ) : page.image_url ? (
          <img
            src={page.image_url}
            alt=""
            style={{ width: '100%', maxHeight: 320, objectFit: 'cover', display: 'block' }}
          />
        ) : null}
        <div style={{ padding: '20px 18px 24px' }}>
          {page.banner_url && (page.logo_url ?? page.image_url) && (
            <img
              src={(page.logo_url ?? page.image_url) as string}
              alt=""
              style={{
                width: 96, height: 96, objectFit: 'cover', display: 'block',
                borderRadius: 20, marginTop: -68, marginBottom: 12,
                border: `4px solid ${colors.bg}`,
                background: '#0a0e27',
                boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
              }}
            />
          )}
          <p style={{ margin: '0 0 4px', fontSize: 12, fontWeight: 800, letterSpacing: 1, textTransform: 'uppercase', color: colors.accent }}>
            Alianza · AllianceHub
          </p>
          <h1 style={{ margin: 0, color: colors.text, fontSize: 'clamp(26px, 7vw, 38px)', lineHeight: 1.15, overflowWrap: 'anywhere' }}>
            🛡️ {page.name}
          </h1>

          {page.description && (
            <p style={{ color: colors.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.65, margin: '16px 0 0' }}>
              {page.description}
            </p>
          )}

          {page.recruit_message && (
            <p style={{
              whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.6,
              background: 'rgba(255,143,0,0.12)', border: `1px solid rgba(255,143,0,0.35)`,
              borderRadius: 12, padding: '14px 16px', margin: '18px 0 0', color: colors.text,
            }}>
              📣 {page.recruit_message}
            </p>
          )}

          {page.links.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 18 }}>
              {page.links.map((link) => (
                <a
                  key={`${link.label}-${link.url}`}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    border: `1px solid ${colors.border}`, borderRadius: 20,
                    padding: '9px 16px', color: colors.text, textDecoration: 'none',
                    fontSize: 14, fontWeight: 600, overflowWrap: 'anywhere',
                  }}
                >
                  🔗 {link.label}
                </a>
              ))}
            </div>
          )}

          <a
            href={page.form_url}
            style={{
              display: 'block', textAlign: 'center', marginTop: 22,
              background: colors.accentGradient, color: '#fff', fontWeight: 800,
              fontSize: 16, padding: '16px 20px', borderRadius: 12, textDecoration: 'none',
            }}
          >
            📣 Quiero unirme / identificarme
          </a>
          <p style={{ color: colors.muted, fontSize: 12, textAlign: 'center', margin: '10px 0 0' }}>
            El formulario es del Panel de Alianzas: solo pide tu usuario, tu ID y los
            últimos 4 dígitos de tu WhatsApp. AllianceHub no recopila números.
          </p>
          <p style={{ textAlign: 'center', margin: '16px 0 0', display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' }}>
            <ShareLinkButton
              url={absoluteUrl(`/a/${page.slug}`)}
              title={`${page.name} · AllianceHub`}
              label="🔗 Compartir esta página"
            />
            <span style={{ color: colors.muted, fontSize: 13, overflowWrap: 'anywhere' }}>
              alliancehub.app/a/{page.slug}
            </span>
          </p>
        </div>
      </div>

      {/* Fase C: duelos publicos de esta alianza (gestion en el Panel). */}
      <PublicDuels slug={page.slug} />

      <CompetitionLinks />

      <p style={{ textAlign: 'center', marginTop: 20, fontSize: 12 }}>
        <a href={PANEL_ALIANZAS_URL} style={{ color: colors.muted }}>
          ¿Gestionas esta alianza? Editar, retar y responder duelos en Panel de Alianzas
        </a>
      </p>
    </article>
  );
}
