# POS: suppliers of the day ("Pedidos")

## Objective

From the desktop POS, the cashier sees the suppliers whose order day is the selected date
(from the supplier calendar of #704…#710 / #724), opens the purchase order (OC) of that day
with its lines at final cost (IVA included), marks it received (or unmarks it), and pays it
from the turn's cash. Suppliers without an OC show greyed out.

Approved prototype (owner, 2026-12-07): https://claude.ai/artifact/5q2WQFSRcZeJkseXMFyHW3
(`project/Main.dc.html`; artboards Pedido, Pago, Claro).

## Owner decisions

- 2026-12-07: from the order the cashier can "Marcar recibido" (no quantity check, no
  line-by-line reception), "Desmarcar recibido" (only what was marked by hand), and "Pagar"
  with a free amount split across payment methods (it may differ from the OC total).
- 2026-12-08: the cashier (Vendedor included) sees the order's final costs, subtotals and
  total on this POS screen only. `PuedeVerCostos` stays as is everywhere else; the exception
  lives in a POS-only endpoint.
- UI without explanatory text; short labels; Mostrador tokens; POS sizes (`control-lg`).

## Scope / slices (stacked PRs, `stacked-to-main`)

- S1 — read: POS endpoint + "Pedidos" screen (list of the day, ‹ Hoy ›, greyed suppliers,
  read-only order modal at final cost). Footer: Cerrar.
- S2 — received: manual received flag on `ordenes_compra` (who/when), estado projection
  honours it, mark/unmark endpoints for the POS, buttons in the modal.
- S3 — pay: payment from the order (turn cash, lines by payment method, free amount) linked
  to the OC; "Pagado $ X" badge in the modal and the list; difference vs OC total with sign.

Out of scope: editing OC lines, offline queue (screen is online-only, like Pagos del turno).

## Tasks

- [x] T1 (S1) `GET /api/pos/pedidos-del-dia` + screen + nav + tests. Route: delegated
      (writer trigger: backend + web files).
- [x] T2 (S2) manual received flag, migration, endpoints, modal buttons, tests. Route: delegated
      (writer trigger: backend + web files).
- [x] T3 (S3) payment linked to the OC, modal payment view, tests. Route: delegated
      (writer trigger: backend + web files).
- [x] T4 judgment-day per slice, visual check against the prototype, PRs + auto-merge + Auto-fix.
- [x] T5 `pos-v0.28.0` release (Ways.Desktop bump). Tagged on #736's merge `486d5e6e` after
      the #735 deploy published; the release workflow is green with installer + `latest.json`.
- [ ] T6 follow-ups: (a) after a 409 caused by a concurrent change (mark, unmark, pay) the modal
      and list refetch the day and show the fresh order; (b) the POS list greys suppliers
      marked "sin pedido" (#727) with a "Sin pedido" badge. Route: delegated (writer trigger:
      backend + web files). Release: Ways.Desktop 0.29.0 (`pos-v0.29.0` after the deploy).

## Checks

- Backend: `dotnet test tests/Ways.UnitTests` / `tests/Ways.Domain.Tests` and the touched
  integration test classes, plus structural guard tests (`structural-guard-tests` skill).
- Web: `npx vitest run` (`--maxWorkers=4`), `npx tsc -b`, `npx oxlint`.
- Visual: screenshots dark/light compared to the prototype artboards.

## Progress

- 2026-12-08: T6 implemented on branch `pnader/pos-pedidos-seguimientos`. (a) `PantallaDePedidos`
  keeps a read generation (`generacionRef`, bumped by every read, day change and unmount); on
  409 `orden_anulada` / `orden_ya_recibida` / `orden_no_marcada` (mark, unmark) and
  `orden_ya_pagada` / `orden_anulada` (pay) the message shows in the modal alert and `refrescarDia`
  refetches silently, replacing the open order by id (a vanished order, i.e. annulled, closes the
  modal and the server message moves to the dismissible screen-level `aviso`, only if the modal
  still shows that order when the refetch lands; a late response for another day is ignored). The payment view hands the 409 to the
  detail view, which returns to the order view. (b) `PedidoDelDiaDePos.SinPedido` = the calendar
  already computed for that day/PV (`CalendarioDePedidos.PedidosDelDia`, soft-deleted marks
  excluded by the query filter, marks scoped by PV): with an order the calendar nulls the mark, so
  the order wins and stays openable; a supplier without order and without mark now reads
  "Por hacer" instead of "Sin pedido" so the two states differ. No DB change. Checks: Vitest
  `src/pos src/api` 3850/3850, `tsc -b` clean, oxlint 0 errors; Application.Tests 1988/1988;
  integration `PedidosDelDia|SuperficieDeAutorizacion` 51/51. Mutation proof: no-op `alConflicto`
  fails 6 tests, removing the generation check fails the late-response test.

- 2026-12-08: T6 judgment-day round 1 fix (JD-1..3): a successful write bumps `generacionRef` so an in-flight refetch cannot overwrite it; a failed refetch closes the modal and shows the day read-error state with Reintentar; when the refetch no longer has the order (annulled) the modal closes and the server message stays in a dismissible screen alert (cleared on opening another order or changing day); `orden_anulada` tests now mock the refetch without the order. Mutation proof: removing the bump fails the in-flight-refetch test; no-op'ing the refetch failure fails the read-error test. Mutation results observed for that round (removing the generation bump in `actualizarOrden` fails only the JD-1 test; replacing the refetch-failure handler fails only the JD-2 test).

- 2026-12-08: T6 judgment-day round 2 fix (N1..N3): one test per live clearing path of the screen
  `aviso` (open another order, change day with the new read pending); the `setAviso(null)` in
  `reintentar` was removed as dead code: the aviso is only set while the list is loaded and every
  way to reach the read-error state (day change, 409 refetch failure) already clears it or never
  sets it, and no test could kill it (mutation re-adding it: 37/37 pass). `refrescarDia` now sets
  the aviso only when the modal still shows the vanished order (`abiertoRef`), with a test where
  the user closed it and opened another order before the refetch landed. Mutation proof: removing
  the clear in `irA` fails only the change-day test; removing it in `alAbrir` fails only the
  open-another-order test; dropping the `abiertoRef` condition fails only the closed-and-reopened
  test. Observed: Vitest `src/pos src/api` 3856/3856 (121 files), `tsc -b` clean, oxlint 0 errors
  (warnings pre-existing).

- 2026-12-08: T4 done: #733 (S1), #734 (S2) and #735 (S3) merged to main with green CI,
  each child restacked on main before its merge. T5: Ways.Desktop bumped to 0.28.0 (package,
  lock, Cargo, tauri.conf); tag `pos-v0.28.0` goes on the merged bump after the server deploy
  has published.
- 2026-12-08: S3 restacked on S2 as branch `pnader/pos-pedidos-pagar`. Judgment-day: no
  CRITICAL; both judges confirmed two WARNINGs (no DB backstop for "one live payment per OC",
  same-key retry losing the race got a spurious ErrorDominio). Fixed in `fa67bc28` (partial
  unique index `ux_pagos_orden_compra_viva` → 409 `orden_ya_pagada`; replay catch mirrors the
  admin path), mutation-proven, scoped re-judgment: both resolved, no new findings → APPROVED.
  Visual check: payment view aligned to the prototype (header row, ghost "Agregar medio",
  "− $" spacing, 18px input, 26px total, no ✕ with one line); the payment shows in Caja ›
  Pagos as Proveedores. Info: S2's migration Designer predates #727's model (only matters
  for `migrations remove`).

- 2026-12-08: mapped the surface (calendar is weekly, `OperacionDePos`; OC detail nulls money
  for Vendedor; no manual-received endpoint; `POST /api/pagos` has no OC link).
- 2026-12-08: S1 judgment-day APPROVED after one fix round (JD-1 "Hoy" already on today
  froze the spinner, fixed in `0ea33a86` with a regression test). Info, not fixed: the items
  read lacks `DeletedAt == null` (latent: no code soft-deletes OC items), supplier codes are
  read once per order (N+1, bounded by suppliers of the day).
- 2026-12-08: S1 visual check against the prototype (dark/light, list and OC modal): first
  pass found 7 gaps (greyed row, 920px column, chevron, nav active, 48px modal buttons,
  title); fixed in `69f9e758`, re-checked: matches except the shell's existing header and
  orange "Vender" (outside the slice). Captures: branch `pr-capturas/pos-pedidos`. Scoped
  dual check of the style delta: no findings.
- 2026-12-08: T1 done on branch pnader/pos-pedidos-s1 (integration 27/27 incl. SuperficieDeAutorizacion, Application.Tests 1988/1988, web pos+api+calendario 1486/1486, tsc and oxlint clean). No DB change.
- 2026-12-08: S2 restacked on the current S1 tip as branch `pnader/pos-pedidos-recibida`.
  Judgment-day APPROVED in round 1 (no CRITICAL/WARNING; info: new CHECKs not mapped in
  ManejadorDeErrores — unreachable from the API; a 409 after a concurrent change keeps the
  stale modal until reload; a marked OC can only be undone from the POS). Visual check: footer
  buttons, Recibida badge and list row match the prototype; Desmarcar returns to Pendiente.
- 2026-12-08: T2 done on branch pnader/pos-pedidos-s2 (stacked on S1). Model: ordenes_compra + fecha_recibida_manual timestamptz NULL + id_usuario_recibio_manual int NULL (FK usuarios RESTRICT, index), CHECKs ck_ordenes_compra_recibida_manual_par / _estado; nullable, no backfill. Projection honours the mark (ProyectorDeEstadoDeOrden.Proyectar recibidaManual). POST|DELETE /api/pos/pedidos-del-dia/ordenes/{id}/recibida return OrdenDelDiaDePos (+recibidaManual). Domain 3075, Application 1988, integration slice 97/97, web pos+api 1459, tsc/oxlint clean. No audit row: OC writes have none and AccionAuditada is outside the S2 surface (follow-up).
- 2026-12-08: T3 done on branch pnader/pos-pedidos-pago (stacked on S2). Model: pagos + id_orden_compra int NULL (composite FK fk_pagos_orden_compra (id_orden_compra, id_tenant) -> ordenes_compra RESTRICT, index ix_pagos_orden_compra); nullable, no backfill; migration PagosOrdenCompra. POST /api/pos/pedidos-del-dia/ordenes/{id}/pago {claveDeIdempotencia (required GUID), lineas} registers a categoria Proveedor / CajaTurno payment through InsertarPagoAsync (OC lock after the turn lock, then key replay, orden_anulada, orden_ya_pagada); OrdenDelDiaDePos + pagado (sum of live payments, null if none). POST /api/pagos cannot set id_orden_compra (not on its DTO). Mutation proof: disabling the orden_ya_pagada check fails 2 tests (sequential second payment, concurrent double payment); removing the OC lock fails the concurrent test. Web: PagoDePedido view inside the modal, Pagar button / "Pagado $ X" badge / list badge. Domain 3081, Application 1988, web pos+api 1480, tsc and oxlint clean, integration slice (PedidosDelDia|Pagos|OrdenesCompra|SuperficieDeAutorizacion) 521/521.
- 2026-12-08: T3 follow-up (owner decision: the OC payment is editable like any payment). Verified, no code fix needed: edits mutate the pago row in place (PUT /api/pagos/{id} POS with turn open, PUT /api/pagos/administracion/{id} any turn, origen change via the same PUT) so id_orden_compra is kept and ux_pagos_orden_compra_viva never fires; admin edit/origen change on a closed turn recalculates the arqueo (esperado + original mark); DELETE /api/pagos/administracion/{id} soft-deletes the row, frees the index (pagado null) and the OC can be paid again from the POS, also after a closed turn. The payment appears in Caja > Pagos (GET /api/pagos is unfiltered). Six integration tests added in PedidosDelDiaPosEndpointsTests. No guard added, so no mutation proof. Known edge: an admin edit may change categoria/proveedor of the payment while it stays linked to the OC.
