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
- [x] S2 Backend payments: `GET /api/compras/{id}/pagos`, desaplicar endpoint (soft-delete aplicación), tolerance on applications (`aplicacion_excede_saldo`).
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

### S2 evidence (writer, 2026-12-05)
- A) `GET /api/compras/{id}/pagos` (GestionDeCatalogo, in `PagosEndpoints`, service `ListarPagosAplicadosDeLaCompraAsync`): `{ total, pagado, saldoPendiente, pagos: [{ idAplicacion, idPago, fecha, concepto, medios[], origen, importeAplicado, conciliado }] }`. Pagado/saldo = `LectorDePagadoPorCompra` + `ReglaDePagoDeCompra` (same as S1/list). Rows ordered by pago fecha, aplicacion id. Origen: `Aplicacion` (applied later over a supplier credit) -> "Pago a cuenta"; otherwise `pagos.origen_fondos` Tesoreria -> "Tesorería", CajaTurno -> "Caja del turno" (`ReglaDePagosAplicadosALaCompra.OrigenDelPago`). Conciliado: `conciliaciones_tesoreria` mark of the pago's empresa (max `hasta`) >= the date the pago counts for the libro (pago fecha, or the turno cierre if earlier), the same rule the pago edit/baja guard uses. Soft-deleted medios keep their name (separate IgnoreQueryFilters query). 404 for missing/other-tenant compra; Vendedor 403.
- B) No new endpoint: un-apply already exists as `DELETE /api/pagos/{idPago}/aplicaciones/{idAplicacion}` (soft-deletes the aplicacion, never the pago, reverts the compra redondeo, audit `pago.desaplicacion`, non-retrying strategy, single read under the compra -> pago locks). Added the missing guard: the conciliation shared advisory lock is now the FIRST lock and a conciliado pago answers 409 `periodo_conciliado`. No new constraint, so no new SQLSTATE test.
- C) `POST /api/pagos/de-compra/{idCompra}`: with `cerrarEnCero` an application of existing pagos may exceed the saldo up to `tolerancia_redondeo_pago_proveedor` (inclusive); the compra application is capped to the saldo and the excess is absorbed as a pago-side redondeo of the last pago(s) by id (`RepartirExceso`; `redondeo` in the response is negative, same convention as the over-paid new pago). Beyond tolerance or without `cerrarEnCero`: 409 `aplicacion_excede_saldo`. Applications + new lines with applications already covering the saldo: 409 `compra_sin_saldo_pendiente` (was `==`, now `>=`). Zero lines were already valid; a request with neither lines nor applications is 400 `pago_sin_lineas` (tested). No new DTO field: reused `cerrarEnCero`. `RedondearPagoAsync` audit now reports the real resulting disponible.
- Web: there is no route to open a single pago (App.tsx has `/pagos` only, no `/pagos/:id`).
- Tests: `dotnet test tests/Ways.Application.Tests` 1733 passed; `tests/Ways.Domain.Tests` 2722 passed (new `ReglaDePagosAplicadosALaCompraTests`). Integration filtered (Aplicaciones*, RedondeoDePagos, PagosApiConLineas, PagosLigadosACompra, PagosVincularCompra, ConciliacionDeTesoreria, ComprasEndpoints, PagosEdicionEndpoints, SuperficieDeAutorizacion): 210 passed. New: 4 in AplicacionesDePagoEndpointsTests, 5 in RedondeoDePagosTests.
- Mutation (reverted): tolerance `+0.01m` -> `...Rechaza UnCentavoMas(500.01)` fails; `-0.01m` -> `(500.00)` fails; conciliation guard disabled (`false &&`) -> `UnPagoDeUnaTesoreriaConciliadaSeListaComoConciliadoYNoSeDesaplica` fails.
- Not covered by integration: origin "Caja del turno" (unit-tested only; needs a POS turn).


### S2 fix round 1 evidence (2026-12-05)
- F1: a pago entirely ceded as exceso no longer creates an application, audit row or adoption; a proveedor pago still absorbs the ceded part as redondeo, a sin-proveedor pago is left untouched (no movement, no redondeo). F2 (real): un-apply now reverts the pago-side redondeo (RevertirRedondeoDelPagoAsync, same rule as edit/baja) so disponible returns to importe - aplicado. F4: edit/baja call `ReglaDePagosAplicadosALaCompra.FechaQueCuentaParaElLibro`. F5: XML doc updated.
- Tests: Application 1733, Domain 2722 passed; filtered integration (Aplicaciones, RedondeoDePagos, PagosEdicionEndpoints, ConciliacionDeTesoreria, PagosApiConLineas, SuperficieDeAutorizacion) 150 passed. New: 4 in RedondeoDePagosTests, 1 theory (2 cases) for Caja-del-turno in AplicacionesDePagoEndpointsTests.
- Mutation (reverted): `totalExistente >= saldo` -> `==` fails the 409 test; removing the fully-ceded guard fails the sin-proveedor test; removing the pago-side revert on un-apply fails the un-apply test; FechaQueCuentaParaElLibro returning pago.Fecha fails the Caja del turno boundary case.

- S2 judgment-day: JUDGMENT APPROVED after fix round 1 (F1-F5 resolved, both re-judges, no CRITICAL). Info follow-ups: (a) for a fully-ceded sin-proveedor pago the response still reports `redondeo` = diferencia though nothing was written (money state correct); (b) un-apply reverts the whole pago-side redondeo even if the pago keeps other applications (same convention as edit/baja); (c) un-apply guard uses the pago date, not the application date. S3 note: no web route /pagos/:id exists — S5 must decide how "Editar/Ver pago" opens.
