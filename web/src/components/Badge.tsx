/**
 * Badge unificado: tipos de partida, estados, roles.
 * Los colores derivan de theme.colors (unica fuente de verdad).
 */
import { colors } from '../theme';

export const PALETTE: Record<string, { bg: string; color: string }> = {
  global:          { bg: 'rgba(33,150,243,0.15)',  color: colors.info },
  internal_standard:{ bg: 'rgba(255,143,0,0.15)',  color: colors.accent },
  exclusive:       { bg: 'rgba(156,39,176,0.15)', color: colors.purple },
  active:          { bg: 'rgba(76,175,80,0.15)',  color: colors.success },
  verified:        { bg: 'rgba(76,175,80,0.15)',  color: colors.success },
  unverified:      { bg: 'rgba(255,193,7,0.15)',  color: colors.warning },
  dispute:         { bg: 'rgba(239,83,80,0.15)',  color: colors.danger },
  similar:         { bg: 'rgba(156,39,176,0.15)', color: colors.purple },
  pending:         { bg: 'rgba(255,193,7,0.15)',  color: colors.warning },
  danger:          { bg: 'rgba(239,83,80,0.15)',  color: colors.danger },
  purple:          { bg: 'rgba(206,147,216,0.15)', color: colors.purple },
  neutral:         { bg: 'rgba(255,255,255,0.06)', color: colors.muted },
};

export default function Badge({ label, tone = 'neutral' }: { label: string; tone?: string }) {
  const p = PALETTE[tone] ?? PALETTE.neutral;
  return (
    <span style={{
      background: p.bg, color: p.color, padding: '2px 8px', borderRadius: 6,
      fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase',
    }}>
      {label}
    </span>
  );
}

/**
 * VerificationBadge — badge de verificacion de alianza/lider (auto-registro,
 * 30 nov 2026). Reutiliza Badge: "Verificado" solo lo pone el admin al
 * certificar; "Sin verificar" es informacion, no un castigo.
 * - status 'verified' -> ✓ Verificado (verde)
 * - 'rejected' -> No certificado (rojo)
 * - cualquier otro valor / null -> Sin verificar (amarillo)
 * - claimOpen -> ademas "Reclamo en revision" (rojo)
 * - similarTo -> "Nombre similar a X" (morado)
 */
export function VerificationBadge({ status, claimOpen, similarTo }: {
  status?: string | null;
  claimOpen?: boolean;
  similarTo?: string | null;
}) {
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
      {status === 'verified'
        ? <Badge label="✓ Verificado" tone="verified" />
        : status === 'rejected'
          ? <Badge label="No certificado" tone="dispute" />
          : <Badge label="Sin verificar" tone="unverified" />}
      {claimOpen ? <Badge label="Reclamo en revisión" tone="dispute" /> : null}
      {similarTo ? <Badge label={'Nombre similar a ' + similarTo} tone="similar" /> : null}
    </span>
  );
}
