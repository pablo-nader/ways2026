# articulos-compuestos

## Objective

A composite article has a recipe. Selling it takes stock from the components, not from the
article itself. Example: "Pebete de jamón y queso" = 1 pebete + 0,100 kg jamón + 0,100 kg
queso + 2 mayonesa sachets, plus the cost concept "film".

## Problem

Ways can only sell what it stocks. Combos are a discount spread over lines and families force
one price and cost; neither is a recipe. Requested and designed (commented prototype) by the
owner, approved 2026-12-13. Prototype: artifact `67f114f3-31b6-4128-9100-7f8186288d74`
(`Composicion.dc.html`, `Buscador.dc.html`).

## Scope and coordination

A parallel session (`articulos-base`) owns `Articulo.cs`, its configuration, `ArticulosEndpoints`,
article DTOs, `FormularioArticulo`, `PestanaGeneral`, `useFormularioDeArticulo`, grids and menu.
This feature adds no column to `articulos`. Shared files get small additive edits only. A
migration is regenerated on top of `origin/main` if the other session merged one first; the
snapshot is never hand-resolved.

## Owner decisions

- A recipe has components (article + quantity) and cost concepts without stock (name, quantity,
  unit cost local to that recipe).
- No composite inside a composite, and not itself, for now. The model must allow nesting later:
  the restriction lives in a Domain rule, not in the schema.
- No pre-assembly: the composite has no stock of its own. "Alcanza para N" is the minimum over
  components; concepts do not count.
- Sale deducts components in the same transaction; current negative-stock policy applies.
- Void and return restore exactly what that sale consumed, even if the recipe changed.
- The composite cost is computed and never typed; price and margin work as always, only in
  "Precios y costo".

## Design decisions taken by the agent (owner may overrule)

- D1. One table `articulos_componentes`; an article is composite when it has rows. Each row is
  either a component article or a concept. A composite needs at least one component article.
- D2. The computed cost is persisted in `articulos.costo_nominal`, the single source every reader
  already uses (margin, price floor, sale cost snapshot, profitability, valuation, grids, POS
  snapshot). It is recomputed in the same transaction by every writer of a component's cost
  (article edit, family grouping, purchase confirm, confirmed purchase edit) and by the recipe
  write. If any component has no cost the composite cost is NULL, not a partial sum. A composite
  keeps `costo_lista` NULL, discount 0 and internal tax 0; the server rejects typed cost.
- D3. `items_comprobante_venta_consumos` snapshots what each sale item consumed (article, lot,
  quantity); `items_remito_consumos` does the same for remito items, which are what moves their
  stock (invoicing a remito does not move it again). Returns restore from it, proportionally to the quantity returned, and exactly on the
  full return. Voids negate the stored movements, as today. An item sold before the article was
  composite restores the article itself.
- D4. Lot-controlled components are allowed: each takes one FEFO lot per line, like a sale line.
- D5. Lock order stays `EscritorDeStock`'s: every stock entry of a document goes through one
  `AsentarAsync` call. Component entries of one document are summed per (article, lot).
- D6. A composite has no stock documents: purchase, purchase order, adjustment, waste, transfer,
  count, thresholds and lots are rejected (`409 articulo_compuesto_sin_stock`). Reversals of old
  documents stay allowed.
- D7. Turning an article into a composite is rejected while it has stock (`409
  compuesto_con_stock`), when it belongs to a family, controls lots, is sold by amount, or is
  already a component of another composite. A composite cannot join a family.
- D8. A component must be a stocked product, not sold by amount, not composite, not itself; its
  quantity follows its unit (integer for `unidad`, 3 decimals for `peso`). While it is used in a
  recipe it cannot be deleted, change unit, stop being a product (`409 articulo_en_uso`).
  Deactivating it stays allowed.
- D9. Turning composition off keeps the last computed cost as list cost (per unit, VAT included).
- D10. Offline POS sales apply the recipe in force when they sync.

## Tasks

- [x] T1 (PR1, delegated: writer): tables + migration with RLS, domain rules, cost recalculation
  and its hooks, guards D6/D7/D8, docs/10. No endpoint can create a composite yet.
- [x] T2 (PR2, delegated: writer): composition service and endpoints, sale/return/remito
  consumption, integration tests (sale, void, return with the recipe changed in between,
  concurrent sales).
- [ ] T3 (PR3, delegated: writer): Composición tab, read-only cost in Precios y costo, "Compuesto"
  pill and "Alcanza para", visual comparison against the prototype.
