# Arquitectura y operaciones

## Componentes

La aplicación de `web/` es una SPA de React y TypeScript compilada con Vite. GitHub Pages sirve los archivos estáticos y `public/404.html` permite resolver rutas de la SPA. El service worker `web/public/sw.js` gestiona caché y notificaciones. El cliente de `web/src/lib/api.ts` habla con Supabase; `serverApi` es una capa de compatibilidad que resuelve operaciones en el cliente, no un servidor Fastify. El control de acceso debe aplicarse en RLS, RPC y funciones Edge, no en la interfaz.

Supabase proporciona autenticación, Postgres, almacenamiento y funciones Edge. `supabase/migrations/` conserva cambios SQL; `supabase/functions/` contiene integraciones con servicios externos, notificaciones y altas de cuentas. Algunas funciones usan `SUPABASE_SERVICE_ROLE_KEY` y realizan operaciones privilegiadas: sus validaciones y políticas deben revisarse antes de desplegarlas.

## Flujo de publicación

1. `.github/workflows/deploy-v2.yml` se ejecuta al cambiar `web/` en `main` o manualmente.
2. Instala con `npm ci`, genera el sitemap, comprueba TypeScript y compila con Vite usando Node 22.
3. Publica `web/dist` mediante GitHub Pages. El dominio se configura en Pages; el repositorio conserva `CNAME`.

Además, `.github/workflows/validacion-web.yml` ("Validación web") se ejecuta en cada pull request que toca `web/`: instala dependencias, corre la suite de tests (Vitest + Testing Library, `npm test` desde `web/`) y compila la aplicación. Es una verificación de CI; no publica nada.

Los secretos de GitHub `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` son entradas de compilación públicas. Las claves privadas y `service_role` solo deben estar en el entorno de servidor correspondiente. La publicación de la web no aplica SQL ni despliega funciones Edge.

## Sitemap y PWA

`web/scripts/generate-sitemap.mjs` incluye rutas públicas estáticas y hasta 500 partidas y alianzas consultadas a Supabase. Si faltan credenciales o falla una consulta, esas rutas dinámicas se omiten y se registra un aviso. El archivo generado se escribe en `web/public/sitemap.xml`.

El service worker se registra en producción y usa caché para la aplicación y recursos. Los datos de Supabase se solicitan por red. Las suscripciones push y los secretos VAPID dependen de la configuración del proyecto Supabase y de la función `push-notify`; no deben copiarse a archivos públicos.

## Cambios de base de datos y funciones

Antes de aplicar una migración, compara el esquema y el historial desplegados con los archivos del repositorio y ensaya el cambio en un proyecto de prueba. Los archivos disponibles no constituyen una inicialización desde cero verificada y algunos comparten prefijo de fecha; no presupongas que puedan aplicarse directamente con una herramienta sin revisar su orden y su historial. A 2026-12-02 la discrepancia es concreta: el proyecto de producción registra ~140 migraciones aplicadas y el repositorio solo conserva 25 archivos; el historial real del proyecto (tabla `supabase_migrations`) es la fuente autorizada del estado. No edites migraciones ya aplicadas para modificar producción: prepara un cambio nuevo y documenta sus requisitos y reversión.

El repositorio no contiene una configuración completa de despliegue de Supabase ni un flujo automático para las funciones. A 2026-12-02 el proyecto de producción tiene desplegadas 15 funciones Edge, frente a las 9 que hay en `supabase/functions/` (`alliance-claims`, `complete-leader-self-signup`, `complete-leader-signup`, `creator-meta`, `discord-notify`, `kd-excel-proxy`, `officer-signup`, `partner-game-sync`, `push-notify`). Las 6 desplegadas que no están en el repo son `player-invitations`, `complete-admin-signup`, `my-officer-invite`, `discord-interactions`, `game-intel` y `test-seed-tmp` (esta última, candidata a limpieza): desplegar desde el repo no las borra, pero tampoco están versionadas aquí — verifícalas en el panel de Supabase antes de tocar nada. Verifica los ajustes de autenticación de cada función, secretos, permisos, triggers y dependencias en el entorno de destino antes de desplegar. Algunas integraciones usan configuración almacenada en la base de datos y llamadas `pg_net`; consulta las migraciones y el estado del proyecto, sin registrar valores secretos.

## Verificaciones recomendadas

Antes de publicar, ejecuta desde `web/` `npm ci`, `npm test` (15 tests de Vitest) y `npm run build`. Revisa navegación directa, autenticación, flujos que afectan a datos, notificaciones y comportamiento sin conexión en un entorno de prueba. Para cambios de base de datos o funciones, comprueba también autorización y errores con las identidades y permisos pertinentes. Estas comprobaciones requieren un proyecto Supabase de prueba con datos adecuados.
