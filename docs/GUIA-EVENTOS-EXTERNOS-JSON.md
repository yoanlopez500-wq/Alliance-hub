# Guía: eventos externos en AllianceHub (JSON y manual)

Para que una IA (o una persona) arme el JSON de un evento externo del Batallón
desde un chat de WhatsApp y lo pegue en el panel **/admin/eventos-externos**,
sin depender de que Alejandro lo publique por la integración.

- Panel: `/admin/eventos-externos` (solo staff: superadmin, event_admin, moderator).
- Dos vías, misma validación y mismo guardado: **JSON** (pegar texto o subir
  `.json`) y **Manual** (formulario con los mismos campos).
- La vía automática del Batallón (`partner-game-sync`, push desde su panel)
  sigue existiendo y no se toca: esto es la vía manual de Yoan cuando
  Alejandro no publica.

## 1. A dónde va cada campo

| Campo JSON | Tabla | Tipo | Obligatorio | Notas |
|---|---|---|---|---|
| `source` | `external_games` | texto | sí | `batallon` (minúsculas, 2-40). |
| `external_id` | `external_games` | texto | sí | Slug único, sin espacios ni mayúsculas. Si ya existe, se **actualiza** esa fila, no se duplica. Único por `source`. |
| `title` | `external_games` | texto | sí si `published=true` | Máx. 160. Sin publicar y sin título, se guarda `(sin publicar) <slug>`. |
| `subtitle` | `external_games` | texto | no | Máx. 220. Resumen: estado · jugadores · velocidad · modo. |
| `description` | `external_games` | texto | no | Máx. 800. |
| `rules` | `external_games` | jsonb array de strings | no | **Array de frases cortas**, máx. 20. Nunca texto largo. Si viene como texto, el panel lo parte por líneas y avisa. |
| `image_url` | `external_games` | texto | no | Máx. 600. |
| `contact_url` | `external_games` | texto | no | **Un solo enlace** (WhatsApp o Discord de inscripción). Máx. 400. Los demás enlaces van en `payload`. |
| `start_date` | `external_games` | timestamptz | no | ISO. **Solo si el anuncio da fecha Y hora**; si no, `null`. No inventar. |
| `end_date` | `external_games` | timestamptz | no | ISO o `null`. |
| `published` | `external_games` | boolean | no (def. `false`) | `true` = visible en la web. |
| `payload` | `external_games` | jsonb objeto | no | Datos extra (ver §2). Solo conteos, nunca listas. |
| `game_id` | `external_game_data` | texto | no | **El GID, privado.** Solo dígitos, 1-20. Un solo GID por evento. Nunca en `payload` ni en ningún campo público. |
| `maps` | — | — | no | Solo se acepta como atajo: si trae **un solo** mapa con `gid`, se toma ese GID. Con 2 o más, se rechaza (ver §5). La clave del mapa no se guarda. |

Lectura pública: `external_games` solo se lee si `published = true`, y nunca
lleva el GID. `external_game_data` no tiene lectura pública: el GID solo lo
ve el staff en el detalle admin, nunca en listados ni en la tarjeta pública.

## 2. El `payload`: qué cabe y qué no

Campos que ya usan los eventos guardados (todos opcionales):

```json
{
  "mode": "Individual",
  "badge": "INSCRIPCIONES",
  "speed": "x4",
  "max_players": 100,
  "registered_players": 64,
  "starting_units": "5 caballería, 5 blindados, 3 asalto",
  "prize": "15,000 Goldmark + 15 días Premium",
  "featured": true,
  "map": "100x4",
  "duration_days": 30,
  "alliances": 32,
  "discord_registration_url": "https://discord.gg/…",
  "discord_announcements_url": "https://discord.gg/…",
  "whatsapp_url": "https://chat.whatsapp.com/…"
}
```

- `registered_players` es **solo el conteo** (número entero ≥ 0).
- Se pueden añadir otras claves, pero nunca `game_id`, `gid`, `password` ni
  `clave`: el panel las quita y avisa.

## 3. Qué NO incluir jamás

- **Lista de jugadores / inscritos** (nombre + ID de jugador). El JSON que
  la traiga se rechaza con mensaje claro. Solo el conteo.
- **Teléfonos** de nadie (ni de admins ni de jugadores).
- **GID en campos públicos**: ni en `payload`, ni en `description`, ni en
  `subtitle`. Solo en `game_id`.
