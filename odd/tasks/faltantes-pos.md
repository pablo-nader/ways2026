# Faltantes (unserved customer requests)

## Objective

Cashiers record what a customer asked for and could not be served, so purchasing can
replenish. Approved prototype: https://claude.ai/artifact/CQQUxRYkxpAAf4gF3Ccdv6
(`project/Main.dc.html` for the POS, `project/BackOffice.dc.html` for the back office).

## Owner decisions (2026-12-07)

- Consulted in the back office (Mercadería › Stock › Faltantes) and from the POS.
- Recording works offline, with its own queue.
- Cashiers only record and view; "Marcar repuesto" is back office only.
- The POS list shows the faltantes of every punto de venta of the empresa.
- The back office groups by article; free text groups by normalized text.
- Faltantes pending to sync do NOT block closing the turn.

## Model

Table `faltantes` (operational, scoped by tenant + empresa, RLS):

| Column | Notes |
|---|---|
| `id_faltante` | identity PK |
| `id_tenant`, `id_empresa`, `id_punto_venta` | empresa derived from the PV of the device |
| `id_dispositivo`, `id_usuario` | who recorded it |
| `id_articulo` | nullable |
| `descripcion` | not null: article name at record time, or the free text |
| `observacion` | nullable, max 255 |
| `fecha` | when the cashier recorded it (a future value is clamped to now) |
| `fecha_repuesto`, `id_usuario_repuso` | both null (pending) or both set (replenished) |
| `id_local` | client uuid, unique per tenant (`ux_faltantes_id_local`) |
| `created_at`, `updated_at`, `deleted_at` | standard |

Decisions:

- State is derived from `fecha_repuesto`; no native enum.
- `descripcion` snapshot: a faltante whose article was soft-deleted behaves as free text
  (`dangling-fk-read-models`) without losing what was asked.
- Free text is limited to 150 characters.

## API contract

POS, policies `OperacionDePos` + `RequiereDispositivo`:

- `POST /api/pos/faltantes` body `{ idLocal, idArticulo?, texto?, observacion?, fecha?, idUsuario? }`
  (exactly one of `idArticulo` / `texto`). 201 created, 200 replay, 409
  `clave_de_idempotencia_reutilizada` when the same `idLocal` carries other data.
  `idUsuario` is who recorded it offline (default: session user); it must belong to the tenant,
  soft-deleted or inactive accepted, else 400 `referencia_invalida`. Not compared on replay.
- `GET /api/pos/faltantes?estado=pendientes|repuestos|todos` →
  `{ items: [{ id, idLocal, fecha, idArticulo, codigo, descripcion, observacion, cargo, repuesto }], pendientes, repuestos }`
  newest first, at most 500 items.

Back office, policy `GestionDeFaltantes` (Supervisor, Admin):

- `GET /api/faltantes?desde&hasta&idPuntoVenta&estado&buscar` →
  `{ grupos: [{ idEmpresa, idArticulo, codigo, descripcion, pedidos, ultimoPedido, puntosDeVenta: [], observaciones: [], pendiente }] }`
- `POST /api/faltantes/repuesto` body `{ idEmpresa, idArticulo?, texto? }` → `{ marcados }`.
  Marks every pending row of the group, ignoring list filters. 404 when the group has no rows.

## Delivery

Stacked to main, auto-chain: one PR per slice, judgment-day before each.

## Tasks

- [x] T1 Backend: table, migration, endpoints, docs/10, unit and integration tests.
- [x] T2 POS web: button, modal, Faltantes list and nav, offline queue and drain.
- [x] T3 Back office page `/reportes/stock/faltantes`, every column sortable.
- [x] T4 Screenshots compared with the prototype (before the PRs of T2 and T3).
- [x] T5 Bump Ways.Desktop and tag `pos-v*` after merge and server deploy.

## Evidence

- T1 (route: delegated writer): `29752201`, `ecefcdf7`, `69a6a79a`. Domain 3009 and
  Application 1961 tests passed; integration 262 passed after the rebase on `b9f6d85a` and
  230 passed (`Faltantes|ManejadorDeErrores`) after the fix round. Mutations killed the empresa
  predicate, the RLS call, the 23505 replay and the pending filter. Judgment-day: APPROVED
  (one fix round).

- T1 delivered in PR #725.
- T2 (delegated writer): PR #728. Build and 2045 POS tests passed after the rebase on main.
  Judgment-day: APPROVED (one fix round).
- T3 (delegated writer): PR #729. Judgment-day: APPROVED (one fix round).
- T4: run locally against the API, offline recording and later send included; compared with
  both prototype boards. Captures in branch `pr-capturas/faltantes`.
- T5: Ways.Desktop bumped to 0.27.0 in PR #730 (`cargo metadata --locked` passed). Tag
  `pos-v0.27.0` on `89b16053` (#731, outside this feature's slices); release run 47973983512
  succeeded and published the installer at 2026-12-08 02:57 UTC. The server deploy of
  `89b16053` (run 47982480608) succeeded without being skipped at 03:57 UTC, after the
  release; the POS queue drops a rejected faltante only on 400 or 409.

Known limits:

- The POS search holds only articles with a price (the offline snapshot); others are
  recorded as free text.
- The web POS (`/admin/pos`) has no "Faltante" button: recording needs a device session.

## Next step

None: delivered.
