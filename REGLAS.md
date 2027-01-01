# Reglas de operación de clanes (El Bruto)

Última actualización: 2027-01-01

## Grupos de clanes

### 1. Equipo MOM — clan 765 (lista `mom_55.json` = 50 MOM + 5 GODS originales)
- **Único grupo que entra al torneo.** (`TOURNAMENT_ONLY_CLAN_IDS="765"` en `diario-mom.yml`; el script solo inscribe a miembros del clan 765).
- **Ciclo completo diario:** 10 combates + **3 extras comprados** con monedas (`comprar_jugar_mom_todo.js`) + combates que otorgue la recompensa/calendario → jugar **todos** los combates disponibles, reclamar la recompensa diaria y quedar inscrito en el torneo.
- Entrenamiento **lento / con calma** (9–22 s por combate, 45–120 s entre cuentas, `max-parallel: 12`).

### 2. GODS (817) y GODS2 (1561) — ~26 + 26 cuentas
- **NO entran al torneo.** (`SKIP_TOURNAMENT=1` en `entrenar-gods.yml`; los 5 GODS que van en `mom_55.json` quedan excluidos por `TOURNAMENT_ONLY_CLAN_IDS="765"`.).
- **Mismo ciclo de entrenamiento completo + recompensas que MOM** (sin torneo): 10 combates diarios + **3 extras comprados** + combates extra de recompensa → jugar todo y reclamar recompensa diaria.
- `entrenar-gods.yml` (schedule diario) los entrena; `comprar_jugar_mom_todo.js` les compra y juega los 3 extras.

### 3. Resto de clanes de soporte
(LEGION 500: 1151–1160; FURIA: 1162–1167; clanes nuevos: 1549, 1551–1554; La Vieja Guardia 1161; limpieza 1210–1229; líderes de guerra nuevos)
- **Solo se entrenan y reclaman recompensas:** juegan todos los combates disponibles (10 diarios + los que otorgue la recompensa) y reclaman su recompensa diaria.
- **NO entran al torneo** y **NO compran combates extra**.
- Nunca pelean contra brutos propios (`PROPIOS`) ni contra la lista negra (`evitar_batallas.json`).

## Reglas generales
- Reinicio diario de combates: 22:00 Chile (01:00 UTC en verano).
- Los workflows `schedule` de GitHub se atrasan ~7 h: **no** usar condiciones tipo "hora Chile == 22" en workflows programados (el run queda en verde sin trabajar). Mejor idempotencia + reintentos.
- Recompensas: máximo 3 por IP y día → repartir en grupos de ≤3 cuentas por runner.
- Tokens solo cifrados (`tokens_MOM_actions.json.enc`); nunca exponer tokens ni contraseñas.
- Loop de creación `s_` pausado hasta nuevo aviso.
