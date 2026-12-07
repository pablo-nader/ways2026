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
- [x] S2-T1 — Web: tabs shell, footer, dirty dots, discard guard, single-save client, Familia step (alta).
- [x] S2-T2 — Web: General / Códigos tabs, shared-field locking, alta rápida.
- [x] S3-T1 — Web: Precios tab (costo order, sugerencia, lista table, programar, historial inline).
- [x] S3-T2 — Web: edición header, Ofertas/Combos tab (combo prefill entry), Familia tab, alcance question.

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

### S2-T1 / S2-T2 (route: single writer, web alta)
- `/articulos/create` opens `EditorDeArticuloNuevo` (`paginas/articulos/editor/`); `/articulos/edit/:id` and the alta from a compra keep the
  legacy modal/hook (slice 3 replaces the first; the second is follow-up debt).
- Familia step first (nothing listed under 2 letters, only matches, "Sin familia", "Nueva familia"); choosing a familia prefills the 16
  shared fields + fixed-list prices, locks them ("De la familia" icon) and, with desglosa, leaves the 5 composition fields editable.
- One Guardar -> `POST /api/articulos/guardado` (`clienteDeArticulos.guardarAlta`); the image is uploaded right after; `precios` never
  travels with `idFamilia`; "Guardar y cargar otro" resets to the familia step. The Precios tab (costo order, client-side ceil suggestion
  with the empresa multiple read from `redondeo_sugerencia_precio`, lists table) is already in the alta; programar/historial stay in S3-T1.
- Pure modules: `estadoDelEditor.ts` (state, dirty tabs, validation, request builder, error mapping), `sugerenciaDePrecio.ts`.
- Mutation evidence (each killed by at least one test, reverted): Math.ceil -> Math.round in the suggestion, `if (f.idFamilia === '')` -> true
  in the request builder, dropping the `guardandoRef` guard, keeping the familia prices on "Sin familia", dropping the post-save
  `recargarOpciones`, dropping the in-flight check of the URL effect, and the 2-letter minimum of the familia search.
- Legacy alta tests of `Articulos.test.tsx` / `ArticulosFamilias.test.tsx` removed where the editor tests cover them (alta -> edit URL, alta
  costo, alta familia selector and rejections); the alta-rapida, defaults and catalog-alert tests now run through the new editor.

- Judgment-day ronda 1 (alta): corregidos F1 (editorOcupado no se liberaba tras Guardar), F2 (aria-controls solo en la pestaña activa), F3 (múltiplo de redondeo nulo/vacío cae al default 100); suite completa 366 archivos / 11387 tests en verde.

### S3-T1 / S3-T2 (route: single writer, web edición)
- `/articulos/edit/:id` mounts `EditorDeArticuloEdicion` (`paginas/articulos/editor/`); `Articulos.tsx` no longer uses `useFormularioDeArticulo`
  / `ModalDeArticulo`. The purchase alta (`AltaDeArticuloDesdeCompra`) still uses them, so `FormularioArticulo` and every legacy section stay (rg proof:
  each legacy section is imported only by `FormularioArticulo.tsx`): nothing was deletable.
- Header: estado pill, familia chip, "Código", "Stock N" (total, from `GET /articulos/grilla` by familia or by code). **Gaps, not invented:** per-sucursal
  stock ("Centro 40 · Norte 8") and "Última compra" have no existing REST endpoint (the ficha service only serves the MCP connector); report only.
- Tabs General / Precios / Códigos / Ofertas (admin only) / Familia with dirty dots and counts. One `PUT /articulos/{id}/guardado` with only the dirty parts
  (pure `edicionDelEditor.ts`): changed prices only, programmed prices with `vigenteDesde`, lists only when touched, availability only when changed,
  `cancelarProgramados` (cancel is saved with Guardar), image upload/delete after the save; one "Cambio en la familia" question (also on 409
  `alcance_requerido`) and the `precio_pendiente_existe` replace confirmation.
- Ofertas tab: offers via `GET /ofertas?idArticulo`, combos via `GET /combos` filtered client-side (no server filter; the tenant list is small). Offer and
  combo saves are their own writes over stacked `ModalDeOferta` / `ModalDeCombo`. Familia tab: members (marca from the catalog, precio and stock from the grid
  by familia) and the confirmed "Sacar de la familia" (an immediate action; with unsaved changes the confirmation says they are discarded).
- Removed (no entry point in the approved prototype): "unir un artículo existente a una familia" and "crear familia desde la edición" of the legacy form.
- Mutation evidence (killed, reverted): dropping the unchanged-price skip, always sending `codigosBarra`, asking the alcance for non-members, dropping the
  `ocupadoRef` guard of Guardar.