- **`rules` como texto largo**: siempre array de frases cortas.
- **Fechas inventadas**: si el anuncio no da la hora de inicio, `start_date`
  es `null` aunque el nombre del grupo diga un día (p. ej. "11/12").

## 4. Cómo sacar cada dato del chat de WhatsApp del Batallón

El grupo de inscripción es **un solo grupo reciclado**: se creó el 16 ago 2025
como "Campeonato De Elite 03/09" y solo cambia de nombre por evento
(Élite → Halloween → Rey de los Pro). Para sacar los datos de UN evento,
cortar por fecha y por cambio de nombre, no leer todo el grupo como si fuera
un solo evento.

| Dato | Dónde está en el chat |
|---|---|
| Nombre del evento | Título del grupo en esas fechas + anuncio del torneo (ES/PT/EN/RU/UK, mismo contenido; usar la versión en español). |
| Formato | Anuncio del torneo: jugadores, modo (Solitario / 5 vs 5), velocidad (x4…), país aleatorio, unidades iniciales, máx. héroes, unidades especiales. |
| Premio | Anuncio del torneo ("Premio para el ganador" / top 5 por puntos, según el evento). |
| Reglas | Anuncio del torneo (reglas cortas: expansión + prohibiciones) y, para Élite y Halloween, el reglamento oficial completo que reenvían los admins. En el JSON van como frases cortas; el reglamento largo NO se pega entero. A veces el reglamento completo vive en el grupo de anuncios, no en el de inscripción. |
| Inscritos | Anuncio "ESTADO DE INSCRIPCIÓN — …": `64/100 inscritos [64%]`. Anotar el conteo **y la fecha/hora** del anuncio. Solo el número. |
| Enlaces | Anuncio del torneo: WhatsApp inscripción, Discord inscripción / anuncios / lista de inscritos. `contact_url` = uno solo (el de inscripción); el resto va en `payload`. |
| GIDs por mapa | Anuncios del admin (Franco): `GID: 10894382`, siempre con `Clave: BATALLON`. Solo en anuncios de admin, nunca en mensajes de jugadores. Un GID y un ID de jugador se ven igual (8 dígitos): el GID viene etiquetado "GID:" y lo manda un admin. |
| Fecha de inicio | Solo si el anuncio la da con hora ("inicio viernes 11/09 18:00 GMT0"). Si no, `null`. |
| Resultados / ganadores | **No están en este chat.** Solo dice el criterio (top 5 por puntos, ganador único). Los registros deportivos se piden después con el GID (ver §6). |

## 5. GIDs verificados y JSONs listos para pegar

GIDs sacados del chat de inscripción (export 12.zip, 6 dic 2026). **No inventar
ninguno más.** Lo que no está aquí es `null` / pendiente.

### 5.1 Campeonato de Élite — 7 mapas

El evento general ya existe en la base como `campeonato-de-elite` (sin GID).
Como solo cabe **un GID por fila**, Yoan elige una de estas dos opciones:

- **A. Una fila por mapa** (recomendado si quiere los registros de cada mapa):
  slugs `campeonato-de-elite-mapa-1` … `campeonato-de-elite-mapa-7`, cada uno
  con su GID. La fila general se queda como está.
- **B. Solo el GID principal** en la fila general (Mapa 1, `10894382`) y los
  demás mapas sin registrar.

| Mapa | GID |
|---|---|
| Mapa 1 | 10894382 |
| Mapa 2 | 10894383 |
| Mapa 3 | 10895045 |
| Mapa 4 | 10896095 |
| Mapa 5 | 10897586 |
| Mapa 6 | 10899199 |
| Mapa 7 | 10900948 |

Ejemplo listo para pegar (Mapa 1; para los demás, cambiar `external_id`,
`title` y `game_id` según la tabla):

```json
{
  "source": "batallon",
  "external_id": "campeonato-de-elite-mapa-1",
  "title": "CAMPEONATO DE ÉLITE — MAPA 1",
  "subtitle": "Finalizado · 100 jugadores · Velocidad x4 · Individual",
  "description": "Campeonato de Élite del Batallón Supremacy, Mapa 1. 30 días.",
  "rules": [
    "UNIDADES ESPECIALES y HÉROES permitidos (máx. 1 héroe activo a la vez)",
    "GOLDMARK y CARTAS prohibidos"
  ],
  "contact_url": "https://chat.whatsapp.com/EIyU1x0zFBc9VUvIY8ZQPr",
  "start_date": "2026-09-01T00:00:00.000Z",
  "end_date": "2026-10-04T00:00:00.000Z",
  "published": true,
  "payload": {
    "mode": "Individual",
    "badge": "FINALIZADO",
    "speed": "x4",
    "max_players": 100,
    "duration_days": 30,
    "map": "100x4"
  },
  "game_id": "10894382"
}
```

