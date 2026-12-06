# Proveedores — rediseño (grilla, alta, cuenta corriente)

Fuente de verdad visual: artifact https://claude.ai/artifact/KeL12ooJwKQkDAoAeoaHWY (Proveedores.dc.html, CuentaProveedor.dc.html). Entrega: PRs apilados a main, judgment-day por slice.

## Alcance aprobado (resumen)
- Grilla: Proveedor (razón + fantasía), CUIT, Pedido → entrega, Margen, Saldo, Estado, Acciones. Todo ordenable en servidor. Filtros: texto, CUIT, día de pedido (incl. "Se pide hoy" en zona de la empresa), saldo (Les debo / A favor / En cero), estado. Totales sobre todas las páginas. Saldo solo número con 3 colores.
- Acciones: cuenta corriente (pestaña nueva), Pagar (deshabilitado si saldo ≤ 0; reusa el modal de pago que haya en main), Editar, Eliminar (deshabilitado si está en uso).
- Modal ancho (xl) con Datos fiscales / Contacto / Pedidos y entregas / observaciones / Activo. CUIT con dígito verificador, cliente y servidor.
- Dato nuevo: pedidos y entregas por proveedor.
- Cuenta corriente: encabezado con saldo y pagos sin aplicar, chips de tipo, Debe/Haber, comprobante como link, íconos warn. NC como tipo propio. Ajuste manual con fecha.

## Hallazgos del mapeo (2026-12-05)
- No existe validador de CUIT con dígito verificador (solo 11 dígitos, `ServicioDeProveedores.ExigirDigitosDeCuit`).
- Listado: `ServicioDeProveedores.ListarAsync` + `OrdenDeProveedores`; sin saldo ni totales. Patrón de totales: `PaginaDeCompras` (#657).
- Zona horaria: `ParametroConocido.ZonaHoraria` vía `ServicioDeParametros.ResolverAsync` (empresa → default).
- NC de compra: no es tipo del ledger; es `Compra` con importe negativo cuyo comprobante tiene signo < 0. Requiere joinear el tipo de comprobante para exponerla.
- Ledger ya enlaza `IdComprobanteCompra`/`IdPago`, y expone `SaldoPendienteDeLaCompra` y `DisponibleDelPago`; el header tiene `DisponibleEnPagos`.
- Ajuste no acepta fecha (usa reloj).
- Abrir un pago puntual: ya existe `/pagos?id=N` (Pagos.tsx ~437, usado por el libro de Tesorería). Se reutiliza; coordinar con "Rediseño de Pagos" para que el deep link sobreviva a su reescritura. No agregar parámetro nuevo.

## Slices (stacked-to-main)
- [x] S1 backend: saldo en listado, orden por saldo, filtros saldo/estado, totales (debo/a favor), validador de CUIT con dígito verificador en alta/edición (400 cuit_invalido).
- [ ] S2 backend: pedidos y entregas (migración + tabla hija + flag/demora), DTO de listado con resumen, filtro por día de pedido y "se pide hoy", orden por pedido.
- [ ] S3 backend cuenta corriente: marca de NC y tipo, pagos sin aplicar por fila, fecha elegida en el ajuste (sin futuro).
- [ ] S4 web: grilla + modal + validador de CUIT + pedidos y entregas + Pagar/Eliminar.
- [ ] S5 web: cuenta corriente + ajuste manual + links a comprobante/pago.

## Calendario de pedidos y entregas (alcance posterior, encolado tras S5)
Prototipo: artifact CFo79tvWoZxqvW46EeYdeD, `project/Calendario.dc.html`. Consume los datos de S2.
- [ ] C1 backend: endpoint de lectura semanal (pedidos por día desde las filas pedido→entrega, estado hecho/por hacer/vencido según OC del proveedor con esa fecha esperada; entregas = OC Pendiente/Parcial por fecha esperada con total; "A pagar" por día = suma de Pendiente; sugeridos del día incl. "cualquier día" con entrega por demora; conteo de pedidos por hacer hoy; "hoy" en zona de la empresa). Lotes recurrentes de OC aparecen solo como entregas. Lectura: Vendedor/Supervisor/Admin (mismo criterio que OC).
- Contrato de navegación (acordado con el orquestador): OC nueva en `/ordenes-compra/nueva` con `location.state = { idProveedor, fechaEsperada }` (agregar `fechaEsperada` si falta; Reposicion.tsx ~128-131 ya usa el state); OC existente en `/ordenes-compra/{id}`. La sesión de Compras (S14) conserva ambas rutas y el state.
- [ ] C2 web: botón de calendario con badge en la nav del back-office (sobre main con #663), ruta nueva, página semanal + panel lateral, chips que abren OC nueva con fecha esperada prellenada u OC existente; crear solo Admin.

## Decisiones / modelo (a completar por slice)
- Coordinar con "Rediseño de Compras" (CUIT obligatorio para comprobantes fiscales, `percibeIva`/`percibeIibb` ya existen) y "Rediseño de Pagos" (modal de pago).

## Evidencia
### S1 (backend)
- Mutación del filtro `debo` (`Saldo > 0` -> `>= 0`): falla `ElFiltroDeSaldoSeparaLosQueSeDebenLosAFavorYLosEnCero(debo)`; revertida.
- Mutación del total (`TotalDebo` solo con `Saldo > 100`): fallan `LosTotalesCubrenTodasLasFilasFiltradasYNoSoloLaPagina` y `LosTotalesRespetanLosDemasFiltros`; revertida.
- Validador de CUIT: `ValidadorDeCuit` (Domain) con tests de válido, dígito malo, largo y los casos 11->0 / 10->9; se aplica solo al escribir (alta y edición), la edición de un id inexistente sigue respondiendo 404 antes.
- Fixtures de CUIT corregidos: 30712345678/30712345679 -> 30712345671 y 30-71234567-8 -> 30-71234568-9 (alta/edición por servicio o API).
- Judgment-day F1: la edición ya no revalida el dígito verificador cuando el CUIT normalizado es igual al guardado (proveedor heredado editable); mutación (validar siempre en la edición): falla `EditarOtrosCamposConElCuitInvalidoYaGuardadoSinCambiarloEsPermitido`; revertida.
- Judgment-day F2: el proveedor dado de baja del fixture (Fox) tiene saldo 500; mutación (totales con `IgnoreQueryFilters(["BajaLogica"])`): fallan `LosTotalesExcluyenLosDadosDeBajaYLosIncluyenConIncluirEliminados`, `LosTotalesCubrenTodasLasFilasFiltradasYNoSoloLaPagina` y `LosTotalesRespetanLosDemasFiltros`; revertida.
- El texto del listado ya miraba razón social O fantasía (`busqueda` y `razonSocial`), sin cambios.
- Tipos web: `PaginaDeProveedores` y `ProveedorDeGrilla` en `api/proveedores.ts` (el `ProveedorListado` compartido no cambia para no tocar 16 fixtures; se unifica en S4).