- [x] T4 (delegated: one agent, owner request 2026-12-13): the article grid's Stock column shows "~N" for a composite, N
  being "Alcanza para" over the column's scope (all branches), with the same Domain rule as the sheet, applied per branch
  and summed; stock sort and
  filter use N, resolved on the server without a per-row query; muted text and a "Alcanza para N" tooltip (`ConGlobo`).
  A recipe of concepts only shows "—", as the sheet does. Other views that show a composite's stock are listed, not changed.

## Acceptance

PRs merged into main with CI green; no intermediate state on main lets a composite be created that
does not deduct components; screens match the prototype.

## Checks

`dotnet build`; `dotnet test tests/Ways.Domain.Tests`; `tests/Ways.Application.Tests` (whole
project, structural guards); targeted integration filters plus `SuperficieDeAutorizacion` and
`AislamientoDeTenant`; web `tsc -b`, oxlint, vitest.

## Progress and evidence

- Exploration done (2026-12-13).
- T1 done (2026-12-13), route delegated direct (one writer). Commits `7ed0ec77` (tables, migration
  `20261213171657_ArticulosCompuestos`, later regenerated, domain rules), `88bc3764` (recalculator, guards, tests) and
  the docs commit that carries this note. About 1,600 authored lines without the migration files.
- Model: `articulos_componentes` (recipe; composite FKs with `id_tenant`, partial unique per
  component, six CHECKs) and `items_comprobante_venta_consumos` (unique per item and article), both
  with tenant RLS. Detail in `docs/10-modelo-de-datos/03-articulos--composicion.md`.
- Verified: `dotnet build` 0 errors; Domain 3119/3119; Application 1997/1997. Integration filter
  (compras, stock, articulos, familias, agrupacion, lotes, minimos, composition, tenant isolation,
  authorization surface): 2468/2470, the 2 failures being a statement-text test that also matched
  `FROM articulos_componentes`; fixed and `FamiliasAgrupacion` rerun 30/30. The other 2440 were not
  rerun after that test-only fix.
- Mutation evidence (`ArticulosCompuestosTests`, each red then reverted): parent lock removed,
  single stale read, guards for stock, lot, purchase draft, confirm, confirmed edit, order, typed
  cost, attributes, component edit (alone and family-wide), delete, recipe removal, family,
  grouping alignment, and each of the five recalculation hooks. A "keep the stored cost" clause in
  the article edit survived (equivalent: the recalculator rewrites it) and was removed.
- Differs from the plan: the recalculator locks parents `FOR NO KEY UPDATE`, not `FOR UPDATE`,
  which would deadlock against the `FOR KEY SHARE` that sale items take on the composite.
- Delivery: no review assessment run and nothing pushed.
- Next, T2 obligations: the recipe write locks component rows `FOR SHARE` (ascending), then the
  composite `FOR UPDATE`, checks D7 (`compuesto_con_stock`, family, lots, amount, already a
  component) under those locks, calls `RecalcularCompuestosAsync` with the composite id and
  propagates the returned ids to purchase orders; sales and remitos must consume components (they
  are not guarded yet). `ServicioDeStock` and `ServicioDeLotes` check for a composite before their
  transaction, so a recipe written mid-request is not seen there.
- Review fixes (2026-12-13): the edit and full-save responses of a composite now return the
  recalculated cost (they answered the stale `null`); `items_remito_consumos` added inside the
  branch migration, now `20261213192644_ArticulosCompuestos`, which also adds
  `ak_items_remito_id_item_id_tenant`. No service writes it yet.
- T2 also owns these review follow-ups:
  - The composite guards of adjustment, waste, count, transfer, minimums and lots are
    pre-transaction reads: the recipe write and those writers must serialize (lock, or re-check
    under lock).
  - Voiding or returning a sale made before the article became composite restores stock on a
    composite, which no stock operation can then remove.
  - Minimum thresholds set before the conversion cannot be cleared.
  - A composite sold by weight with components sold by unit consumes fractional units.
  - The computed cost can overflow `numeric(14,2)` inside another writer's transaction.
  - A cost-only edit of a confirmed purchase on a composite writes a misleading audit row and
    locks the composite before the component.
- T2 (2026-12-13), route delegated direct (one writer). Recipe endpoints
  (`/api/articulos/{id}/composicion`, `/candidatos`), consumption on online sale, offline sync,
  budget conversion and remito emission, restoration on void, return and remito void. No
  migration. Lock order of the recipe write: per-tenant advisory lock, components `FOR SHARE`,
  composite `FOR UPDATE`; compatible with a lock taken first by `ServicioDeArticulos`.