Los demás mapas, mismo JSON con estos cambios:

| Mapa | `external_id` | `title` | `game_id` | `start_date` |
|---|---|---|---|---|
| 2 | `campeonato-de-elite-mapa-2` | `CAMPEONATO DE ÉLITE — MAPA 2` | `10894383` | `2026-09-01T00:00:00.000Z` |
| 3 | `campeonato-de-elite-mapa-3` | `CAMPEONATO DE ÉLITE — MAPA 3` | `10895045` | `2026-09-02T00:00:00.000Z` |
| 4 | `campeonato-de-elite-mapa-4` | `CAMPEONATO DE ÉLITE — MAPA 4` | `10896095` | `null` |
| 5 | `campeonato-de-elite-mapa-5` | `CAMPEONATO DE ÉLITE — MAPA 5` | `10897586` | `null` |
| 6 | `campeonato-de-elite-mapa-6` | `CAMPEONATO DE ÉLITE — MAPA 6` | `10899199` | `2026-09-11T18:00:00.000Z` |
| 7 | `campeonato-de-elite-mapa-7` | `CAMPEONATO DE ÉLITE — MAPA 7` | `10900948` | `2026-09-11T18:00:00.000Z` |

### 5.2 Halloween — solo el Mapa 2 verificado

El evento general ya existe como `juegos-del-batallon-halloween` (sin GID).
En el chat solo aparece el GID del **Mapa 2: 10939181** (anunciado 28 oct 2026,
inicio jue 29 oct 17:00 GMT+0). Los mapas 1, 3 y 4 **no están en ese chat**:
quedan en `null` y marcados como pendientes, no se inventan.

```json
{
  "source": "batallon",
  "external_id": "juegos-del-batallon-halloween-mapa-2",
  "title": "JUEGOS DEL BATALLÓN: HALLOWEEN — MAPA 2",
  "subtitle": "En curso · 100 jugadores · Velocidad x4 · Individual",
  "description": "Los Juegos del Batallón: Halloween, Mapa 2.",
  "rules": [
    "Está prohibido el uso de Goldmark, cartas, multicuentas, pushing (ayuda ilegal entre jugadores) y exploits",
    "Máximo de 2 héroes activos o en proceso de despliegue",
    "Está prohibido el derecho de paso, compartir mapas entre jugadores y el intercambio de provincias",
    "Los héroes solo se podrán utilizar en tu propio país"
  ],
  "contact_url": "https://discord.gg/KZAAD5TXk8",
  "start_date": "2026-10-29T17:00:00.000Z",
  "end_date": null,
  "published": true,
  "payload": {
    "mode": "Individual",
    "badge": "EN CURSO",
    "speed": "x4",
    "max_players": 100
  },
  "game_id": "10939181"
}
```

### 5.3 Rey de los Pro — sin GID todavía

No hay GID publicado en el chat a 6 dic 2026 (64/100 inscritos). Se registra
el evento con `game_id: null` y se le pone el GID cuando el Batallón lo
publique. Ejemplo completo:

```json
{
  "source": "batallon",
  "external_id": "rey-de-los-pro-2026-12-11",
  "title": "REY DE LOS PRO",
  "subtitle": "Inscripciones · 100 jugadores · Velocidad x4 · Individual",
  "description": "Torneo individual del Batallón Supremacy. Premio al ganador: 15,000 Goldmark + 15 días Premium.",
  "rules": [
    "Expansión por continentes, hay que eliminar a todos los del continente para pasar a otro, islas libres",
    "Pactos de no agresión permitidos",
    "Prohibido compartir mapa y Derecho de Paso",
    "Prohibido Goldmark y cartas",
    "Prohibido exploits, pushing y multicuentas",
    "Máximo 2 héroes activos por jugador",
    "Todas las unidades especiales permitidas"
  ],
  "contact_url": "https://chat.whatsapp.com/IN82uAsyYJM0QOnExcijBG",
  "start_date": null,
  "end_date": null,
  "published": true,
  "payload": {
    "mode": "Individual",
    "badge": "INSCRIPCIONES",
    "speed": "x4",
    "max_players": 100,
    "registered_players": 64,
    "starting_units": "5 caballería, 5 blindados, 3 asalto",
    "prize": "15,000 Goldmark + 15 días Premium",
    "discord_registration_url": "https://discord.gg/yFGj2xDv35",
    "discord_announcements_url": "https://discord.gg/GYugKXca4V"
  },
  "game_id": null
}
```

