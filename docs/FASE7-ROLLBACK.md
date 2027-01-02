# Fase 7 — respaldo y rollback (2 ene 2027)

La administración de AllianceHub se retiró y vive en el Panel de
Alianzas (panel.alliancehub.app). AllianceHub queda como cara
pública: partidas, rankings, alianzas, creadores, reglamento,
registro de jugador/líder/oficial y cuenta.

## Respaldo
- Tag `respaldo-pre-fase7-2027-01-02` en Alliance-hub
  (main `c41e926`, con el admin completo) y en panel-de-alianzas
  (main `2b22c96`, Fase 6).
- Migración `0036_fase7_conducta_global_reglas.sql` en el repo del
  Panel: aditiva (RPC nuevas + políticas de historial/precedentes).
  No borra datos ni tablas.

## Rollback
1. AllianceHub: revertir el merge de la Fase 7 (o desplegar el tag
   de respaldo) devuelve el admin, mi-espacio y oficial tal cual.
   Las rutas viejas dejan de redirigir al Panel.
2. Panel: revertir el merge de la Fase 7 del Panel quita la
   pestaña Conducta global; la migración 0036 puede quedarse
   (RPC sin uso, sin efecto) o revertirse soltando las funciones
   `admin_conduct_*` y restaurando las políticas anteriores de
   `rule_section_history`/`rule_precedents`.
3. Edge functions tocadas (`discord-notify` enlaces al Panel,
   `kd-excel-proxy` origen Panel): redesplegar la versión del tag
   de respaldo si hiciera falta.

## Rutas retiradas → Panel
`/admin/*`, `/mi-espacio`, `/oficial/alianza` y
`/alianza/sanciones` redirigen a `panel.alliancehub.app/?area=…`
con el área equivalente (mapa en `web/src/lib/panelRedirect.ts`,
probado en `panelRedirect.test.ts`).
