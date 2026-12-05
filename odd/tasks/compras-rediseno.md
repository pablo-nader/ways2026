# Rediseño de la lista de Compras

## Objective
Implement the owner-approved redesign of the Compras list (prototype: https://claude.ai/artifact/KeL12ooJwKQkDAoAeoaHWY, `project/Main.dc.html`): grid with server-side sort on every data column, Pendiente + Totales, row actions, Nuevo proveedor, Anular / Pagar / Ver pagos modals.

## Decisions (owner, via prototype)
- Copy trimmed on purpose: no helper legends, no "(opcional)" on Referencia, plain "Totales".
- Confirmations are modals, never inline. Un-applying a payment never deletes it.
- Partial payments made only with applied payments are valid; over-applying within tolerance + "Cerrar en cero" is valid.
- Backend rules win over the mock.
- Repo rule: every data column of every Ways.Web grid is sortable; the actions column is exempt.

## Scope / delivery
Strategy: stacked-to-main, 5 PRs. Judgment-day per slice before each PR.

## Tasks
- [x] S1 Backend list: sort keys (numero, proveedor, tipo, estado, estadoPago, fechaComprobante, total, pendiente), default Fecha desc, pendiente/estadoPago in the query, totales (excl. Anuladas) in the response.
- [ ] S2 Backend payments: `GET /api/compras/{id}/pagos`, desaplicar endpoint (soft-delete aplicación), tolerance on applications (`aplicacion_excede_saldo`).
- [ ] S3 Web grid: columns, Pendiente, Totales row, sparkle, actions column, BotonIcono icons, Nuevo proveedor modal, Anular modal.
- [ ] S4 Web Pagar modal.
- [ ] S5 Web Ver pagos modal + repo rule (grids sortable) in CLAUDE.md.

## Progress / evidence
- Route: each slice delegated to one writer (writer trigger). Dependency: PR #656 (sort icons) merges before S3.

### S1 evidence (writer, 2026-12-05)
- Contract: `PaginaDeCompras` gains `TotalImporte` / `TotalPendiente` (JSON `totalImporte` / `totalPendiente`). Sort keys: numero, proveedor, tipo, estado, estadoPago, fechaComprobante, fechaRecepcion (kept: the web constant `COLUMNAS_ORDENABLES_DE_COMPRAS` still lists it), total, pendiente. Default (no `orden`): fechaComprobante desc (null dates last), Id desc. Explicit sort tiebreaker: Id asc. Invalid key -> 400 `orden_invalido` (e.g. `orden=pagado`).
- Single definition in the query (`ConstruirFilasAsync` -> `FilaDeCompra`): `Saldo`, `RangoDePago` (0 Pagada, 1 Pendiente, null if not Confirmada or NC) and `TotalConSigno`. Filter `estadoPago`, sort, totals and row values all read from it; the old per-page `LectorDePagadoPorCompra` completion and the separate filter clause are gone. Export (`ListarParaExportacionAsync`) uses the same rows.
- Totals choice: sum over ALL rows matching the filters, excluding `Anulada` (Borrador is included, as it is not Anulada); notas de crédito subtract (the grid shows them as `−total`); sorting by `total` uses the same signed value. Pendiente of a NC is 0.
- Bug found and removed: `IgnoreQueryFilters(["BajaLogica"])` inside the main query is query-wide, so it also disabled the soft-delete filter of `aplicaciones_pago`/`proveedores` (unit test of `proveedor` order failed: soft-deleted provider no longer treated as empty). The NC type ids are now read in a separate query (`IdsDeTiposDeCreditoAsync`). The previous `estadoPago` filter had the same flaw (a released application would count as paid).
- Unit: `dotnet test tests/Ways.Application.Tests` -> 1733 passed (includes structural guards `InventarioDeDependientes`, `BajasEstructurales`, `EscriturasSinReintentoEstructurales`; new `ComprasTotalesYPendienteServicioTests`, updated `OrdenDeComprasServicioTests`).
- Mutation (unit, reverted after each): removing the Anuladas exclusion -> `LosTotalesSumanTodoElConjuntoSinLasAnuladasYConLaNotaRestando` + `LosTotalesRespetanLosFiltros` fail; removing the redondeo term -> estadoPago/pendiente order tests fail; removing `&& !esNotaDeCredito` -> estadoPago/pendiente order tests + `LosTotalesRespetanLosFiltros` fail; `faltante > 0m` clamp removed (overpaid row) -> 3 tests fail.
- Integration: seed helper `SembrarCompraAsync` violated `ck_comprobantes_compra_confirmada_completa` for Anulada (fecha_recepcion null); fixed (`estado != Borrador`). Filtered run (Compras*): 70/70; whole `tests/Ways.IntegrationTests`: 6707 passed, 0 failed.
- Web: `PaginaDeCompras` type (+ test fixture) gets the two fields; UI unchanged; `npm ci` + `tsc -b` clean; vitest Compras/api run.

- S4 constraint (orchestrating session, owner clarification): evolve the EXISTING shared `ModalDePagoDeCompra.tsx`; no second modal. Callers `paginas/CompraEditor.tsx`, `paginas/CuentaCorrienteDeProveedor.tsx` and the new Compras grid must all get the new behavior, keep working, and each be covered by tests.

- S1 judgment-day: JUDGMENT APPROVED (no CRITICAL from either judge). Info only: estadoPago asc/desc same order in OrdenDeDocumentosEndpointTests (covered by the other suites), 4 round trips in list, Borrador counted in totalImporte (spec: only Anuladas excluded), default order now Fecha desc. Comment wording fixed (claims-match-code).
