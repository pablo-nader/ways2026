# OC con costo final (IVA incluido)

## Objetivo
Las órdenes de compra se cargan y se muestran siempre con costo unitario final (IVA incluido). El bloque de totales conserva el desglose neto / IVA / total.

## Decisión
El servidor sigue guardando el costo NETO (`ItemOrdenCompra.CostoUnitarioEstimado`, numeric(14,4), sin IVA y antes del descuento). Sin cambios de backend ni de esquema: la conversión se hace en la web.

- Abrir: neto → final con la alícuota de la línea (`importeConIvaDesdeNeto`, 4 decimales; por bulto = final por unidad × unidades por bulto).
- Guardar: final → neto (÷ (1 + alícuota), 4 decimales). Invariante: si el final mostrado es el derivado de `costoEstimadoCargado`, se reenvía ese neto tal cual (el servidor compara por igualdad exacta para decidir "costo manual").
- Precargas (Volver a pedir faltantes): llegan netas y se llevan a final cuando el catálogo de alícuotas está cargado.
- Detalle de solo lectura: costo estimado y real finales; total de la línea = `totalConIva`.
- Sin tocar: OC → compra (`lineaDesdeCoberturaDeOrden`).

## Tareas
- [x] T1 Modo de precios final y conversión neto/final en `api/ordenesDeCompra.ts` (carga, guardado, precarga, totales).
- [x] T2 Editor y modal recurrente consumen `MODO_DE_PRECIOS_DE_ORDEN` (grilla y bloque de totales con `conIva`).
- [x] T3 Vista de solo lectura con costos finales y total con IVA.
- [x] T4 Tests: conversión, invarianza neto→final→neto (21 / 10,5 / 27 / 0 %, 0,01, por bulto), pantallas.

## Checks
vitest (api, ordenesDeCompra, compras, OrdenDeCompra, OrdenesDeCompra), suite completa, `tsc -b`, oxlint.

## Evidencia
Ver el mensaje del commit y el reporte de verificación.
