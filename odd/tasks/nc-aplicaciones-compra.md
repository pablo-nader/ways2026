# Applying purchase credit notes to invoices

## Objective
A confirmed purchase credit note (C-NCA/B/C) works as a credit that can be applied to the
supplier's confirmed invoices, lowering their pending balance exactly like a payment application.

## Problem
Owner scenario: invoice 16900, NC 7100, invoice 9200, pago 19000. The supplier saldo is 0, but an
invoice stays pending for 7100. The pending balance of an invoice comes only from `aplicaciones_pago`
plus forgiven rounding (`LectorDePagadoPorCompra`). An NC never applies to an invoice, and
`ServicioDePagos.BloquearCompraAsync` rejects it (`compra_es_nota_de_credito`). PR #641 left this
out of scope on purpose; `id_comprobante_compra_asociado` is only informative.

## Why
Without this, an invoice corrected by an NC can never be fully paid/cancelled.

## Scope
- New tenant table `aplicaciones_nota_credito_compra` (NC → invoice, importe > 0), docs/10 part 05.
  Applying does NOT touch `proveedores.saldo` nor the ledger (the NC already lowered it on confirm).
- `LectorDePagadoPorCompra` and the `estadoPago` SQL filter / list sort-by-pendiente (#657) count NC applications.
- NC disponible = total − live applications. Apply to up to N invoices of the same supplier, unapply.
- Auto-apply on NC confirm when `id_comprobante_compra_asociado` is set: min(NC total, invoice pendiente).
- Annulling an NC releases its applications; annulling an invoice keeps the existing 409 rule.
- Web: show NC disponible, apply action on NCs, NC credit selectable in the invoice payment modal.

## Out of scope
- FIFO auto-application of payments. Sales-side NCs.

## Constraints
- Locks: invoices by id ascending, then the NC (same order as pagos aplicaciones); single read under lock.
- DB backstops: triggers so sum per NC ≤ NC total and sum (pagos + NC) per invoice ≤ invoice total.

## Tasks
- [x] T1 Backend: schema + migration + domain + services + endpoints + tests + docs/10 — route: delegated (writer, 2+ non-trivial files)
- [x] T2 Web: NC disponible, apply/unapply on NC, NC credit in ModalDePagoDeCompra + tests — route: delegated (writer)

## Delivery
Strategy `ask-on-risk` resolved as stacked-to-main (owner's standing choice): PR1 = T1, PR2 = T2.

## Progress / evidence
- Exploration done (2026-12-05): root cause confirmed at `LectorDePagadoPorCompra.cs:29-43`.
- T1 done (2026-12-05), commit see git log on `pnader/nc-aplicaciones-compra` (feat(compras) aplicaciones de notas de crédito). Verification: solution build OK; Ways.Application.Tests 1744/1744; Ways.Domain.Tests 2728/2728; targeted integration set (new classes, structural guards SuperficieDeAutorizacion/AislamientoDeTenant, affected compras/pagos/migration classes) 520/520. Mutation evidence recorded for lector, list query, pago `lugar`, edit tope, auto-apply min, annul release, combined trigger sum, RLS, retry strategy, auto-apply placement.
- Decisions: annulling an invoice releases its NC applications; no backfill of existing NCs; confirm keeps FOR SHARE on the associated invoice (auto-apply runs after the proveedor lock); residual: annulling an NC does not revert a redondeo an invoice closed relying on it.
- T2 done (2026-12-05), branch `pnader/nc-aplicaciones-compra-web`. Built: ModalDePagoDeCompra lists the supplier's NCs (tick + editable amount, shared saldo cap with pagos a cuenta, `notasDeCredito` in the POST, NC-only request valid with `pago: null`); new ModalDeAplicacionDeNotaDeCredito (estado, aplicaciones with Quitar, pending invoices of the proveedor) opened from the Compras list row (Admin, confirmed NC) and from the NC detail in CompraEditor; CompraEditor invoice detail shows applied NCs (NotasDeCreditoAplicadasDeCompra); CuentaCorrienteDeProveedor shows "Disponible en notas de crédito sin aplicar" (Admin only); audit catalog gains compra.notaaplicacion / compra.notadesaplicacion (26 -> 28). Error codes need no web mapping: every screen shows the server's Spanish `ErrorApi.message`. Verification: see commit message / report (tsc + vite build, oxlint, full vitest).