- D3 correction: invoicing a remito (`TXR`) creates no sale items and `TXR` cannot be returned, so
  there is no consumption to copy; it stays on the remito and voiding the remito restores it.
- Follow-ups resolved: stock, lot, purchase draft and order writers re-check under the article row
  lock; a stock count of exactly zero is allowed on a composite; turning composition on clears
  minimum and replenishment; a composite sold by weight only takes components sold by weight; an
  overflowing cost rejects the recipe (and leaves the cost NULL when a component change causes
  it); the cost-only purchase edit skips composites.
- Open: existencias, the article grid stock filter and the article sheet show a composite as
  zero stock. Resolved later: the grid in T4; existencias, inventory count and the MCP sheet in
  the stock-views work below. The article editor header (`/articulos/{id}/resumen`) is unchanged.
- Stock views (2026-12-14), route delegated direct (one writer). Existencias shows "~N" for the
  report branch (no minimum, replenishment or suggestion), the count search drops composites
  without a `stock` balance (`soloContables`; a lot balance alone does not list them) and the
  existencias add box drops them all, a branch change clears the count selection, a zero count of a composite needs a balance to clear, and
  `articulo_info` lists how many can be made per branch.
- Stock views: the Excel quantity of a composite is the text "~N" through
  `Celda.TextoEnColumnaNumerica`, the only cell `TablaExportable` accepts with a type other than
  its numeric column.
- Existencias lists composites without stock (2026-12-14), route delegated direct (one writer). The report only showed
  articles with a `stock` row in the branch, so most composites were missing. It now adds every composite without a row
  that is live and available in the branch's company (`DisponibleEnEmpresa`), in one extra query, ordered by article id
  with the rest; no row is created. A composite with a row is listed as before. Excel shares the method, so it has the
  same rows and the row cap counts them.
- Existencias evidence: RED 5 of 21 (`ComposicionStockVistasTests` + `ExistenciasExportTests`) before the change.
  Mutations, each red then reverted: company availability removed; the "is composite" condition removed; the no-row condition removed; the branch
  dropped from the no-row condition; global filters ignored (killed by the deleted composite). Tenant isolation of the
  new query has no mutation of its own: RLS also enforces it.
- Existencias verified: `dotnet build --no-incremental` 0 errors; Domain 3160/3160; Application 2029/2029; integration
  `Composicion|Compuesto|Existencias|Reposicion|LecturasDeStock|Export|SuperficieDeAutorizacion` 336/336; `tsc -b` clean;
  oxlint exit 0. Vitest 13119/13123: the 4 failures are 5 s timeouts under load in `CompraEditor`,
  `CompraEditorCabecera`, `Familia` and `ModalDeNuevaFamilia`; those files passed when rerun on their own.
- T2 commits: `4764edbf` (domain rules), `6584f16f` (consumption), `639b8999` (stock and
  purchase writers), `df233156` (service, endpoints, tests, docs) and the test-only commits after
  it.
- T2 verified: `dotnet build` 0 errors; Domain 3129/3129; Application 1997/1997; integration with
  the full T2 filter 3545/3545 (1 h 48 m).
- T2 mutation evidence (each red, then reverted): article lock of remito emission; composite
  `FOR UPDATE`; component `FOR SHARE`; recipe advisory lock; stock check of the conversion; every
  stock, lot, purchase and order re-check (11 of 11 cases); composite excluded from the direct
  movements of sale and remito; composite excluded from the cost-only purchase edit; clearing of
  thresholds; zero count; previous returns subtracted; cost hidden from the seller; 404 before the
  body; candidates exclude composites. The recipe being read after the sale items insert has no
  mutation: its sale-side test covers the behavior only.
- Second review fixes (2026-12-13): a component without an article answers `referencia_invalida`
  (was 500); a recipe body with neither `componentes` nor `conceptos` answers
  `solicitud_invalida` (one absent list still counts as empty); editing a composite to sell by
  weight requires components sold by weight; purchase orders and recurring batches reject
  composites before numbering, keeping the check after the line insert as authoritative; a voided
  return is covered as not counting. Mutation evidence, each red then reverted: missing-component
  check, empty-body guard, unit-edit check, order pre-check, the three post-insert order checks,
  and the issued-only filter of previous returns.
- Not covered: the fallback to the unidentified lot when the consumed lot was deleted. No path in
  the application deletes a lot.
- T3 web screens (2026-12-13), route delegated direct (one writer). Composition tab, component
  search, computed cost in Precios, "Compuesto" pill, "Alcanza para" and the two-request save of
  both editors. T3 stays open until the visual comparison against the prototype.
