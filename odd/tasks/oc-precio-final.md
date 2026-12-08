# OC con costo final (IVA incluido)

## Objetivo
Las órdenes de compra se cargan y se muestran siempre con costo unitario final (IVA incluido). El bloque de totales conserva el desglose neto / IVA / total.

## Decisión
El servidor sigue guardando el costo NETO (`ItemOrdenCompra.CostoUnitarioEstimado`, numeric(14,4), sin IVA y antes del descuento). Sin cambios de backend ni de esquema: la conversión se hace en la web.

- Abrir: neto → final con la alícuota de la línea (`importeConIvaDesdeNeto`, 4 decimales; por bulto = final por unidad × unidades por bulto).
- Guardar: final → neto (÷ (1 + alícuota), 4 decimales). Invariante: si el final mostrado es el derivado de `costoEstimadoCargado`, se reenvía ese neto tal cual (el servidor compara por igualdad exacta para decidir "costo manual").
- Precargas (Volver a pedir faltantes): llegan netas y se llevan a final cuando el catálogo de alícuotas está cargado.
- Detalle de solo lectura: costo estimado y real finales; total de la línea = `totalConIva`.
- OC → compra (`lineaDesdeCoberturaDeOrden`): ver T5.

## Tareas
- [x] T1 Modo de precios final y conversión neto/final en `api/ordenesDeCompra.ts` (carga, guardado, precarga, totales).
- [x] T2 Editor y modal recurrente consumen `MODO_DE_PRECIOS_DE_ORDEN` (grilla y bloque de totales con `conIva`).
- [x] T3 Vista de solo lectura con costos finales y total con IVA.
- [x] T4 Tests: conversión, invarianza neto→final→neto (21 / 10,5 / 27 / 0 %, 0,01, por bulto), pantallas.
- [x] T5 OC→compra: códigos y alícuota. Al crear una compra desde la OC la línea no traía el código del proveedor ni la alícuota; sin alícuota, `reconvertirImportesPorModo` no convierte el neto al pasar a Remito (precio con IVA) y el precio quedaba bajo.
  - Servidor: `ItemDeOrden.CodigoProveedor` (el código vivo más antiguo del proveedor de la orden, una consulta por detalle; `null` sin artículo, sin código vivo o si el vivo es de otro proveedor; solo en `GET /{id}`, las respuestas de escritura lo dejan `null`).
  - Web: `lineaDesdeCoberturaDeOrden` toma `idAlicuotaIva`, `codigoProveedor` y `codigoConsultado` del item. El importe sigue siendo `costoEstimado` (neto de IVA).
  - La cobertura siempre encuentra el item (pendiente > 0 implica pedida > 0), así que la alícuota nunca queda vacía en estas líneas y no hace falta un guardia asíncrono en `completarConArticulo`.
  - Hallazgo: `costoEstimado` es el promedio ponderado de `CostoUnitarioEstimado`, que se guarda ANTES del descuento; el descuento se hereda en T6.
  - RED: `ElDetalleTraeElCodigoDelProveedorDeLaOrdenPorLinea` falla con KeyNotFoundException (no existe `codigoProveedor`); Vitest `lineaDesdeCoberturaDeOrden`: 3 failed (alícuota/código y ida y vuelta a Remito 100 → 100 en vez de 121).
- [x] T6 Compra desde OC hereda descuento. `lineaDesdeCoberturaDeOrden` copia `descuentoPorcentaje` de las líneas cotizadas del artículo en la orden; si difieren, usa el efectivo (descuento total / bruto total, aritmética del calculador, 2 decimales). El importe sigue siendo `costoEstimado` (antes del descuento), así que importe × (1 − d) reproduce el neto de la orden. Sin cambios de backend.
  - RED: 5 tests de `descuento heredado de la orden` fallan (descuentoPorcentaje null en vez de 12,5 / 10 / 15 / 3,33 / 10).
- [x] T7 Líneas de la OC en el modo de precios vigente de la compra. Verificación visual en la app real: la compra nueva no tiene tipo ("Elegir…"), `discriminaIvaEfectivo(null, …)` da false y los importes se leen como FINALES; las líneas cargaban 100/100/200 (netos), Remito dejaba 100 (esperado 121) y Factura A las llevaba a 82,6446 (neto leído como final). El test de ida y vuelta partía de un modo neto que la UI nunca usa.
  - Web: `lineasDeOrdenEnModo` (`reconvertirImportesPorModo` desde `MODO_NETO_DE_ORDEN`, mismo camino que un cambio de modo) se aplica al precargar con el modo vigente (`modoDePreciosRef`, actualizado en cada render) y las tasas de los items de la orden (`porcentajesConAlicuotasDeItems({}, items)`), sin depender de que el catálogo de alícuotas ya haya llegado. Sin tipo: 121; Remito: 121; Factura A: 100; vuelta a Remito: 121.
  - Impuesto interno: al precargar `impuestoInternoPorUnidad` es 0 (lo completa el artículo después), así que la conversión no lo mueve; queda documentado en un test.
  - RED: test de página `las líneas de la orden arrancan en el modo vigente` falla (importe 100,00 en vez de 121,00).
- [x] T8 Impuesto interno en la compra creada desde una OC. Decisión del dueño: el precio final de la línea incluye el II, igual que un artículo elegido a mano. La OC guarda el neto SIN II y `completarConArticulo` solo cargaba `impuestoInternoPorUnidad` (async) sin tocar el importe, así que sin tipo/Remito el precio final omitía el II y un cambio posterior a Factura A restaba un II nunca sumado.
  - Diseño (opción A, sin backend): la línea de la OC lleva `internoDeOrdenPendiente`; al llegar el artículo, `completarConArticulo(l, articulo, modo)` suma una sola vez el II (por UM, `impuestoInternoPorUnidadDeMedida`) al importe si el modo no discrimina IVA y baja la marca (si discrimina, solo la baja: el II va en su columna). `CompraEditor` le pasa `modoDePreciosRef.current` en el callback del hook. De ahí en más `reconvertirImportesPorModo` suma/quita el II al cambiar de modo. Sin tipo/Remito: 131; Factura A: 100; vuelta a Remito: 131; II 0: 121. Un borrador reabierto no lleva la marca: no cambia.
  - RED: 4 tests de `impuesto interno en las líneas de una orden` fallan (importe 121 en vez de 131 e ida y vuelta); test de página falla sin pasar el modo (121,00 en vez de 131,00).

## Checks
vitest (api, ordenesDeCompra, compras, OrdenDeCompra, OrdenesDeCompra), suite completa, `tsc -b`, oxlint.

## Evidencia
Ver el mensaje del commit y el reporte de verificación.

## Judgment day

- JD-1 (fixed): al cargar una orden, el índice de alícuotas del editor suma la tasa que el servidor devolvió con cada línea (`porcentajesConAlicuotasDeItems`, el catálogo prevalece), de modo que una alícuota dada de baja ya no cae a 0 al guardar. ModalDeOrdenRecurrente solo crea líneas nuevas desde el catálogo: sin cambios.
- Verificación: vitest (13 archivos, 337 tests) verde, `tsc -b` limpio, oxlint sin errores nuevos.
