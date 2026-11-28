import { useEffect, useState } from 'react';
import { publicDb } from '../../lib/api';
import { colors, styles } from '../../theme';
import Reveal from '../../components/Reveal';

// Seccion "Batallon Supremacy": partidas del torneo aliado que publican en
// AllianceHub via la edge function partner-game-sync. Lee external_games
// con la anon key: RLS solo expone filas published = true y la tabla NO
// contiene el game_id (vive en external_game_data, sin acceso anon).
// Sin partidas publicadas, la seccion no se renderiza.

interface ExternalGame {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  rules: string[];
  image_url: string;
  contact_url: string;
  start_date: string | null;
  end_date: string | null;
}

function fmtDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function BatallonSection() {
  const [games, setGames] = useState<ExternalGame[] | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await publicDb
          .from('external_games')
          .select('id,title,subtitle,description,rules,image_url,contact_url,start_date,end_date')
          .eq('source', 'batallon')
          .order('start_date', { ascending: false })
          .limit(6);
        setGames((data as ExternalGame[]) ?? []);
      } catch (e) {
        console.error('[BatallonSection]', e);
        setGames([]);
      }
    })();
  }, []);

  if (!games || games.length === 0) return null;

  return (
    <section style={{ padding: '56px 16px', background: colors.card, borderTop: `1px solid ${colors.border}` }}>
      <div style={{ maxWidth: 960, margin: '0 auto' }}>
        <Reveal>
          <div style={{ textAlign: 'center', marginBottom: 8 }}>
            <span style={{ display: 'inline-block', padding: '4px 14px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: 'rgba(129,199,132,0.1)', color: colors.success, border: '1px solid rgba(129,199,132,0.25)' }}>
              🤝 Torneo aliado
            </span>
          </div>
          <h2 style={{ fontSize: 28, textAlign: 'center', color: colors.text, margin: '0 0 8px' }}>Batallon Supremacy</h2>
          <p style={{ textAlign: 'center', color: colors.muted, margin: '0 auto 40px', maxWidth: 560 }}>
            Partidas organizadas por el Batallon que se republican aqui. Inscribete desde su web.
          </p>
        </Reveal>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20 }}>
          {games.map((g, i) => {
            const dates = [fmtDate(g.start_date), fmtDate(g.end_date)].filter(Boolean).join(' — ');
            return (
              <Reveal key={g.id} delay={i * 60}>
                <div style={{ ...styles.card, background: colors.bg, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} className="ah-glow-hover">
                  {g.image_url ? (
                    <div style={{ margin: '-16px -16px 14px', height: 140, backgroundImage: `url(${g.image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
                  ) : null}
                  {g.subtitle ? <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: colors.accent, marginBottom: 6 }}>{g.subtitle}</div> : null}
                  <h3 style={{ fontSize: 18, fontWeight: 800, color: colors.text, margin: '0 0 8px' }}>{g.title}</h3>
                  {dates ? <div style={{ fontSize: 12, color: colors.muted, marginBottom: 8 }}>📅 {dates}</div> : null}
                  <p style={{ fontSize: 13, color: colors.muted, margin: '0 0 12px', lineHeight: 1.6, flex: 1 }}>{g.description}</p>
                  {Array.isArray(g.rules) && g.rules.length > 0 ? (
                    <ul style={{ margin: '0 0 14px', paddingLeft: 18, fontSize: 12, color: colors.muted, lineHeight: 1.7 }}>
                      {g.rules.slice(0, 4).map((r) => <li key={r}>{r}</li>)}
                    </ul>
                  ) : null}
                  {g.contact_url ? (
                    <a href={g.contact_url} target="_blank" rel="noopener noreferrer" style={{ alignSelf: 'flex-start', padding: '10px 18px', borderRadius: 10, fontSize: 13, fontWeight: 700, textDecoration: 'none', background: colors.accentGradient, color: '#fff' }}>
                      Inscribirse / Contacto
                    </a>
                  ) : null}
                </div>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