- Evidence: `npx tsc -b` clean, `npx oxlint` exit 0; new suites `edicionDelEditor.test.ts`, `ofertasYCombos.test.ts`, `EditorDeArticuloEdicion.test.tsx`
  (48), `ArticulosFamilias.test.tsx` rewritten (26), `Articulos.test.tsx` migrated (111).
- Judgment-day round 1 (edit editor): F1 cancel of a programmed price counts as a family-affecting `Precios` change (409 fallback never empty); F2 post-save reload failure keeps the editor mounted with an alert; F3 a list with a new price drops from `cancelarProgramados` and sends `confirmarReemplazo`; F4 no change: `/articulos/*` is Admin-only (`App.tsx` `RutaProtegida rolesPermitidos={[ROL.Admin]}`) and `LecturaDeCostos` allows Supervisor and Admin (`Politicas.cs:210-215`), so Admin always sees costs. Mutations killed: F1 rule, F2 guard.
- Judgment-day round 2 (edit editor): the F2 recovery branch now treats vigentes/programados/history as unknown (`setVigentes({})` + `recarga` bump) so a typed old price is sent and no stale programado is offered. Mutation (removing `setVigentes({})`) killed by the new recovery test.

### S4-T1 (route: single writer, web) — Familia tab: unir y crear familia
- [x] Owner decision "Mantené unir y crear familia": the Familia tab of `EditorDeArticuloEdicion` restores both entry points for an article
  without familia (this reverses the S3 removal noted above). A member keeps "Sacar de la familia" and the members table only.