- Differs from the prototype: the tabs keep their names "Precios" and "Ofertas"; "Final" keeps
  the "$" of the current field. The new-article editor builds its candidates from the article
  search plus one recipe and one stock read each, because `/composicion/candidatos` needs an
  existing article.
- T3 verified in `src/Ways.Web`: `tsc -b` clean; oxlint exit 0 (warnings only in untouched
  files); vitest 439 files, 13031 tests passed.
- T3 mutation evidence (each red, then reverted): cost stripping on edit and on create, recipe
  removed before the article, no second article on retry, superseded search response, row order
  kept while typing, empty lists when the switch is off.
- Web review fixes (2026-12-13), route delegated direct (one fix agent). Concept keys live with
  the draft; both editors evaluate eligibility against the current form and show why Guardar is
  blocked; removing a recipe always writes the recipe first and sends the article with the cost
  read back from the server; a composite changing its recipe and moving to weight also writes the
  recipe first; after a rejected recipe on a new article, turning the switch off unlocks the form
  and saves the typed cost; leftover per-pack cost does not block a composite; component search of
  a new article uses `GET /api/articulos/composicion/candidatos`.
- Review fixes verified: `tsc -b` clean; oxlint exit 0; vitest 438 files, 13067 tests passed; `dotnet build` 0
  errors; Application 2020/2020; integration `Composicion` + `SuperficieDeAutorizacion` 85/85.
  Mutation evidence (each red, then reverted): 22 web mutations over the clauses above and the
  composite exclusion of the new candidates endpoint. The visual comparison against the prototype
  is still pending, so T3 stays open.
- T4 (2026-12-13), route delegated direct. `ConsultasDeComposicion.AlcanzaConStockTotalAsync` (two queries per grid
  request, whatever the number of composites) fed `ReglaDeComposicion.AlcanzaPara` with each component's total; the
  grid query looks the value up in SQL (`array_position`) for filter and sort. The row adds `esCompuesto` and
  `alcanzaPara`; `stock` is unchanged. The grid's Excel export shows N too, because it shares the filter and order.
  N was taken over totals, so components spread over different branches counted together (fixed below).
- T4 mutation evidence (each red, then reverted): branch-only stock, concepts-only value, sort by own stock, concepts
  not last in descending order, filter by own stock, export of own stock; web: composite branch, accessible name, muted
  colour, tooltip text, "—" for no number.
- T4 commit `f0ac720e`. Verified: `dotnet build` 0 errors; Domain 3156/3156; Application 2020/2020; integration
  `Composicion|Articulo` 1111/1111; `tsc -b` clean; oxlint exit 0; vitest 438 files, 13105 tests passed. Not compared
  visually in the running app.
- T4 review fixes (2026-12-13), route delegated direct (one fix agent). This supersedes "two queries per grid request"
  above: without a stock filter or stock sort, "Alcanza para" is computed only for the composites among the returned
  rows (page or export); with either, still over every composite. The no-number group is ordered by id membership.
- Review fix mutation evidence (each red, then reverted): full computation on every request and on each of the three
  return paths, empty result on each path, stock filter or stock sort dropped from the full-computation condition,
  recipe id filter removed, one query per composite, no-number group not ordered last, export cell falling back to own
  stock. The offer filter has no composite case of its own; it shares the in-memory path with the price cases.
- T4 per-branch fix (2026-12-13), route delegated direct (one fix agent). N is now `AlcanzaPara` in each branch with
  that branch's stock, summed (`ReglaDeComposicion.AlcanzaSumandoSucursales`, since replaced by
  `ConsultasDeComposicion.AlcanzaPorSucursalAsync`), read by
  `ConsultasDeComposicion.AlcanzaEnTodasLasSucursalesAsync`, still two queries. A branch lacking a component, or holding
  it in negative, adds zero. The column reads the same `stock` rows as for the other articles, with no filter on deleted
  branches: a branch with stock cannot be deleted and a merge moves its balances.
- Per-branch fix commit `7e9b28d8`. Verified: `dotnet build` 0 errors; Domain 3161/3161; Application 2022/2022; integration
  `GrillaDeArticulos|ArticulosGrilla|Composicion` 175/175.
- Per-branch fix mutation evidence (each red, then reverted): maximum instead of sum, negative clamp removed, missing
  component skipped, first branch only (Domain tests), and stock summed across branches before the rule (7 grid tests:
  value, sort, filter, in-memory path and export).
