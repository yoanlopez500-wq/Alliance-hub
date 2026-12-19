export type RuleBlock = { heading: string; content: string };

export const GENERAL_RULES_SUMMARY = [
  'Juega limpio: sin multicuentas, cuenta compartida, exploits ni ventajas compradas prohibidas por el evento.',
  'Sin colusión: nada de regalar territorio/recursos ni abandonar para beneficiar a otro.',
  'Respeta a jugadores y organización; las decisiones y sanciones se apelan por los canales oficiales.',
  'Las infracciones pueden dar strikes, penalización de bajas, suspensión o ban según gravedad.',
].join('\n');

/** Aceptación clara y corta: general AllianceHub + alianza si aplica + evento. */
export function buildRuleBlocks(opts: {
  useGlobalRules?: boolean;
  allianceName?: string | null;
  rulesAllianceId?: string | null;
  customRulesText?: string | null;
}): RuleBlock[] {
  const blocks: RuleBlock[] = [];
  if (opts.useGlobalRules !== false) {
    blocks.push({
      heading: '📜 Reglas generales de AllianceHub (resumen)',
      content: GENERAL_RULES_SUMMARY + '\nReglamento completo: alliancehub.app/reglas',
    });
  }
  if (opts.rulesAllianceId) {
    blocks.push({
      heading: `🛡 Reglamento de ${opts.allianceName ?? 'la alianza organizadora'}`,
      content: 'También aceptas el reglamento interno de la alianza organizadora publicado en AllianceHub. Si choca con una regla exclusiva del evento, manda la del evento.',
    });
  }
  if (opts.customRulesText?.trim()) {
    blocks.push({ heading: '⚔️ Reglas exclusivas de este evento', content: opts.customRulesText.trim() });
  }
  return blocks;
}

export function rulesFingerprint(blocks: RuleBlock[]): string {
  return blocks.map((b) => `${b.heading}\n${b.content}`).join('\n---\n');
}
