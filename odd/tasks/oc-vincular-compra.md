# OC: link an existing compra

## Objective

From a purchase order (OC), besides "Registrar recepción" (new compra pre-filled from the OC), let the user
link the OC to a compra that was already loaded separately.

## Problem / why

Compras are sometimes loaded on their own (factura arrives first, MCP draft, etc.). Today the only way to tie
them to the OC is impossible from the UI: the compra editor shows the OC link but has no selector, and the OC
screen can only create a new compra. The OC stays `pendiente` forever and its coverage is wrong.

## Current model (evidence)

- Link is `comprobantes_compra.id_orden_compra` (nullable composite FK, non-unique index). No schema change needed.
- `ServicioDeCompras.ExigirOrdenLigableAsync` validates: OC exists in tenant (404), not anulada (409),
  new reception requires `pendiente` (409 `orden_compra_ya_recibida`), same proveedor and punto de venta (400).
- Confirmed-compra edit (`ServicioDeCompras.Edicion.cs`) already re-links: locks OCs ascending, re-projects
  OC estado, propagates cost to OCs after commit.

## Scope / decisions

- New endpoint `POST /api/ordenes-compra/{id}/vincular-compra` `{ idCompra }` (GestionDeCatalogo).
- New read `GET /api/ordenes-compra/{id}/compras-vinculables`: same proveedor + PV, `id_orden_compra IS NULL`,
  not anulada, not nota de crédito.
- Linkable compra: borrador or confirmada, no OC yet, not anulada, not NC. OC must admit a new reception
  (`pendiente`), same rule as today. Confirmed compra re-projects the OC estado and propagates cost.
- Out of scope: unlinking, changing the OC from the compra editor.

## Tasks

- [x] T1 Backend: endpoint + vinculables read + integration tests + docs 05 (route: delegated, 2+ non-trivial files) - commit 68a044d1
- [x] T2 Web: "Vincular compra" action in OC list + picker modal + tests (route: delegated, stacked on T1) - commit bcf37427
- [x] T3 Web: compra created from an OC proposes the OC `fecha_esperada` as fecha del comprobante (route: inline, one file + test) - commit b9c0d916
- [ ] T4 Calendar: an OC created from a calendar suggestion with a date other than the expected day still marks
      that pedido as made (holidays, route changes). Route: explore first, then delegated.

## Delivery

Strategy `ask-on-risk` already resolved by project policy: stacked-to-main, one PR per task.

## Evidence

T1 (commit 68a044d1, branch feat/oc-vincular-compra):
- Route: delegated writer (2+ non-trivial files). Service in `ServicioDeCompras.Vinculacion.cs`, read in `ServicioDeOrdenesDeCompra`.
- Locks: compra header FOR UPDATE, then OC FOR UPDATE, then `ExigirOrdenLigableAsync(esRecepcionNueva: true)`; no familias/stock/lot/supplier locks.
  Form (b) no-retry strategy, registered in `EscriturasSinReintentoEstructuralesTests`.
- Audit: confirmed compra only, as `compra.edicion` (id_orden_compra null -> OC, no stock/cuenta diffs). Borrador is not audited,
  same as a draft edit. No cost propagation: linking changes no article cost.
- Tests: `OrdenesDeCompraVincularCompraTests` 22 green; with the other compras OC suites 135 green; `Ways.Application.Tests` 1990 green;
  `SuperficieDeAutorizacion|AislamientoDeTenant|RutasDeLaSpa` 121 green.
- Mutation evidence (mutate, test fails, revert): no compra_ya_vinculada, no NC check, no anulada check (also the pause race), esRecepcionNueva=false,
  no re-projection, no audit, and each vinculables clause (proveedor, PV, sin orden, anulada, NC, null-date ordering, date direction, total hidden for Vendedor).

T2 (commit bcf37427, branch feat/oc-vincular-compra-web):
- Action `vincular` ("Vincular compra", chain-link icon) sits right after the recepcion/repetir slot, writers only (Admin). Enabled only on a
  Pendiente order: Anulada/Recibida give the recepcion reasons, Parcial gives "Solo una orden pendiente" (the server rejects a non-pendiente order).
- Modal `ModalDeVincularCompra`: generation-gated read, sortable grid (Comprobante, Fecha, Estado, Total), radio per row, write with sync ref + inert modal;
  404/409/503 re-read the list; the server message is shown. Page toast "Compra vinculada" and list refresh.
- Tests: modal 13, page suites (OrdenesDeCompra*, ordenesDeCompra/*, api) 291 green. Mutations killed: no re-entrancy ref, no read generation.
T3 (commit b9c0d916):
- CompraEditor precarga sets `fechaComprobante` = min(fechaEsperada, today); null -> today. The form has no fecha de recepcion field (the server stamps it on confirm).
- Tests: 4 new in CompraEditor.test.tsx; mutations killed: no cap at today, no precarga of the date.