Datos de ese ejemplo, para verificarlos contra el chat: 100 jugadores,
Solitario, x4, país aleatorio, inicio 5 caballerías / 5 blindados / 3 tropas
de asalto, máx. 2 héroes, premio 15,000 Goldmark + 15 días Premium,
64/100 inscritos a 6 dic 2026 10:35. `start_date` en `null` porque el anuncio
no da la hora (solo "11/12" en el nombre del grupo).

### 5.4 Masters of the Air — sin GID en ese chat

Ya existe como `masters-of-the-air` (sin GID). No hay GID para este evento en
el chat de inscripción: dejar `game_id: null` hasta que aparezca en un
anuncio del Batallón.

### 5.5 TAH / Torneo Alianzas Hispanas IV — POR CONFIRMAR con Yoan

La partida Guerreros Águila vs Mort Imperium es el juego **10966686**, pero
**NO se asigna automáticamente** al evento `torneo-alianzas-hispanas-iv`:
ese torneo tiene 32 alianzas y ese GID es una sola partida del mismo.
Dejarlo marcado como "por confirmar con Yoan" y no ponerlo en ningún JSON
hasta que él lo confirme.

## 6. Registros deportivos: la cola y el freno en la base de datos

El importador de registros (el que pide los datos a Manolo por el proxy) no
dispara todas las peticiones a la vez cuando un evento tiene varios GIDs o
cuando se piden los registros de varios eventos a la vez. Arma una cola y
procesa **de uno en uno, en orden**:

- Estado por GID: `pendiente` → `en curso` → `hecho` / `fallido` (con
  reintento manual) / `ya obtenido hoy`. Un fallo no para la cola: se sigue
  con el siguiente. Un GID ya obtenido hoy no se vuelve a pedir: queda
  marcado con su motivo y su próxima hora permitida.
- Intervalo entre peticiones **configurable** en el panel (pestaña Registros).
  Por defecto **90 s**, mínimo **90 s**.
- Botón **"Obtener registros"** encola, no dispara en paralelo. Hay que
  pulsar **Iniciar**; se puede **Detener** y **Reintentar fallidos**.

### LÍMITES CONFIRMADOS (Yoan, 6 dic 2026)

- **Manolo dijo: 10 s entre peticiones.** Es el mínimo que puso él.
- **Yoan es más estricto, para cuidar la infraestructura de Manolo:**
  **90 s entre partidas distintas** (1 petición cada minuto y medio) y
  **1 sola obtención de registros por partida (por GID) al día**.
- **La cola usa los 90 s y el 1/día por GID, NO los 10 s.** Los 10 s quedan
  documentados como el mínimo de Manolo, no como valor usable.
- El "día" se cuenta en **hora de Nueva York** (America/New_York), la zona
  de Yoan: un GID pedido hoy no se puede volver a pedir hasta mañana 00:00
  de Nueva York.

### El freno vive en la base de datos, no en el frontend

El JS del panel se puede saltar o reiniciar (recargar la página, llamar al
proxy directo), así que el freno NO se confía al frontend. El panel solo
**muestra** la cola, la última obtención y la cuenta atrás que dice el
servidor. Lo que manda es esto:

1. **Tabla `external_game_fetches`** (migración
   `supabase/migrations/20261206_external_game_fetches.sql`): cada obtención
   con éxito deja una fila con `game_id`, `fetched_at` y `fetch_date` (la
   fecha de Nueva York, calculada por la propia BD). Un índice único parcial
   `UNIQUE (game_id, fetch_date) WHERE status = 'hecho'` impone el 1/día
   aunque dos procesos intenten registrar a la vez: la segunda inserción
   falla. Solo las obtenciones con éxito consumen el día: un fallo (429 del
   proxy, caída de red) NO gasta el turno, para poder reintentarlo el mismo
   día. La tabla no tiene políticas para anon/authenticated: solo service
   role (las edge functions) la leen y escriben, igual que
   `external_game_data`.
2. **Función SQL `check_external_game_fetch(p_game_id)`** (en la misma
   migración): decide si se puede pedir ese GID ahora mismo y devuelve
   `allowed`, `reason` (`ok` / `ya_obtenido_hoy` / `espera`),
   `retry_after_seconds`, `next_allowed_at` y `last_fetched_at`. Es el
   único sitio donde vive la lógica del freno.
