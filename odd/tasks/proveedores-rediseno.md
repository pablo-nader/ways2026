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
- [x] S2 backend: pedidos y entregas (migración + tabla hija + flag/demora), DTO de listado con resumen, filtro por día de pedido y "se pide hoy", orden por pedido.
- [x] S3 backend cuenta corriente: marca de NC y tipo, pagos sin aplicar por fila, fecha elegida en el ajuste (sin futuro).
- [x] S4a web: grilla con filtros por columna, totales y Pagar/Eliminar (#705).
- [x] S4b web: modal + validador de CUIT + pedidos y entregas.
- [x] S5 web: cuenta corriente + ajuste manual + links a comprobante/pago.
- [x] S6 web: Pagar (grilla y encabezado de la cuenta) abre el alta de pago de Pagos con el proveedor elegido. Decisión del dueño; reemplaza el flujo de una compra por vez.

## Calendario de pedidos y entregas (alcance posterior, encolado tras S5)
Prototipo: artifact CFo79tvWoZxqvW46EeYdeD, `project/Calendario.dc.html`. Consume los datos de S2.
- [x] C1 backend: endpoint de lectura semanal (pedidos por día desde las filas pedido→entrega, estado hecho/por hacer/vencido según OC del proveedor con esa fecha esperada; entregas = OC Pendiente/Parcial por fecha esperada con total; "A pagar" por día = suma de Pendiente; sugeridos del día incl. "cualquier día" con entrega por demora; conteo de pedidos por hacer hoy; "hoy" en zona de la empresa). Lotes recurrentes de OC aparecen solo como entregas. Lectura: Vendedor/Supervisor/Admin (mismo criterio que OC).
- Contrato de navegación (acordado con el orquestador): OC nueva en `/ordenes-compra/nueva` con `location.state = { idProveedor, fechaEsperada }` (agregar `fechaEsperada` si falta; Reposicion.tsx ~128-131 ya usa el state); OC existente en `/ordenes-compra/{id}`. La sesión de Compras (S14) conserva ambas rutas y el state.
- [x] C2 web: botón de calendario con badge en la nav del back-office (sobre main con #663), ruta nueva, página semanal + panel lateral, chips que abren OC nueva con fecha esperada prellenada u OC existente; crear solo Admin.
- Evidencia C1 (#706) y C2: hecho = OC no anulada del proveedor con fecha esperada igual a la entrega calculada; entregas pasadas no ofrecen crear; ruta `/ordenes-compra/calendario`. Judgment-day APPROVED en ambas, con comparación visual en oscuro y claro. Abierto: dos días de pedido con la misma entrega se cierran con una sola orden; las semanas pasadas usan los días de pedido actuales; el contador no se actualiza al anular una orden sin navegar.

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

### S2 (backend, pedidos y entregas)
Modelo (migración `ProveedoresPedidosYEntregas`, docs/10 §2):
- `proveedores`: `se_pide_cualquier_dia boolean NOT NULL DEFAULT true`, `demora_entrega_dias smallint NOT NULL DEFAULT 1` y CHECK `ck_proveedores_demora_entrega` (0, 1, 2, 3, 5, 7). Las filas existentes toman los defaults; sin backfill.
- `proveedores_dias_pedido` (tabla de tenant, `EntidadTenant`: `created_at`/`updated_at`/`deleted_at`): `id_proveedor_dia_pedido`, `id_tenant`, `id_proveedor` (FK compuesta `(id_proveedor, id_tenant)`, Restrict), `dia_pedido` y `dia_entrega` smallint ISO con CHECK 1..7, único parcial `ux_proveedores_dias_pedido_proveedor_dia` (`WHERE deleted_at IS NULL`), RLS forzada (`HabilitarRlsDeTenant`).
- API: `pedidos { cualquierDia, demoraDias, dias[{ diaPedido, diaEntrega }] }` opcional en alta (omitido = defaults) y edición (omitido = sin cambios; presente = reemplazo atómico bajo `FOR UPDATE` del proveedor, forma (b) sin reintento). Listado: `pedidos` por fila, filtro `diaPedido` (`hoy` o 1..7, `dia_pedido_invalido`), orden `pedido`; `hoy` usa `idPuntoVenta` (fija empresa) o `idEmpresa`, si no la zona por defecto.
- Decisiones: coincide con el día D si `se_pide_cualquier_dia` o hay fila viva con `dia_pedido = D` (el día de entrega no cuenta); la baja del proveedor no se bloquea por sus días y los da de baja (`tablasQueNoBloquean`); `ValueGeneratedNever` en las dos columnas nuevas (con `HasDefaultValue`, EF tomaba la demora 0 como "no informada" y guardaba 1); orden `pedido` ascendente = cualquier día primero, luego el día de pedido más temprano, desempate por razón social (descendente invierte los dos primeros criterios).
- Extras fuera de la lista de superficies: `IWaysDbContext` (DbSet), `ManejadorDeErrores` (23505 -> 409 `dia_pedido_repetido`), `padron.test.ts` web (columna `pedido`; los tipos nuevos quedan en `api/proveedores.ts`), golden `inventario-de-dependientes.txt`, `EscriturasSinReintentoEstructuralesTests` (sitio `ActualizarConPedidosAsync`).

- Mutaciones S2 (cada una vista en rojo y revertida): quitar `SePideCualquierDia ||` del filtro (fallan 6 tests Postgres y 7 de Application); usar `DiaEntrega` en vez de `DiaPedido` (5 y 7); día de la semana desde `UtcDateTime` en vez de la zona (3 de Domain, 2 `HoySe...` Postgres, 1 de Application); orden `pedido` ascendente con `OrderBy` cambiado (fallan el test Postgres y el de Application); quitar `ValueGeneratedNever()` (falla `ElListadoTraeLosPedidosDeCadaFilaYSoloLosDiasVivos`, solo en Postgres). El caso Tokyo del Domain no discrimina (UTC y Tokyo caen el mismo día).
- Mutación judgment-day F1 (vista en rojo y revertida): quitar `DeletedAt == null` de `DiasVivos()` hace fallar `ConIncluirEliminadosElFiltroYElOrdenPorPedidoIgnoranLosDiasDadosDeBaja` y `ElFiltroDeDiaConviveConLosDemasFiltrosYConIncluirEliminados` (Postgres). Con la corrección, un proveedor dado de baja ya no coincide por sus días (se dan de baja con él).
- Mutación judgment-day F2 (vista en rojo y revertida): cambiar el default de `demoraDias` omitida de 1 a 0 hace fallar `UnaDemoraOmitidaVale1YUnCeroExplicitoSeGuardaComoCero` (Postgres). La demora omitida vale 1 en el alta y en la edición con `pedidos`; el cuerpo usa `PedidosSolicitados` (`int?`) y la respuesta sigue siendo `PedidosDeProveedor`. F3: un renglón nulo en `dias` responde 400 `dia_invalido`.
- Verificación S2: Application.Tests 1806 verdes, Domain.Tests 2765 verdes (con las guardas `InventarioDeDependientesTests` y `EscriturasSinReintentoEstructuralesTests`), integración filtrada 44 verdes. La suite de integración completa corre en CI (en local se cuelga el host de pruebas con el Docker compartido).

### S3 (backend cuenta corriente)
- API: `tipos` repetible (compra, pago, notaDeCredito, ajuste, redondeo; Apertura siempre se devuelve; el header no se filtra), claves de orden `debe`/`haber`, `comprobante`, `esNotaDeCredito`, `pagoParcialDeLaCompra`, `detalle` compuesto; `POST ajustes` con `fecha` opcional (400 `ajuste_fecha_futura` / `ajuste_fecha_invalida`).
- Ajuste retroactivo: queda en la medianoche local de ese día y desplaza el `saldo_resultante` de las filas posteriores bajo el lock del proveedor (docs/10 §8).
- Orden por tipo/comprobante/detalle: se arma en memoria sobre el libro filtrado de un proveedor.
- Judgment-day: ronda 1 (orden de la pantalla vigente distinto de lo mostrado, desempate por fecha, borde `fecha >` sin test, comentario), un arreglo, re-juicio limpio: APPROVED.
- Abierto (sugerencia de ambos jueces): un ajuste puede fecharse antes del renglón de apertura.
- Verificación: Domain 2841, Application 1869, integración del ledger 95, web 11702 (verdes).

### S4a (web, grilla)
- `enUso` por fila en el listado, con el mismo criterio que el DELETE. Pagar elige la compra pendiente cuando hay varias (el modal de pago existente paga una compra); una deuda sin compras pendientes no se paga desde la grilla.
- Judgment-day: dos rondas de arreglo (foco y pantalla inerte del pago, copy de la baja, página recortada), re-juicio final limpio: APPROVED.
- Abierto: una baja o un guardado que vacía la última página libera la pantalla antes de que llegue la anterior (previo a la slice).

### S4b (web, modal)
- Sin leyendas explicativas: el CUIT solo muestra errores. La edición omite `pedidos` si no cambiaron.
- Judgment-day: un arreglo (días pisados desde una fila vieja, foco, anuncio de errores), re-juicio limpio: APPROVED.
- Verificación: web 12094 tests verdes, `tsc -b` y oxlint limpios.
- Comparación visual con el prototipo (oscuro y claro): `estilos/gestion.css` acotado a `.ws-gestion`; dos arreglos juzgados, re-juicio final limpio.

### S5 (web, cuenta corriente)
- Se conservan capacidades que el prototipo no muestra: pago por renglón (Admin), caja "Notas de crédito sin aplicar", "Ver histórico completo", "Volver a proveedores".
- Diferencias: badge "Ajuste manual" (el servidor ordena por esa etiqueta), punto de venta del comprobante con 5 dígitos, el link al pago solo para Admin.
- Judgment-day: arreglo de seis hallazgos más ajuste visual, re-juicios hasta quedar limpio: APPROVED.

### S6 (web, Pagar abre el alta de pago)
- Lógica del alta extraída de `Pagos.tsx` a `paginas/pagos/` (`useCatalogosDePago`, `useAltaDePago`, `AltaDePagoAProveedor`, `AvisoDePagoIncierto`); `ModalDeAltaDePago` sin cambios, `PagoAProveedor.tsx` eliminado. Sin cambios de CSS: el modal vive en un portal y trae su propia clase.
- El pago por renglón de la cuenta sigue con `ModalDePagoDeCompra`. Pagar sigue deshabilitado con saldo <= 0 (alcance aprobado).
- Roles sin cambios: ambos botones ya eran solo Admin, igual que `POST /api/pagos/administracion`; todas las lecturas del modal admiten Admin.
- Diferencias con el flujo anterior: una deuda sin compras pendientes ya se paga; varias compras en un solo pago; el alta no aplica pagos a cuenta ni notas de crédito existentes ni ofrece "cerrar en cero"; con varias empresas hay que elegirla para ver las compras pendientes.
- Un proveedor inactivo no viene en `/proveedores/opciones`: se agrega al selector para no perder la posibilidad de pagarle.
- Commit de la extracción: 0c703644; el cambio de las pantallas de proveedor va en el commit siguiente.
- Verificación: `tsc -b` y `npm run lint` con salida 0; `vitest run --maxWorkers=4` 414 archivos y 12453 pruebas verdes. Mutación (no agregar el proveedor ausente al selector): falla la prueba del inactivo; revertida. Pendiente: judgment-day y comparación visual.
- RED observado: 17 pruebas nuevas o reescritas fallando antes de la implementación. Las pruebas de `Pagos.test.tsx` pasan sin cambios.
- Judgment-day ronda 1: un fallo incierto del alta (sin respuesta, 5xx, 4xx sin código de la API) sigue para toda categoría el camino que antes era solo de personal (cierra, limpia, avisa y relee); un rechazo cierto conserva el formulario. RED: 6 pruebas nuevas. La prueba de rechazo de la grilla usa ahora un 400 con código. `tsc -b` y `npm run lint` con salida 0; `vitest run --maxWorkers=4` 414 archivos y 12459 pruebas verdes.
