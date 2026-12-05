# Rediseño de Pagos (`/pagos`, Admin)

Prototipo (fuente de verdad de look y copy): artifact KeL12ooJwKQkDAoAeoaHWY, `project/Pagos.dc.html`.

## Objetivo
Grilla de Pagos al estilo de Compras (ordenable en todas las columnas, totales de todas las páginas, filtros por columna),
acciones con íconos, alta/edición con aplicación a compras atómica, y modal "Ver compras" con edición de importes aplicados.

## Reglas
- "Sin aplicar" reemplaza "Disponible" en la copia. Tolerancia `tolerancia_redondeo_pago_proveedor` (500).
- Pagos de personal bloqueados ("Se corrige desde Personal"); período conciliado bloquea editar/quitar/aplicar.
- Caso del dueño: pago 10.000 aplicado a compra 9.999,95 deja 0,05 sin aplicar; cubrir ambos sentidos en tests.
- "Reasignar" de personal: dentro de Ver (modal de detalle de pago de personal) — se confirma en S3.

## Slices (stacked-to-main, judgment-day por slice)
- [ ] S1 backend: listado de administración con orden por toda columna, totales (importe, sin aplicar) de todas las páginas, filtros por columna (destinatario proveedor/empleado, medio, concepto, categoría, origen, PV), resumen de aplicaciones por fila.
- [ ] S2 backend: alta con aplicaciones atómicas (dto-contract-honesty) + endpoint PUT de importe de aplicación (guarda de conciliación, tolerancia, lock, single-read-under-lock).
- [ ] S3 web: grilla + acciones + eliminar alertdialog + selector de empresa en cabecera.
- [ ] S4 web: modal de alta/edición con compras pendientes.
- [ ] S5 web: modal "Ver compras" con edición, "Cerrar en cero" (reusa ajuste-de-redondeo), chip de sin aplicar.

## Evidencia
(se completa por slice)