3. **Edge function `admin-external-games`**, acciones `check_fetch` y
   `record_fetch` (solo staff real, como el resto del panel):
   - `check_fetch` (antes de pedir): llama a la función SQL. Si hay que
     esperar, devuelve además el header `Retry-After` con los segundos que
     faltan. Si el GID ya se obtuvo hoy, devuelve `allowed: false` y no se
     dispara la petición.
   - `record_fetch` (después de pedir con éxito): vuelve a comprobar el
     freno en el servidor e inserta la fila que reclama el día. Si otro
     proceso llegó antes, la BD lo rechaza y se responde `ya_obtenido_hoy`.
   - `list` además devuelve `fetch_state` por GID (última obtención y si
     ya se obtuvo hoy) para que el panel lo muestre sin decidir nada.

### Cómo se verifica el freno en la base de datos

```sql
-- ¿Se puede pedir este GID ahora? (lo mismo que llama check_fetch)
select * from public.check_external_game_fetch('10894382');

-- Últimas obtenciones registradas (una fila por obtención con éxito)
select game_id, fetched_at, fetch_date, rows
from public.external_game_fetches
order by fetched_at desc limit 20;

-- Probar el 1/día: insertar dos veces el mismo GID el mismo día.
-- La segunda inserción debe fallar con violación de unique (23505).
insert into public.external_game_fetches (game_id, status, rows)
values ('99999999', 'hecho', 1);
insert into public.external_game_fetches (game_id, status, rows)
values ('99999999', 'hecho', 1); -- ← debe fallar
delete from public.external_game_fetches where game_id = '99999999';
```

Lo que sí está verificado del proxy (6 dic 2026, en el repo): la Edge Function
`kd-excel-proxy` solo acepta GET y devuelve 429 con header `Retry-After`
cuando hay rate limit. El endpoint de Manolo `/excel countries` devuelve
userID, username, victorypoints, kills, deaths, provinces won/lost y morale.

### Qué falta para conectar la cola al endpoint de Manolo

La cola ya existe en el panel (`web/src/features/admin/externalGamesQueue.ts`,
probada con tests) y hoy descarga por GID con el importador K/D que ya hay en
el repo (`fetchKdRows` → `kd-excel-proxy`) y muestra cuántas filas llegaron.
El panel ya llama a `check_fetch` antes de cada petición y a `record_fetch`
después de cada éxito. Lo que **falta** y no está en este PR:

1. Conectar el fetcher de la cola al endpoint de Manolo `/excel countries`
   (hoy el fetcher es intercambiable: cambiar solo esa función, no la cola).
   **Ese futuro endpoint de importación debe llamar a `check_fetch` antes
   de pedir a Manolo y a `record_fetch` después: es el que pedirá de verdad,
   y la DB es la que manda aunque alguien se salte el panel.**
2. Guardar los registros descargados como clasificación del evento en la base
   (tabla/UX para eso aún no existe; la cola por ahora solo muestra el conteo
   de filas por GID).

## 7. Vía manual (formulario)

Si no hay JSON, el formulario de la pestaña **Manual** tiene los mismos campos
(source, slug, título, subtítulo, descripción, reglas como lista —una por
línea—, imagen, contacto, inicio, fin, publicado, payload: modo, velocidad,
máx. jugadores, inscritos solo conteo, estado, premio, unidades iniciales,
mapa, destacado, payload extra JSON, y GID privado opcional). Crear, editar y
eliminar (con confirmación) usan la misma validación y el mismo guardado que
el JSON: al guardar un slug que ya existe, se actualiza esa fila.

## 8. Plantilla vacía (copiar y rellenar)

```json
{
  "source": "batallon",
  "external_id": "",
  "title": "",
  "subtitle": "",
  "description": "",
  "rules": [],
  "image_url": "",
  "contact_url": "",
  "start_date": null,
  "end_date": null,
  "published": false,
  "payload": {
    "mode": "",
    "badge": "",
    "speed": "",
    "max_players": 0,
    "registered_players": 0,
    "prize": ""
  },
  "game_id": null
}
```

Reglas de oro al rellenar: si un dato no está en el anuncio, va en `null` o
vacío, nunca inventado; el GID solo si lo publicó un admin etiquetado "GID:";
la lista de jugadores nunca entra, solo el conteo.
