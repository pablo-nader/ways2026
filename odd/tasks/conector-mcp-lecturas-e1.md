# Conector MCP E1 — Lecturas de catálogo, stock y terceros

Plan general: `odd/tasks/conector-mcp-cobertura-total.md`. Etapa previa: E0 (#753).

## Objetivo

Que el asistente pueda consultar artículos, precios, ofertas, stock, proveedores, clientes,
catálogos y organización con los mismos permisos que la web. Todo es lectura: no hay
propuestas, migraciones ni pantallas nuevas.

## Reglas

- Las herramientas llaman a los `Servicio*` de Application, nunca al DbContext: el ocultamiento
  de costos vive en los servicios (`PuedeVerCostos`).
- Política: la del endpoint que cubre. Una herramienta con secciones de distinta política entra
  con la más abierta y controla cada sección. Pedir una sección sin permiso responde un error que
  la nombra, sin datos.
- Más estricto que la web, a propósito: el saldo y la cuenta corriente de un proveedor exigen
  Supervisor o Admin, porque muestran importes de compra y Vendedor no ve costos. Lo mismo el
  margen de los grupos y los parámetros `margen_minimo_costo_porcentaje` y `comision_porcentaje`.
  La cuenta, la comisión y las retenciones de los medios de pago solo las ve Admin, como en el
  servicio que usa la web.
- Todo resultado tiene tope constante y avisa cuando recorta. Los topes se nombran en la
  descripción y el test de paridad los ata a la constante.
- Ninguna llama a Mercado Pago ni escribe.

## Herramientas

| Herramienta | Rol | Cubre |
|---|---|---|
| `listar_articulos` | todos | `/articulos/`, `/articulos/grilla` |
| `detalle_de_articulo` (`secciones`) | todos; `sugerencia_de_precio` Supervisor y Admin | ficha, códigos de barra y de proveedor, composición, precios, historial, sugerencia |
| `catalogos` (`tipo`) | todos; `articulos_base` Admin | catálogos genéricos, fiscales, listas de precio, artículos base |
| `ofertas_y_combos` | todos | ofertas, combos |
| `familias` | Admin | familias y su detalle |
| `stock_de_articulo` | todos | stock por punto de venta, lotes |
| `movimientos_de_stock` | Supervisor y Admin | sin endpoint: consulta nueva en Application |
| `proveedor_info` (`secciones`) | ficha, NC y pagos disponibles: Admin; saldo y cuenta: Supervisor y Admin | proveedor |
| `buscar_clientes` | todos | listado de clientes |
| `cliente_info` (`secciones`) | todos; `reliquidacion` Supervisor y Admin | ficha, cuenta corriente, ventas pendientes, recibos |
| `organizacion` (`seccion`) | puntos de venta, sucursales y parámetros: todos; empresas, vitrina, usuarios y roles: Admin | organización |

Reclasificaciones del catálogo de cobertura:

- A E2: `/faltantes/` y todo lo de Mercado Pago. El diagnóstico y las terminales llaman a
  Mercado Pago y pueden renovar el token, así que no son lecturas puras.
- Excluidos: los selectores de pantalla `composicion/candidatos` (los dos), `combos/{id}/cargable`
  y `proveedores/opciones`. La información sale de otras herramientas.
- `/api/articulos/` pasa de `buscar_articulos` a `listar_articulos`, que sí usa ese servicio.

## Tareas

Estrategia de entrega: `single-pr` (preferencia del dueño: un PR por etapa).

- [x] T1 Artículos, precios, ofertas, combos, familias, catálogos y stock, con tests. Ruta: delegada (más de 2 archivos no triviales).
- [x] T2 Proveedores, clientes y organización, con tests. Ruta: delegada.
- [x] T3 Instrucciones del servidor, catálogo de cobertura, conjunto de herramientas, paridad y `docs/07`. Ruta: delegada, mismo escritor.
- [ ] T4 Suite de integración, judgment-day, PR y deploy.

## Criterios de aceptación

- Ningún endpoint queda `Pendiente("E1")`.
- Cada herramienta tiene un test por rol: qué ve y qué se le niega.
- Vendedor no recibe costo, margen ni importes de compra en ninguna herramienta.
- Un id de otro tenant responde igual que uno inexistente.

## Pendientes para después

- Fecha de nacimiento en la ficha del cliente.
- Última conexión en el listado de usuarios.
- Redes sociales de los puntos de venta.
- Saldo pendiente por compra en la cuenta corriente del proveedor.
- Índice para `movimientos_de_stock`.

## Evidencia

### T1–T3 (writer, 2026-12-23)

- The 11 tools were written in one pass and shipped in one commit: the coverage, tool-set and instructions guard tests require all of them at once. Tests were written after the code, not test-first.
- `dotnet build`: 0 errors.
- `dotnet test tests/Ways.Application.Tests`: 2037 passed, 0 failed.
- `dotnet test tests/Ways.IntegrationTests` filtered to `ConectorMcp|CoberturaDelConector|SuperficieDeAutorizacion`: 438 passed, 0 failed.
- Mutation evidence (mutate, run the test, restore):
  - `ExigirSeccionesAsync` checking `OperacionDePos` instead of the section's policy → `DetalleDeArticuloAplicaLaPoliticaDeCadaSeccionYOcultaElCosto` failed.
  - `proveedor_info` `saldo` gated by `OperacionDePos` → `ProveedorInfoNiegaTodoAlVendedorYReservaLaFichaAlAdmin` failed.
  - `ServicioDeMovimientosDeStock` without the `Motivo` filter → `StockYMovimientosMuestranCantidadesYFiltran` failed.
- Deviations: `/api/articulos/` is now covered by `listar_articulos`, so `buscar_articulos` moved to `HerramientasSinEndpoint`. The offers list shows price lists only when one offer is read by `id`, because the list service does not return them. `movimientos_de_stock` requires `desde` and `hasta` together.

### Test gaps closed before review (2026-12-23)

- Added tests for lots and composite stock, the per-sucursal day cut, the soft-deleted sucursal, each movement filter, every tool per role, other-tenant ids, cross-tenant listings and soft-deleted area, category, brand and group.
- Bug found and fixed: `cliente_info` listed the reliquidación consumptions oldest first while its description says newest first, so the 50-row cap would have dropped the newest.
- `proveedor_info` with `pagina` 0 or negative reads page 1 (the service clamps it), and the 366-day maximum of `movimientos_de_stock` is enforced by `RangoDeReporte`; both now have tests.
- Mutation evidence (each mutation made its test fail, then restored): zone resolved per company instead of per sucursal; without the `idArticulo` filter; without the `idPuntoVenta` filter; without the `desde`/`hasta` pair check; reliquidación without `Reverse`; stock without the lot tables; composite treated as a plain article.
- During that run two mutation commands overlapped, against the one-integration-run rule, and left `ServicioDeMovimientosDeStock.cs` overwritten; it was restored from the commit and the affected mutations were run again one at a time.
- `dotnet build`: 0 errors. Integration filter `ConectorMcp|CoberturaDelConector|SuperficieDeAutorizacion`: 447 passed, 0 failed.
- Not covered by tests: a `pagina` large enough to overflow the offset, `HayMas` in reliquidación, soft-deleted articles and families inside offers and combos, and a combos listing with components.

### Ronda 1 de judgment-day (2026-12-23)

Cada mutación se aplicó sola, se corrió el test indicado, falló (1 de 1) y se restauró el archivo.

| Id | Cambio | Test | Mutación que lo rompe |
|---|---|---|---|
| J1 | `idProveedor` solo en la grilla | `ElProveedorFiltraSoloEnLaGrillaYElCatalogoLoRechaza` | sacarlo de la lista de argumentos ajenos al catálogo |
| J2 | Nombre del artículo al leer una oferta por id | `OfertasYCombosMuestranAlcanceListasPrioridadDiasYElArticuloDeLaOfertaLeidaPorId` | no usar el nombre resuelto |
| J3 | Ids ajenos reales en los filtros de `listar_articulos` | `ListarArticulosConUnFiltroDeOtroTenantNoDevuelveFilas` | no pasar `idMarca` al catálogo |
| J4 | Alcance, "todas", prioridad y online | el de J2 | imprimir vacío en vez de "todas"; alcance fijo en combos |
| J5 | Días con nombre (ISO, 7 = domingo) | el de J2 | correr el índice un día |
| J6 | Actualización de precios resumida | `LaActualizacionDePreciosSeResumeYLosHorariosNombranSuZona` | devolver siempre el detalle crudo |
| J7 | `proveedor_info` por nombre | `ElSupervisorEligeElProveedorPorNombreYElVendedorNo` | distinguir acentos; no topar los candidatos |
| J8 | Parámetros de margen y comisión con `LecturaDeCostos` | `LosParametrosDeMargenYComisionNoSeLeMuestranAlVendedor` | invertir el control por clave; no filtrar la lista |
| J9 | Ficha completa; impuesto y descuento sin costo cargado | `LaFichaMuestraLasCaracteristicasYLosCostosAunSinCostoCargado` | usar la política del POS; exigir costo cargado |
| J10 | Argumentos ajenos rechazados | `CatalogosRechazaLosArgumentosQueElTipoNoUsa`, `OrganizacionRechazaLosArgumentosQueLaSeccionNoUsa` | ignorar `id` en catálogos; ignorar `clave` en organización |
| J11 | Aviso de páginas con total y si hay más | `UnaPaginaDesbordanteSeRechazaYLaSegundaInformaElTotal` | informar el total restante |
| J12 | "al menos 200" y el orden real | `EnElTopeDelServicioLosDisponiblesDicenAlMenosYSuOrden` | tratar 200 filas como total exacto |
| J13 | Flecha solo si el destino difiere | `UnaTransferenciaMuestraLaFlechaSoloEnLaFilaDeOtraSucursal` | sacar la comparación |
| J14 | Zona nombrada | el de J6 | sacar la línea de la zona en el cliente |
| J15 | Tope de página 10000 | el de J11 | desactivar el control |
| J16 | Regla de comisiones corregida en este documento | sin test (solo texto) | — |

J9: el nombre de la base sale de un endpoint solo de Admin; Supervisor y Vendedor ven su id.

Con las correcciones: `dotnet build` 0 errores; filtro `ConectorMcp|CoberturaDelConector|SuperficieDeAutorizacion` 464 de 464.
Application no cambió en esta ronda.

### Cierre de judgment-day (2026-12-23)

`JUDGMENT: APPROVED` tras una ronda. La re-revisión no encontró problemas graves. Se corrigió además:

- Los dos casos de `conOfertaVigente` con punto de venta y lista ajenos no probaban nada; vuelven a compararse con un id inexistente en `UnIdDeOtroTenantRespondeIgualQueUnoInexistenteEnCadaArgumento`.
- La ficha informa si el nombre es propio o automático.

Sin corregir: si la base de un artículo estuviera dada de baja, la ficha mostraría su id. La baja de una base con artículos vigentes responde 409.

Filtro `ConectorMcp|CoberturaDelConector|SuperficieDeAutorizacion`: 464 de 464 sobre el código final.
