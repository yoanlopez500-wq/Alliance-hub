// ShareLinkButton.tsx — botón compartir/copiar un enlace con nombre.
//
// En móvil usa el menú nativo de compartir (WhatsApp etc.) si existe;
// si no, copia al portapapeles. El enlace que se comparte siempre es
// la forma con nombre (slug), nunca un uuid/hash.

import { useState } from 'react';
import { colors } from '../theme';

export default function ShareLinkButton({
  url, title, label = '🔗 Compartir enlace', small = false,
}: {
  url: string;
  title?: string;
  label?: string;
  small?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  async function share() {
    const nav = navigator as Navigator & {
      share?: (data: { title?: string; url: string }) => Promise<void>;
    };
    if (typeof nav.share === 'function') {
      try {
        await nav.share({ title, url });
        return;
      } catch {
        // Cancelado por el usuario o no soportado: copiar como respaldo
        // solo si no fue cancelación explícita es difícil de distinguir;
        // copiar es inofensivo y deja el enlace listo para pegar.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <button
      type="button"
      onClick={share}
      title={url}
      style={{
        border: `1px solid ${colors.border}`,
        background: 'rgba(255,143,0,0.10)',
        color: colors.accent,
        borderRadius: 20,
        padding: small ? '4px 12px' : '8px 16px',
        fontSize: small ? 12 : 13,
        fontWeight: 700,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {copied ? '✓ Enlace copiado' : label}
    </button>
  );
}
