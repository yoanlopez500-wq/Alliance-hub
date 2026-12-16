# Notificaciones de AllianceHub y el Panel

Sistema único para las dos apps (misma base de datos Supabase). La idea:
**añadir un aviso nuevo es insertar un tipo en el catálogo y emitirlo**,
sin cazar código en tres sitios.

## Cómo funciona, en simple

1. Algo pasa (llega una solicitud, se acepta un reto, se publica un
   anuncio…). Un *trigger* en la base de datos lo detecta.
2. El trigger llama a `notif_emit(...)` con el tipo de aviso, el título,
   el texto, el enlace y a quién va.
3. Según el catálogo y las preferencias de cada quien, eso crea:
   - una fila en la **bandeja** dentro de la app (`notif_inbox`), y/o
   - **entregas** pendientes (`notif_deliveries`) para push, Discord,
     DM al staff o correo.
4. La Edge Function **`notif-dispatch`** envía las entregas. La llama la
   propia base de datos al emitir (con un freno de 5 segundos) y un
   trabajo programado cada 5 minutos reintenta lo que falló, con espera
   creciente (1, 5, 15, 60 y 240 minutos; máximo 5 intentos).
5. Todo queda registrado: estado (`pending`, `processing`, `sent`,
   `failed`, `skipped`), intentos y último error. Un admin puede ver los
   últimos envíos con la RPC `notif_admin_deliveries`.

Si notificar falla, **la operación principal no se cae**: los triggers
atrapan cualquier error y solo dejan un aviso en el registro.

## Canales

| Canal | Qué es | Cuándo se usa |
|---|---|---|
| `inbox` | Bandeja dentro de la app, con no leídos | Casi todo |
| `push` | Notificación al teléfono/navegador (PWA) | Casi todo, si el dispositivo está suscrito |
| `discord` | Canal de Discord de la alianza/sección, o canales globales | Retos, partidas, anuncios, eventos externos |
| `staff_dm` | Mensaje privado de Discord al staff vinculado | Solicitudes de líder, reportes, reclamos, alianzas sin confirmar, disputas |
| `email` | Correo de invitación de Supabase Auth | Solo invitar colíderes del Panel |

Los avisos viejos de partidas (`new_match`, cambio de estado, resultados)
y el push de strike/sanción siguen en `push-notify`/`discord-notify` como
antes, ya con registro de fallos y textos sin detalles sensibles.

## El catálogo: tipos de aviso

Tabla `notif_event_types`: clave (`panel.solicitud_nueva`,
`ah.anuncio`…), app, categoría, nombre y descripción en español simple,
prioridad (0 urgente, 1 normal, 2 baja), canales que puede usar,
canales *opt-in* (solo salen si alguien los enciende a propósito, como
el Discord de solicitudes nuevas o el push de eventos externos),
si es sensible y si viene encendido por defecto.

La pantalla de preferencias se pinta desde `notif_catalog()`: un tipo
nuevo aparece solo, sin tocar la interfaz.

## Preferencias

Tabla `notif_preferences`, por sujeto: cuenta (`auth`), jugador
(`player`), sección del Panel (`section`) o alianza de AllianceHub
(`alliance`). Cada preferencia es tipo × canal, y la clave puede ser:

- la clave exacta: `panel.reto_recibido`
- una categoría: `cat:duelos`
- todo: `*`

Resolución: **exacta > categoría > todo > defecto del catálogo**, y la
preferencia personal manda sobre la de la sección/alianza. El canal de
Discord lo manda la preferencia de la sección/alianza (es su canal), no
la personal de cada miembro.

RPC: `notif_my_preferences` / `notif_set_preference` (cuenta),
`notif_player_preferences` / `notif_set_player_preference` (jugador),
`notif_section_preferences` / `notif_set_section_preference` (líder o
manager de la sección), `notif_alliance_preferences` /
`notif_set_alliance_preference` (líder u oficial con cuenta).

## Bandeja in-app

`notif_inbox_list` / `notif_player_inbox_list` devuelven
`{ unread_count, items: [...] }` (máximo 100). Marcar leído:
`notif_inbox_mark_read(ids)` / `notif_player_inbox_mark_read(player, ids)`
(con `ids = null` marca todo). Conteos sueltos:
`notif_unread_count` / `notif_player_unread_count`.

