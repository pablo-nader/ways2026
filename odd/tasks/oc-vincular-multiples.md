# OC: link several compras, and act on the order from its own page

## Objective

One purchase order (OC) can be fulfilled by several compras (a 450k order invoiced as 300k + 150k), and every action
offered by the orders grid is also available from the order page.

## Problem / why

Suppliers split an order into several invoices (the items do not fit one printed form). The S11 rule "one reception
finishes the order" rejected every compra after the first one (`409 orden_compra_ya_recibida`), both when linking and when
confirming, so the second invoice could never be tied to the order. The order page only offered "Ver compras" and
"Volver a pedir faltantes".

## Decisions

- The one-reception rule is replaced: any order that is not `anulada` admits another compra. The state was already derived
  from the sum of all confirmed linked compras, so the projection does not change.
- `recibida` admits links too: two linked drafts would otherwise leave the second one impossible to confirm, and a hand-marked
  order could never get its invoice. `orden_compra_ya_recibida` disappears.
- `POST /api/ordenes-compra/{id}/vincular-compra {idCompra}` becomes `POST .../vincular-compras {idsCompra}`: one transaction,
  all or nothing. Locks: compra headers ascending by id, then the order. One projection, one audit row per confirmed compra.
- Web: "Registrar recepcion" is offered on `Pendiente` and `Parcial` (the editor already pre-fills only what is missing);
  "Vincular compras" on everything but `Anulada`.
- Order page shows only the available actions, reusing `accionesDeOrden`. With unsaved edits they are inert.
- No schema change.

## Tasks

- [x] T1 Backend: rule, plural endpoint, tests, doc 05 (delegated: 2+ non-trivial files)
- [x] T2 Web: multi-select modal, actions on the order page, tests (delegated: 2+ non-trivial files)
- [x] T3 Visual check in the running app
- [ ] T4 judgment-day, PR

Out of scope: unlinking a compra from the order.

## Delivery

One PR with one commit per task: the endpoint contract and its only consumer change together.

## Evidence

T1: domain 3143, application 2020, OC/compras/authorization integration 356 green. Killed mutations: pending-only rule, always-true rule,
no id dedup, no empty-list guard, skipped projection. Not mutated: supplier/PV mismatch, annulled compra, atomicity (tests exist).
Discarded drafts are physically deleted, so `comprobantesLigados` needs no extra filter.

T2: `tsc -b` clean, 410 tests of the touched areas green. Killed mutations: row double toggle, selection pruning, write re-entrancy,
unsaved-changes gate, inert toolbar while annulling or linking, action availability per state.

T3: checked in the running app against a throwaway database. 300k + 150k linked together -> Recibida; one of them alone -> Parcial with
register, link, re-order and view; annulling from the order page -> Anulada.

T4: both judges clean of severe findings. One WARNING fixed: the form stays inert while the order is re-read after linking (test, mutation
killed). Accepted as is: the comment in the already applied migration describes the rule of its time.
