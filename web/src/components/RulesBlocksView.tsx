import { colors } from '../theme';
import type { RuleBlock } from '../lib/rulesAcceptance';

function lines(content: string): string[] {
  return content.split('\n').map((l) => l.trim().replace(/^\d+[.)]\s*/, '').replace(/^[-•]\s*/, '')).filter(Boolean);
}

/** Reglamento resumido: esencial numerado y visible; detalle desplegable. */
export default function RulesBlocksView({ blocks }: { blocks: RuleBlock[] }) {
  return (
    <div>
      {blocks.map((b, i) => {
        const items = lines(b.content);
        const essential = items.slice(0, 8);
        const extra = items.slice(8);
        return (
          <section key={i} style={{ marginBottom: 14 }}>
            <h4 style={{ color: colors.text, margin: '0 0 6px', fontSize: 14 }}>{b.heading}</h4>
            <ol style={{ margin: 0, paddingLeft: 20, color: colors.muted, fontSize: 13.5, lineHeight: 1.45 }}>
              {essential.map((item, j) => <li key={j} style={{ marginBottom: 4 }}>{item}</li>)}
            </ol>
            {extra.length > 0 && (
              <details style={{ marginTop: 6 }}>
                <summary style={{ cursor: 'pointer', color: colors.accent, fontSize: 13, fontWeight: 700 }}>
                  Ver detalle completo ({extra.length} puntos más)
                </summary>
                <ol start={9} style={{ margin: '6px 0 0', paddingLeft: 20, color: colors.muted, fontSize: 13.5, lineHeight: 1.45 }}>
                  {extra.map((item, j) => <li key={j} style={{ marginBottom: 4 }}>{item}</li>)}
                </ol>
              </details>
            )}
          </section>
        );
      })}
      <p style={{ margin: '4px 0 0', fontSize: 12.5, color: colors.muted }}>
        Detalle completo en <a href="/reglas" style={{ color: colors.accent, fontWeight: 700 }}>Reglamento AllianceHub</a>.
      </p>
    </div>
  );
}
