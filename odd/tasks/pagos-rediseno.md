# Rediseño de Pagos (`/pagos`, Admin)

Prototipo (fuente de verdad de look y copy): artifact KeL12ooJwKQkDAoAeoaHWY, `project/Pagos.dc.html`.

## Objetivo
Grilla de Pagos al estilo de Compras (ordenable en todas las columnas, totales de todas las páginas, filtros por columna),
acciones con íconos, alta/edición con aplicación a compras atómica, y modal "Ver compras" con edición de importes aplicados.

## Reglas
- Copy (dueño): los tooltips NO dicen "(pestaña nueva)" (p. ej. "Ver compra"); el link igual abre en pestaña nueva y el aria-label puede conservar "en una pestaña nueva".
- "Sin aplicar" reemplaza "Disponible" en la copia. Tolerancia `tolerancia_redondeo_pago_proveedor` (500).
- Pagos de personal bloqueados ("Se corrige desde Personal"); período conciliado bloquea editar/quitar/aplicar.
- Caso del dueño: pago 10.000 aplicado a compra 9.999,95 deja 0,05 sin aplicar; cubrir ambos sentidos en tests.
- "Reasignar" de personal: dentro de Ver (modal de detalle de pago de personal) — se confirma en S3.

## Slices (stacked-to-main, judgment-day por slice)
- [x] S1 backend: listado de administración con orden por toda columna, totales (importe, sin aplicar) de todas las páginas, filtros por columna (destinatario proveedor/empleado, medio, concepto, categoría, origen, PV), resumen de aplicaciones por fila.
- [ ] S2 backend: alta con aplicaciones atómicas (dto-contract-honesty) + endpoint PUT de importe de aplicación (guarda de conciliación, tolerancia, lock, single-read-under-lock).
- [ ] S3 web: grilla + acciones + eliminar alertdialog + selector de empresa en cabecera.
- [ ] S4 web: modal de alta/edición con compras pendientes.
- [ ] S5 web: modal "Ver compras" con edición, "Cerrar en cero" (reusa ajuste-de-redondeo), chip de sin aplicar.

## Evidencia
(se completa por slice)

### S1 (backend del listado)
- Ruta: delegada (un escritor). Sin migración ni tabla nueva.
- Contrato nuevo de `GET /api/pagos/administracion`: query `idPersonal`, `idMedioPago`, `concepto` (contiene, sin distinguir mayúsculas),
  `orden` (fecha, destinatario, categoria, concepto, medio, origen, puntoVenta, importe, sinAplicar) y `direccion`; 400 `orden_invalido` /
  `direccion_invalida` / `direccion_sin_orden`. Los parámetros anteriores se conservan. Respuesta: `totalImporte` y `totalSinAplicar`
  (todo el conjunto filtrado); por fila `idPersonal`, `nombrePersonal`, `cantidadDeCompras`, `numeroDeCompraAplicada`, `conciliado`.
  "Sin aplicar" es el `disponible` de siempre (solo pagos de proveedor; el resto es null y va al final al ordenar).
- Desempate por id ascendente con `orden`; sin `orden`, fecha e id descendentes. Vacíos al final en las dos direcciones.
- Evidencia: commit 8ceb8cbb (sha previo al amend de esta nota: ver git log). Ways.Application.Tests 1738 correctas (incluye los guard
  tests estructurales); integración 6 correctas en `PagosDeAdministracionListadoTests` (orden de las 9 columnas x 2 direcciones con
  páginas de 2, totales, filtros, resumen) y 95 correctas en las clases de pagos preexistentes (administración, aplicaciones, personal, edición).