## Push en este dispositivo

`notif_register_push(endpoint, p256dh, auth, player_id, section_id)`
guarda o actualiza la suscripción (un endpoint = una fila), liga la
cuenta si hay sesión y **resuelve la alianza en el servidor** (sección
del Panel → su alianza vinculada; jugador → su alianza actual).
Las suscripciones muertas (404/410) se borran al enviar.

## Discord de una alianza o sección

- **Panel**: el líder pega el webhook de su canal
  (`notif_section_discord_set`), lo enciende/apaga y lo prueba
  (`notif_section_discord_test`, una prueba por minuto). El webhook se
  guarda en `notif_section_discord`, tabla sellada: nunca sale en
  ninguna RPC; el estado (`notif_section_discord_status`) solo dice
  si está configurado y encendido.
  En Discord: ajustes del canal → Integraciones → Webhooks → Nuevo
  webhook → copiar URL.
- **AllianceHub**: el canal se vincula con el bot como antes
  (`alliance_discord`). `notif_alliance_discord_status` y
  `notif_alliance_discord_test` dan estado y prueba sin tocar el
  webhook del bot. Qué eventos salen se controla con las preferencias
  de la alianza por tipo × canal `discord`.

## Privacidad (reglas duras)

- Nunca números de teléfono completos ni últimos 4, ni evidencia, ni el
  motivo de un strike o caso, en push, Discord o correo. Esos avisos
  dicen solo que pasó algo y enlazan a la app.
- Conducta global: solo superadmin y admin global. Conducta interna:
  solo quien puede verla en esa alianza.
- No se avisa a quien hizo la acción cuando se sabe quién fue.
- `dedupe_key` único por destinatario y canal: emitir dos veces el
  mismo hecho no duplica avisos.

## Añadir un tipo de aviso en minutos

1. Insertar la fila en `notif_event_types` (en una migración nueva, en
   los dos repos o solo en el canónico, ver abajo).
2. Emitirlo desde donde pasa el hecho, siempre con la versión segura:

```sql
perform public.notif_emit_safe(
  'panel.mi_aviso',                 -- clave del catálogo
  'Título corto',
  'Texto simple, sin datos sensibles.',
  'https://panel.alliancehub.app/?area=partidas',
  'panel-mi-aviso:' || NEW.id::text,  -- dedupe estable del hecho
  p_auth_user_id := v_user_id,        -- o p_player_id / p_section_id /
                                      -- p_alliance_id / p_email
  p_actor_auth := auth.uid());        -- no avisar a quien lo hizo
```

Para grupos ya hay ayudantes internos:
`notif_emit_section_managers` (con permisos del Panel),
`notif_emit_admins` (por rol) y `notif_emit_alliance_leaders`.

3. Nada más: preferencias, bandeja, push, Discord y reintentos salen
   solos del catálogo.

## Recordatorios y limpieza

- Diario 14:00 UTC: solicitudes esperando más de un día, alianzas sin
  confirmar hace más de dos, retos sin responder e invitaciones por
  vencer (`notif_daily_reminders`).
- El recordatorio de partidas del Batallón (2/día) ahora es **opt-in**:
  solo llega a quien encendió `ah.recordatorio_batallon` en push.
- Limpieza semanal: bandeja leída de más de 90 días y entregas viejas.

## Dónde vive cada pieza

- Migración canónica: `supabase/migrations/20261216_notificaciones.sql`
  en Alliance-hub, con copia idéntica en el Panel
  (`supabase/migrations/0023_notificaciones.sql`). Es la misma base de
  datos: **se aplica una sola vez**.
- Despachador: `supabase/functions/notif-dispatch/index.ts`
  (Alliance-hub). Se autentica con el mismo `x-hook-secret` de
  `push_config`; las claves VAPID y el token del bot salen de
  `push_config`/`discord_config`, nunca del código.
- Orden de despliegue: migración → Edge Functions (`notif-dispatch` y
  `push-notify`) → interfaces. `push-notify` nuevo espera las columnas
  nuevas del log, así que no va antes que la migración.
- El correo de invitación usa la plantilla de invitación de Supabase
  Auth y redirige a `https://panel.alliancehub.app/`: esa URL tiene que
  estar en la lista de redirecciones permitidas de Auth, y conviene
  poner la plantilla en español.
