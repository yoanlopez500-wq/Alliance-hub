import { useEffect, useRef } from 'react';

/**
 * CAPTCHA para formularios Auth (login admin, recuperar contraseña, registros).
 * INACTIVO mientras no exista VITE_CAPTCHA_SITE_KEY en el build: no renderiza
 * nada y los formularios funcionan como siempre. Cuando Yoan cree las llaves
 * (Turnstile recomendado, gratis) se añade el secreto VITE_CAPTCHA_SITE_KEY en
 * GitHub Actions, se redespliega y SOLO entonces se activa el CAPTCHA en
 * Supabase (Authentication > Bot and Abuse Protection) con la clave secreta.
 * Proveedor: VITE_CAPTCHA_PROVIDER = 'turnstile' (defecto) | 'hcaptcha'.
 */
export const CAPTCHA_SITE_KEY = (import.meta.env.VITE_CAPTCHA_SITE_KEY as string | undefined) ?? '';
export const CAPTCHA_PROVIDER = ((import.meta.env.VITE_CAPTCHA_PROVIDER as string | undefined) ?? 'turnstile').toLowerCase();
export const captchaEnabled = CAPTCHA_SITE_KEY.length > 0;

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string; reset: (id?: string) => void };
    hcaptcha?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string; reset: (id?: string) => void };
  }
}

export default function Captcha({ onToken }: { onToken: (token: string | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    if (!captchaEnabled || !ref.current) return;
    const isTurnstile = CAPTCHA_PROVIDER !== 'hcaptcha';
    const src = isTurnstile
      ? 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      : 'https://js.hcaptcha.com/1/api.js?render=explicit';
    let cancelled = false;
    const render = () => {
      if (cancelled || !ref.current || widgetId.current) return;
      const api = isTurnstile ? window.turnstile : window.hcaptcha;
      if (!api) return;
      widgetId.current = api.render(ref.current, {
        sitekey: CAPTCHA_SITE_KEY,
        callback: (t: string) => onToken(t),
        'expired-callback': () => onToken(null),
        'error-callback': () => onToken(null),
      });
    };
    if ((isTurnstile ? window.turnstile : window.hcaptcha)) render();
    else {
      const s = document.createElement('script');
      s.src = src; s.async = true; s.onload = render;
      document.head.appendChild(s);
    }
    return () => { cancelled = true; };
    // onToken estable por diseño en los formularios (setState)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!captchaEnabled) return null;
  return <div ref={ref} style={{ margin: '4px 0 12px', minHeight: 65 }} aria-label="Verificación anti-robots" />;
}

/** Error simple si el CAPTCHA está activo y aún no hay token. */
export function captchaMissing(token: string | null): string | null {
  return captchaEnabled && !token ? 'Completa la verificación anti-robots antes de continuar.' : null;
}
