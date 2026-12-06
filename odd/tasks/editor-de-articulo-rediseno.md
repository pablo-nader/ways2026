# Rediseño del editor de artículos (alta y edición)

## Objective
Replace the back-office article editor with the approved prototype: one single Guardar, tabs
(General / Precios / Códigos / Ofertas / Familia), familia-first alta, no explanatory legends.

Spec: https://claude.ai/artifact/PfyscfqBfpaxS4fzzARXyq (`project/Editor.dc.html`, `Alta.dc.html`).

## Owner decisions (fixed)
- ONE Guardar for everything (no instant per-section saves). Image upload may run right after the save.
- Alta starts with a Familia step; familias are never proposed (list only after >= 2 letters, only matches).
- Familia drives the 16 shared fields + fixed-list prices (locked, "De la familia" link icon); with
  "desglosa costo" the 5 composition fields stay editable.
- Member edit: one "Cambio en la familia" question (Toda la familia / Solo este / Cancelar).
- All Disponibilidad lives in General. Costo lives in Precios (Por, Sin IVA, IVA, Con IVA, Imp. Int.,
  Descuento (%), Final). Price suggestion always shown and ALWAYS rounded UP to the empresa multiple.
- No explanatory legends. Grid Duplicar stays disabled. Grid is out of scope (#676/#678).

## Delivery strategy
stacked-to-main, three slices. Forecast ~2.5k authored lines (backend ~700, web ~1.8k).

## Tasks
- [x] S1-T1 — `SugeridorDePrecio` rounds UP (ceiling) + tests. Route: delegated writer.
- [x] S1-T2 — Atomic save: one transaction for General + costo + precios (incl. programados /
      cancelar programado) + códigos de barra + códigos de proveedor + disponibilidad; alta and
      edición; alcance Familia/SoloEste; NombreFamiliaNueva; integration + structural tests.
- [ ] S2-T1 — Web: tabs shell, footer, dirty dots, discard guard, single-save client, Familia step (alta).
- [ ] S2-T2 — Web: General / Códigos tabs, shared-field locking, alta rápida.
- [ ] S3-T1 — Web: Precios tab (costo order, sugerencia, lista table, programar, historial inline).
- [ ] S3-T2 — Web: edición header, Ofertas/Combos tab (combo prefill entry), Familia tab, alcance question.

## Acceptance
- A single request persists everything atomically; any failure leaves nothing written.
- Suggestion = ceil to multiple of `redondeo_sugerencia_precio` everywhere it is shown.
- Web: no per-section instant saves remain; Guardar disabled without changes; orange dot per dirty tab.
- Structural guards, `tsc -b`, oxlint, unit + integration tests green.

## Progress / evidence
(updated per task)

### S1-T1 (route: delegated writer)
- `SugeridorDePrecio.Detallar`: exact price rounded to 2 decimals (AwayFromZero), then `Math.Ceiling` to the
  multiple; an exact multiple stays; multiple <= 0 keeps the 2-decimal price. `Sugerir` delegates to it, so
  `CalculadorDeCompra` (compras) gets the same rule with no signature change.
- `GET /api/articulos/{id}/sugerencia-precio` now returns `precioSugerido`, `precioExacto`, `margen`,
  `origenMargen` (`"grupo"` | `"proveedor"`, present even without costo) and `multiploDeRedondeo`.
- Evidence: `dotnet build` 0 errors; `dotnet test tests/Ways.Domain.Tests` 2788/2788; `dotnet test
  tests/Ways.Application.Tests` 1822/1822; integration `ArticulosCostoOcultoAlVendedorTests|ComprasConFamiliasTests|
  ComprasLifecycleTests|ComprasCostoOcultoAlVendedorTests|ComprasLineasPorConceptoTests|ComprasNotaDeCreditoTests|
  ArticulosEndpointsTests.LaSugerencia*` 88/88.

### S1-T2 (route: delegated writer)
- Endpoints (policy `GestionDeCatalogo`): `POST /api/articulos/guardado` (201) and `PUT /api/articulos/{id}/guardado`
  (200), both returning the `GET /{id}` detail (`ArticuloListado`). One transaction, `FabricaDeEstrategiaSinReintento`.
- Refactor (one implementation per rule): `CrearAsync` = `PrepararAltaAsync` + `BloquearYValidarAltaAsync` +
  `AsignarCodigoInternoAsync` + `InsertarAltaAsync`; `ActualizarAsync` = `PrepararEdicionAsync` +
  `BloquearYValidarEdicionAsync` + `AplicarEdicionAsync`; barcode/provider-code sub-endpoints share their add/change/
  soft-delete cores; `ServicioDeCatalogoWeb.AplicarDisponibilidad` shared with `CambiarDisponibilidadAsync`;
  `ServicioDePrecios` gained `ValidarPreciosDelGuardadoAsync` / `PlanificarPreciosDelGuardadoAsync` /
  `EscribirPreciosDelGuardadoAsync` built on the existing per-pair planner, closer and enqueuer
  (`AbrirNuevoPrecioAsync` unchanged). New: cancel a programmed price = close it in its own start (empty window) +
  reopen its predecessor + `precio.cambio` audit with `programado_cancelado: true`.
- Guards updated: `EscriturasSinReintentoEstructuralesTests` (+`GuardarAltaAsync`, `GuardarEdicionAsync`),
  `ServicioDePreciosPosicionDeLocksTests` (cancel audit allowed; new phase tests), the alta textual-order test and the
  agrupación catalog-order test now read the extracted methods. Writers guard unchanged (orchestration lives in
  `ServicioDeArticulos.Guardado.cs` with no article-writer shape); no doc 10 change, no migration.
- Mutation evidence (rollback clause): committing `GuardarAltaAsync`'s transaction right after inserting the article
  made `UnCodigoDeBarraDuplicadoRevierteElAltaEnteraConSuFamiliaYSusPrecios` fail (articles expected 0, actual 1);
  reverted, green. A first mutant (dropping `BeginTransactionAsync`) was confounded: it failed with 500 before writing.
- Evidence: `dotnet build` 0 errors; Domain 2788/2788; Application 1839/1839 (incl. `DiferenciaDeCodigosTests`);
  integration `ArticulosGuardadoCompletoTests|EscriturasSinReintentoTests` 39/39; every integration class touching
  articles/prices/disponibilidad + `SuperficieDeAutorizacion` + `AislamientoDeTenant`: 997/997.
- Judgment-day round 1 fixes: F1 alta por importe never online (`DisponibleOnlineDelAlta`; mutants removing the 400 and the default-off both killed by the two new `UnAltaPorImporte*` tests), F2 seven integration tests added (codes null/empty, proveedor/lista rejections, pending replace, family cancel, Vendedor 403), F3 doc 03 now states ceiling rounding. `ArticulosGuardadoCompletoTests` 29/29, Application.Tests Articulos namespace 86/86. Also fixed an ordering flake in two existing code-list asserts (DB collation vs random codes).
