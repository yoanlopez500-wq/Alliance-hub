# AllianceHub

Plataforma web de torneos, rankings y alianzas de Supremacy 1914. La aplicación publicada está en https://alliancehub.app.

## Estructura

- `web/`: aplicación React, TypeScript y Vite, recursos públicos y generación del mapa del sitio.
- `supabase/migrations/`: migraciones SQL conservadas en el repositorio.
- `supabase/functions/`: funciones Edge para integraciones y operaciones privilegiadas.
- `docs/`: arquitectura y notas operativas.
- `.github/workflows/`: compilación y publicación en GitHub Pages.

## Desarrollo local

Se necesita Node.js 22 y npm. Desde `web/`:

```sh
npm ci
cp .env.example .env.local
# Editar .env.local con la URL y la clave pública del proyecto Supabase.
npm run dev
```

En PowerShell se puede usar `Copy-Item .env.example .env.local`. Las variables `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` se incorporan al código enviado al navegador: usa exclusivamente la clave pública, nunca la clave `service_role`. Sin una URL y clave válidas el cliente de Supabase no puede iniciarse.

Para correr los tests (Vitest, 15 tests) ejecuta `npm test`. Para comprobar tipos y generar la versión de producción, ejecuta `npm run build`. El paso previo genera `public/sitemap.xml`; si hay credenciales, consulta datos públicos de Supabase y puede modificar ese archivo. `npm run preview` sirve el resultado localmente.

## Despliegue y base de datos

El flujo de GitHub Actions construye `web/` y publica `web/dist` en GitHub Pages cuando cambia la web en `main`, o mediante ejecución manual. Requiere los secretos de GitHub `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` y el entorno `github-pages` configurado. No despliega migraciones ni funciones Edge.

Las políticas RLS y las funciones de base de datos son la frontera de autorización; la clave pública por sí sola no concede privilegios administrativos. Consulta [arquitectura y operaciones](docs/ARQUITECTURA.md) antes de modificar o desplegar infraestructura. La colección SQL de este repositorio no se ha verificado como una inicialización completa desde cero: revisa el estado real y el historial de migraciones del proyecto antes de aplicarla.