- Join: search (>= 2 letters, only matches, never the whole list; `busquedaDeFamilias.ts`, shared with the alta's `PasoDeFamilia`) -> card with name and
  N artículos -> `ModalDeUnionAFamilia` reads the familia (`GET /familias/{id}`), previews with its reference (`POST /familias/previsualizacion`, reusing the
  sortable `VistaDePrevisualizacion`), and "Unir" (enabled only with a current, problem-free preview) posts `POST /familias/{id}/articulos`. Pure state in
  `useUnionAFamilia.ts` (generation-gated reads).
- Create: name + "Crear" (`validarNombreDeFamilia`, server 409 `familia_nombre_duplicado` inline, list re-read) -> `POST /familias {nombre,
  idArticuloReferencia, idsArticulos: []}`.
- Both are immediate membership actions (not part of Guardar), share `ocupadoRef`/token with the other writes, disable the whole window while writing, and on
  success reload the editor like "Sacar" (toast, header chip, Familia/Precios tabs). With unsaved changes the same confirmation says they are discarded.
- Tests: `ArticulosFamilias.test.tsx` (+18) and `busquedaDeFamilias.test.ts`. Mutations killed, reverted: `puedeUnir` reduced to `!escribiendo` (3 tests),
  `ocupadoRef` of `unirse` (1 test), both `ocupadoRef` guards of the create path (1 test).
- Judgment-day round 1 on the Familia tab: a join/create whose reread fails now shows an alert with "Reintentar" instead of the join/create forms (mutation of the `sinRelectura` branch killed 2 tests, reverted); `coincidenciasDeFamilias` no longer caps at 10 and the list scrolls.

### S5-T1 (route: inline, web) — Baja of ofertas and combos from the Ofertas tab
- [x] Owner decision: every oferta and combo row of the Ofertas tab gets a "Dar de baja" icon (`BotonIcono` `eliminar`, tooltip) that opens the shared
  `ConfirmacionDeBaja` alertdialog (same door as the grid pages), reusing `DELETE /ofertas/{id}` and `DELETE /combos/{id}`. No backend change.
- Shares `ocupadoRef` with the other writes, makes the editor inert while open (`levantar`/`soltar`), re-reads the list on success, keeps the door open with the
  server message on failure, and closes + re-reads on a combo 404. The tab is already gated by `puedeGestionarCatalogos`.
- Tests: `EditorDeArticuloEdicion.test.tsx` (+6: confirm/DELETE/reread, cancel, combo, failure keeps door, combo 404, inert editor).
- Evidence: `tsc -b` clean, oxlint clean, `vitest run src/paginas/articulos` 975 passed.

### S6-T1 (route: delegated writer, backend + web) — Header: stock por sucursal and última compra
- [x] Owner decision: the edit header shows stock por sucursal and última compra (fecha, costo, proveedor). Cost of the last purchase only for Admin/Supervisor;
  the Vendedor never sees costs (memory rule "Regla de costos").
- Design: `GET /api/articulos/{id}/resumen` (group policy OperacionDePos) -> `{ stock: [{idSucursal, sucursal, cantidad}], ultimaCompra: {fecha, proveedor, costo} | null,
  costosOcultos: bool }`. Stock for every role; `ultimaCompra` is null and `costosOcultos` true for the Vendedor (field masking, like the grid). Reuses the
  `ServicioDeFichaDeArticulo` reads (`LeerStockAsync`, `LeerComprasAsync`: confirmed purchases only, NC excluded, `CostoEfectivo`), 404 when the article does not exist.
- Tests: integration (admin / supervisor / vendedor, other-tenant 404 + no leak, RLS, anuladas/borradores/NC excluded, no purchases -> null) + web header tests.
- Evidence: `ArticulosResumenTests` (6) + ArticulosCosto/ConectorMcpFicha/SuperficieDeAutorizacion/Estructural/AislamientoDeTenant/RutasDeLaSpa filter 161 passed; `tsc -b` clean; vitest articulos 982 passed. Mutations killed, reverted: `!verCostos` branch, existence check, generation gate of `useResumenDelArticulo`.

### S7-T1 (route: delegated writer, web) — Corrective slice from the prototype audit
- [x] Edit header on one line next to the title: "Código X · Stock 48 · Centro 40 · Norte 8 · Última compra 28/11 a $ 1.890,00" (no year, no proveedor, formatted stock);
  the Activo pill and the familia chip sit on the title row (edit and alta). Cost visibility rules unchanged.
  Evidence: `lineaDeLaCabecera` + `Modal` `juntoAlTitulo`/`bajoElTitulo` (data line under the title row, as in the prototype; the alta has no Activo pill, as before). Tests: `edicionDelEditor`, editor suites.
- [x] Discard changes (edit and alta): "Hay cambios sin guardar en {tabs}." with Seguir editando / Descartar, no "Cancelar vuelve a la edición." note.
  Evidence: `SituacionDelEditor.pestanasSinGuardar`, `ConfirmacionDeBaja` `etiquetaCancelar`; names are comma-separated like the prototype.
- [x] "Crear familia…" and "Sacar de familia" confirmations lose the explanatory text; only the mention that unsaved changes are discarded stays.
  Evidence: `ArticulosFamilias.test.tsx`; the "como referencia" clause of the create question was removed too. Mutation killed: unconditional note.
- [x] Familia tab: formatted member stock. "Cambio en la familia" modal: "Solo este" is `btn-sec`.
  Evidence: `formatearCantidadDeStock`; `btn-outline-secondary` is the app equivalent of the prototype `btn-sec`.
- [x] Grid: Limpiar also restores nombre asc; default page size 50; Familia filter lists only familias in use, empty option "Todas".
  Evidence: in use = `cantidadArticulos > 0` (already returned by `GET /familias`, no backend change); families are re-read after alta and baja. Limpiar returns to the server default order (nombre asc, no header arrow). The 50 default also applies to Etiquetas de góndola (same grid). Mutations killed: `setOrden(null)`, the in-use filter, the selected-family exception, both re-reads.
- [x] "Nueva familia" and the "+" buttons use icons; IVA options read "21 %".
  Evidence: `Icono` `agregar`; `etiquetaDeAlicuota` ("Exento"/"No gravado" keep their name). Legacy `FormularioArticulo` unchanged.
- Out of scope (owner asked for them): disabled Duplicar, baja of ofertas and combos, join/create familia when the article has none.
- [ ] Screenshots in dark and light compared side by side with the prototype board, attached to the PR.

### S7-T2 (route: delegated writer, web + integration test) — Second pass from the app screenshots
- [x] Initial focus: Seguir editando, Toda la familia, Buscar familia (`Modal` `focoInicial`, opt-in; the X won under StrictMode, which replays effects).
- [x] Scope question on one row; editor modal 1180px with full fixed height; read-only fields sunken; plus icon on Oferta/Combo buttons; wider grid
  columns. Layout and colors are CSS only: the modal, the scope question and the read-only fields are pending a new screenshot.
- [x] Edit of a family member shows the family link on shared fields without locking them (`marcaDeFamilia` apart from `deFamilia`).
- [x] Alta defaults unchanged: Área (first active one, a tested rule also used by Pagos and the purchase quick create), Disponible online
  (documented default, doc 10 "Tienda online") and Unidades por bulto empty (empty means "no bulto"; the review reverted the default of 1).
- [x] Última compra cost: no change. A confirmed purchase writes `costo_nominal` with VAT and impuestos internos
  (`CalculadorDeCompra.CalcularCostoEfectivoDesdeItem`), the same figure the header shows; pinned by
  `ArticulosResumenTests` (net 1890 -> 2286.90 in both). The screenshot data had `actualizaCosto: false`.
- Mutations killed, reverted: `focoInicial` handling, `marcaDeFamilia` in the editor.
- [x] Review fixes: grid fits 1280px (min width 1180, tighter cell padding in `grilla-articulos.css`), measured in headless Chromium for
  Artículos and Etiquetas de góndola at 1280, 1263 and 1440 (no horizontal scroll, 13-digit codes and filter selects whole). The edit of a
  family member recalculates "Final" and the suggestion (`costoNominalDelFormulario`, test seen failing first); the save never sends a nominal
  cost, the server derives it.
