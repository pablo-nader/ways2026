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
- "Reasignar" de personal: dentro de Ver (modal "Detalle del pago" de un pago de personal) — confirmado e implementado en S3.

## Slices (stacked-to-main, judgment-day por slice)
- [x] S1 backend: listado de administración con orden por toda columna, totales (importe, sin aplicar) de todas las páginas, filtros por columna (destinatario proveedor/empleado, medio, concepto, categoría, origen, PV), resumen de aplicaciones por fila.
- [x] S2 backend: alta con aplicaciones atómicas (dto-contract-honesty) + endpoint PUT de importe de aplicación (guarda de conciliación, tolerancia, lock, single-read-under-lock).
- [x] S3 web: grilla + acciones + eliminar alertdialog + selector de empresa en cabecera.
- [x] S4 web: modal de alta/edición con compras pendientes.
- [x] S5 web: modal "Ver compras" con edición, "Cerrar en cero" (reusa ajuste-de-redondeo), chip de sin aplicar.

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
- Evidencia: commit 40f2b6ac. Ways.Application.Tests 1738 correctas (incluye los guard
  tests estructurales); integración 6 correctas en `PagosDeAdministracionListadoTests` (orden de las 9 columnas x 2 direcciones con
  páginas de 2, totales, filtros, resumen) y 95 correctas en las clases de pagos preexistentes (administración, aplicaciones, personal, edición).

### S2 (alta con aplicaciones y cambio de importe)
- Ruta: inline (un escritor, sin migración ni tabla nueva). Hallazgo que condiciona el diseño: un trigger diferido de la base
  (`tg_aplicaciones_pago_no_excede_compra`) impide que las aplicaciones vivas de una compra superen su total, así que "aplicar de
  más dentro de la tolerancia" no se puede guardar como importe: se aplica hasta el lugar de la compra y el resto se absorbe como
  redondeo del lado del pago (el mecanismo de `cerrarEnCero`, sin inventar otro).
- `POST /api/pagos/administracion` acepta `aplicaciones: [{idComprobanteCompra, importe}]` (0 a 20; vacío = ninguno). Solo categoría proveedor
  con `idProveedor` explícito (400 `aplicaciones_requieren_proveedor`) y sin `idComprobanteCompra` (400 `aplicaciones_con_compra_ligada`).
  Misma transacción: compras `FOR UPDATE` en id ascendente, alta del pago, aplicación con las reglas de `POST /api/pagos/{id}/aplicaciones`
  (helper compartido `AplicarSobreComprasBloqueadasAsync`); cualquier error deshace también el pago. Respuesta 201 de siempre
  (`PagoConLineas`) más `aplicaciones` y `disponible` (sin aplicar).
- `PUT /api/pagos/{id}/aplicaciones/{idAplicacion}` (GestionDeCatalogo) `{importe}` = importe nuevo; responde `ResultadoDeActualizarAplicacion`
  `{pago, idAplicacion, idComprobanteCompra, importe, redondeoAbsorbido, saldoPendienteDeLaCompra}`. 404 antes que 400
  `aplicacion_importe_invalido`; 409 `periodo_conciliado`, `aplicacion_excede_disponible`, `aplicacion_excede_saldo` (exceso > tolerancia).
  Bajar revierte los redondeos vigentes del pago y de la compra, como desaplicar. Mismo importe: sin escrituras ni auditoría.
- "Cerrar en cero" no cambia: `ajuste-de-redondeo` del pago cierra el sin aplicar (caso del dueño, 0,05); lo pedido de más se absorbe en el propio PUT.
- Evidencia: Ways.Application.Tests 1761 y Ways.Domain.Tests 2722 correctas (incluye guards estructurales; el sitio nuevo está en la lista
  de `EscriturasSinReintentoEstructuralesTests`); integración 246 correctas (22 nuevas en `PagosAplicacionesRedisenoTests` más las clases de
  aplicaciones, redondeo, administración, personal, conciliación y `SuperficieDeAutorizacion`). Mutaciones probadas: sin el lock del pago el
  test de concurrencia se pone rojo (el backstop de la base responde `aplicacion_excede_pago`), sin la guarda de conciliación y con la
  tolerancia anulada fallan los tests de periodo conciliado y de límite exacto de 500 (revertidas).
- Regla del dueño (tolerancia por PAGO, no por compra): en el alta, lo absorbido sumado en todas las compras del pedido no puede superar la
  tolerancia (exacto 500 entra, +0,01 da 409 `aplicacion_excede_saldo`); en el PUT cuenta el redondeo que el pago ya absorbió más el exceso
  nuevo. `POST /{id}/aplicaciones` sigue estricto. Tests nuevos: 2 en `PagosAplicacionesRedisenoTests` (31 en la clase); mutación (tolerancia
  por compra) los pone en rojo. Integración de pagos 114 correctas, Ways.Application.Tests 1761.

### S3 (web: grilla y acciones)
- Ruta: delegada (un escritor). Sin migración ni tabla nueva; nada bajo src/Ways.Api ni src/Ways.Application.
- Grilla (`paginas/pagos/GrillaDePagos.tsx`, presentacional) sobre `useGrillaDeServidor` como Retiros/Ventas: las nueve columnas de datos ordenan en el servidor
  (`EncabezadoOrdenable`, `aria-sort`; cambiar el orden vuelve a la página 1), fila de filtros por columna (fechas, destinatario con grupos Proveedores/Personal
  -> `idProveedor`/`idPersonal`, categoría, concepto con demora, medio, origen, PV, Limpiar), pie "Totales" con `totalImporte`/`totalSinAplicar` de la respuesta.
  Empresa pasó a un selector de la cabecera junto a "Nuevo pago" (cambiarla limpia el PV elegido; Limpiar la conserva). "Sin aplicar" reemplaza a "Disponible".
- Acciones con ícono (`BotonIcono` ganó `aplicar` y `compras`): Editar o Ver (pago conciliado o de personal; motivos "Período conciliado" / "Se corrige desde Personal"),
  Aplicar a compras (solo proveedor con sin aplicar > 0 y sin bloqueo), Ver compras (modal de solo lectura `ModalDeComprasDelPago`), Eliminar (alertdialog con los
  efectos y "No se puede deshacer.", Cancelar con el foco; `ConfirmacionDeBaja` ganó la prop opcional `cuerpo`). Los tooltips no dicen "(pestaña nueva)"; el aria-label del
  enlace a la compra sí. La lógica pura vive en `utilidadesGrillaDePagos.ts`.
- Reasignar: en `ModalDeDetalleDePago` (Ver de un pago de personal); reusa `ModalDeReasignacionDePago`. Se quitaron la columna "Compra" y los botones "Vincular a compra" /
  "Crear compra" de la fila: "Aplicar a compras" abre por ahora el picker de vínculo existente (lo reemplaza S4); "Crear compra desde un pago" queda sin entrada en la grilla.
- Contraste: las insignias usan las clases `.badge text-bg-*` que ya mapean a tokens `--ws-*`; razones calculadas (claro / oscuro): Proveedor 5,03 / 7,50, Sueldos 4,90 / 7,04,
  Servicios 5,53 / 7,43, Impuestos 5,51 / 7,74, Otros 5,71 / 7,20, "Sin aplicar" (--ws-info) sobre superficie 6,82 / 8,32. Sin revisión visual en navegador (sin backend local).
- Evidencia: tsc -b limpio, oxlint sin avisos nuevos, `npm run build` correcto; vitest completo 351 archivos / 11084 correctas; el único fallo de esa corrida
  (`Tenants.test.tsx` "aprovisionar de nuevo…", timeout de 5 s) pasa solo (50 correctas): lo dispara la carga de la corrida completa, no este cambio. Pagos.test.tsx 113 tests,
  GrillaDePagos.test.tsx 38, utilidadesGrillaDePagos.test.ts y pagosDeAdministracion.test.ts con los casos nuevos (cada columna x orden, totales, filtros, acciones y motivos, eliminar).

### S4 (web: modal de alta y edición con compras pendientes)
- Ruta: delegada (un escritor). Sin migración ni cambios de backend.
- Alta (`paginas/pagos/ModalDeAltaDePago.tsx`) con la disposición del prototipo: Fecha / Categoría / Proveedor, Empleado o Área; Concepto / N.º de factura;
  compras pendientes (`SeccionDeComprasPendientes`, `useComprasPendientes`: `GET /api/compras` confirmadas con saldo del proveedor en la empresa); "Medios de pago"
  (`EditorDeLineasDePago` con `compacto`); resumen "Total del pago" / "Queda sin aplicar"; "Registrar pago". Un solo `POST /api/pagos/administracion` con `aplicaciones`.
  Un rechazo del servidor vuelve a leer las compras. Estilos en `estilos/pagos.css`.
- Edición desde Pagos (`ModalDeEdicionDeAdministracion`, estado compartido en `useFormularioDeEdicionDePago`): misma disposición. `ModalDeEdicionDePago` queda para el
  POS y el detalle de turno, sin cambios de diseño. "Aplicar a compras" abre "Editar pago"; el picker de vínculo se quitó.
- Se quitó la leyenda "Se registra como pago de personal…" de los dos modales.
- Diferencias con el prototipo (manda el backend): el alta suma una fila con Empresa, Punto de venta (obligatorio en pagos a proveedor; se preelige si hay uno solo),
  Área y Detalle; la fecha no se edita; la edición no es atómica con la aplicación (`PUT` y después `POST /{id}/aplicaciones`, estricto, sin tolerancia): si el pago se
  guardó y la aplicación falla, se avisa así; sin cambios en el pago solo se aplica. Con un empleado elegido no hay concepto ni factura.
- Decisiones de interfaz: el alta abre en Proveedor y exige elegirlo; concepto vacío de un pago a proveedor se completa con "Pago a <proveedor>"; las compras se listan de la más nueva a la más vieja.
- Evidencia: RED observado antes de implementar (18 de 19 fallando). tsc -b limpio, lint sin avisos en los archivos tocados. vitest completo 410 archivos / 12262 correctas.
  Revisión visual con el stack real en local (oscuro, claro y angosto) contra el prototipo renderizado; alta con aplicación y "Aplicar a compras" probados contra la API.
- Judgment-day, ronda 1:
  - F1: al subir el importe de un pago ligado, el sin aplicar y el saldo de la compra ligada descuentan lo que el `PUT` le agrega (espejo de `AjustarAplicacionesAlNuevoImporteAsync`; sin la lista completa de pendientes no se ofrece el aumento).
  - F2: una compra marcada que deja de estar pendiente se sigue viendo y bloquea el envío hasta desmarcarla.
  - F3: por debajo de 576 px la referencia de cada medio pasa a una segunda fila (captura a 400 px en las dos ventanas).
  - F4: en la edición, una validación local nueva reemplaza al rechazo anterior del servidor.
  - F5: Compra, Fecha y Saldo ordenan (solo la vista; el reparto automático sigue el orden original). vitest completo 411 archivos / 12274 correctas.
- Judgment-day, ronda 2: con la lectura de pendientes fallida la edición mantiene el error con "Reintentar" y omite "Queda sin aplicar" si depende del saldo no leído de la compra ligada. vitest completo 411 / 12276 (la primera corrida tuvo un fallo por carga en `GrillaDeItemsDeCompra`, que pasa solo).

### Idempotencia del alta administrativa (backend)
- Motivo: en producción un reintento tras una respuesta perdida registró el pago dos veces.
- Ruta: delegada (un escritor). Migración `PagosIdempotencia`: `pagos.clave_de_idempotencia` y `pagos.huella_de_solicitud` nullable,
  índice único `ux_pagos_clave (id_tenant, clave_de_idempotencia)`. Contrato y precedencia en doc 10 §5.
- Web (slice posterior): un GUID por alta. Mientras el resultado del envío anterior sea desconocido (error de red, timeout, 5xx
  incluido 503 `resultado_incierto`) se reenvía la MISMA clave, aunque cambie el contenido. Se genera otra solo después de un éxito
  (201, o 200 `repetido: true`) o de un rechazo definitivo: un 4xx distinto de `clave_de_idempotencia_reutilizada` a una clave sin
  ningún envío de resultado desconocido. Con un envío desconocido previo ningún 4xx habilita el cambio: los 400 de forma, 401 y 403
  salen antes de buscar la clave, y el envío anterior puede seguir en curso. Conservar la clave tras un rechazo siempre es seguro (un
  intento fallido no la toma). 409 `clave_de_idempotencia_reutilizada` significa que algo SÍ se escribió con esa clave (pago vigente
  o ya eliminado): mandar al usuario a revisar el listado de pagos antes de registrar otro.
- Evidencia: RED observado antes de implementar; `PagosIdempotenciaTests` y el respaldo en `ManejadorDeErroresOrdenesDeCompraTests`
  22 correctas; Ways.Application.Tests 1930 y Ways.Domain.Tests 2954 correctas; integración filtrada (clases que tocan `pagos`,
  `SuperficieDeAutorizacion`, `AislamientoDeTenant` y `ManejadorDeErrores`) 779 correctas.
- Mutaciones (revertidas): sin la búsqueda de la clave fallan los 4 casos de estado cambiado; sin el manejo del 23505 fallan el
  perdedor de la carrera y los seis pedidos simultáneos; sin el chequeo de baja falla el test del pago eliminado.
- Pendiente: sin clave siguen `POST /api/pagos`, `/api/pagos/de-compra/{idCompra}`, `/api/compras/{id}/pagos`,
  `/api/personal/{id}/pagos` y `/api/pos/personal/{id}/pagos`. El alta de la pantalla Pagos con un empleado elegido
  usa `/api/personal/{id}/pagos`, así que ese caso sigue sin protección.
- Judgment-day, ronda 1 (4 hallazgos confirmados):
  - F1: un caso por subcampo de líneas y aplicaciones en la huella; quitar cada uno del cálculo hace fallar su caso.
  - F2: corregido el contrato de la web (arriba): cambiar la clave al cambiar el contenido recreaba el duplicado.
  - F3: la huella no tiene versión; un campo nuevo se agrega solo si difiere de su valor por defecto. Valor literal fijado en un test.
  - F4: con clave, un `ErrorDominio` de la transacción también vuelve a buscarla. RED: 4 casos fallaban con `periodo_conciliado` /
    `compra_anulada` antes del cambio. Los chequeos previos a la transacción no repiten la búsqueda.
  - Verificación: Ways.Application.Tests 1936 correctas; integración `PagosIdempotenciaTests`, `RedondeoDePagosTests` y `PagosApi` 90 correctas.

### S5 (web: modal "Ver compras" con edición)
- Ruta: delegada (un escritor). Sin migración ni cambios de backend.
- `paginas/pagos/ModalDeComprasDelPago.tsx`: columnas Compra / Fecha / Pendiente de la compra / Aplicado (las cuatro ordenan solo la vista, por lo guardado) y acciones
  Ver compra y Quitar; chip "Sin aplicar del pago"; "Cerrar en cero"; "Guardar cambios" solo con algo que guardar. Lógica pura en `edicionDeAplicaciones.ts`; lecturas
  en `useDatosDeComprasDelPago.ts` (`GET /api/compras/{id}` por aplicación y la tolerancia de cada punto de venta). `Modal` ganó `subtitulo`; `BotonIcono` ganó `desaplicar`.
- Guardar: un `PUT` por aplicación cambiada, primero las bajas y después las subas, y al final `ajuste-de-redondeo` si se tildó el cierre en cero. Ante el primer fallo se
  corta, se dice qué quedó guardado, qué no (o qué quedó en duda, si el fallo es incierto) y qué no se envió; se relee y se descarta lo escrito.
- Quitar pide confirmación y es inmediato (no entra en el lote de "Guardar cambios"). Pago conciliado o de personal: solo lectura.
- Diferencias con el prototipo (manda el backend): lo pedido de más que el pendiente se absorbe en el propio `PUT`, así que se informa ("Se absorben $ X de más en la
  compra.") sin casilla; la casilla "Cerrar en cero" queda solo para perdonar lo que sobra. La "Fecha" es la del comprobante de compra. A menos de 576 px cada compra
  ocupa dos líneas.
- Evidencia: RED observado (22 de 22 fallando) antes del componente. `tsc -b` limpio, lint sin avisos en los archivos tocados. vitest completo 413 archivos, 12313
  correctas y 2 fallos por carga (`Familia.test.tsx` y `ModalDeNuevaFamilia.test.tsx`, caso de más de 100 artículos), que pasan solos (125). Stack real en local
  (oscuro, claro y 400 px contra el prototipo renderizado): guardar con una baja y una suba, quitar, cerrar en cero (0,05 sobrante) y el sentido inverso (pedir
  10.000 sobre una compra de 9.999,95).
- Observado y sin cambiar: `POST /api/pagos/{id}/ajuste-de-redondeo` no tiene guarda de período conciliado (la web no lo ofrece, el servidor lo aceptaría).
- Límite: "Pendiente de la compra" mientras se escribe es una proyección; al bajar un importe no suma un redondeo previo de la compra que el servidor revertiría.

### S5: judgment-day, ronda 1
- F1: el modal relee el pago al abrir (hasta entonces no se edita ni se quita) y otra vez antes de que "Guardar cambios" envíe algo; si cambiaron aplicaciones, disponible o conciliación no envía nada y muestra lo vigente.
- F2: quitar una compra (con éxito o rechazo) conserva lo escrito en las filas que siguen con el mismo importe guardado, y el cierre en cero solo si el sobrante es el mismo.
- F3: tras un guardado fallido, parcial o frenado por la comprobación, y tras un "Reintentar" exitoso, el foco va explícitamente al cuerpo del diálogo.
- Evidencia: RED observado (15 fallando); `tsc -b` limpio, lint sin avisos en los archivos tocados, vitest completo 413 archivos / 12327 correctas.

### Guarda de conciliación del redondeo de un pago
- Ruta: delegada (un escritor). Sin migración ni cambios web.
- Defecto: `POST /api/pagos/{id}/ajuste-de-redondeo` no rechazaba un pago de un período conciliado, a diferencia de la edición, la baja,
  desaplicar y cambiar el importe de una aplicación. Regla del dueño: los movimientos se corrigen hasta conciliar.
- Ahora responde `409 periodo_conciliado` sin escribir nada, con la guarda compartida (`ExigirPagoNoConciliadoBajoLockAsync`) y el mismo orden
  de locks: marca de conciliación compartida → pago `FOR UPDATE` → fila del proveedor. El 404 sigue primero.
- Evidencia: 4 casos nuevos en `RedondeoDePagosTests` (límite inclusivo de la marca, 404 con la empresa conciliada, orden de locks). Antes del
  cambio fallaban 2 (200 en el pago conciliado y sin espera del lock). Mutaciones (revertidas): sin la guarda fallan el caso conciliado y el
  del lock; con el lock compartido pedido después del lock del pago falla el del orden (`55P03` al pedir la fila).
  Ways.Application.Tests 1911, Ways.Domain.Tests 2954 e integración filtrada 179 correctas (corrida final, con las dos partes).
- `POST /api/pagos/de-compra/{idCompra}` con `cerrarEnCero`: un pago existente conciliado que absorbería el exceso responde `409
  periodo_conciliado` sin escribir nada. La marca compartida es el primer lock (con líneas nuevas ya lo era), así que no hay orden inverso
  contra esa rama.
- Sin guarda a propósito: aplicar un pago existente sin redondearlo (`POST /api/pagos/{id}/aplicaciones` y `/de-compra`), vincular compra y
  `POST /api/compras/{id}/ajuste-de-redondeo` (lado compra): no alteran el movimiento conciliado.
- Evidencia de la segunda parte: 6 casos de `/de-compra` (antes del cambio fallaban 2) y 1 de precedencia sobre la tolerancia. Las pruebas de
  orden de locks observan la espera en `pg_locks`.

## Límites conocidos
- S4: las compras pendientes se leen en una sola página de 200 (tope del servidor).
- PUT de aplicación: reenviar el mismo importe pedido tras una edición que absorbió exceso se trata como un aumento nuevo (compara contra el importe guardado, ya acotado); la web envía el importe aplicado vigente, no el pedido original.
- Tolerancia por pago, resuelta con el PV de la compra donde se evalúa; solo importa si hay overrides distintos por PV.
- `POST /api/pagos/{id}/aplicaciones` sigue estricto (sin tolerancia); `/de-compra` solo absorbe con `cerrarEnCero`.

### S4: judgment-day
- JUDGMENT: APPROVED. Ronda 1 corregida en 15f4e832, ronda 2 en a65ebc5c; el último re-juicio no encontró nada.
- Sospechas de un solo juez, sin corregir: categoría y proveedor quedan editables en un pago con aplicaciones pero sin compra ligada (el servidor lo rechaza al guardar); las marcas vuelven al regresar al mismo proveedor; en la edición el saldo por compra recién se valida en el servidor; "Aplicar a compras" de un pago sin proveedor abre sin lista; el aviso de ajuste compensatorio se muestra aunque solo se aplique; a 400px el total se parte en dos líneas.

### S5: judgment-day
- JUDGMENT: APPROVED. Ronda 1 corregida en de5aff22; el re-juicio no encontró nada.
- Sugerencias de los dos jueces, sin corregir: el aviso de guardado parcial informa el importe pedido y no el guardado; la confirmación de "Quitar" no suma el redondeo que se revierte.
- Pendiente (slice aparte): el cierre en cero del pago no exige período no conciliado en el servidor.

### Guarda de conciliación: judgment-day
- JUDGMENT: APPROVED. Ronda 1 (documentación de la sección 07 y test de orden de locks) corregida en 9f06f0bb junto con el alcance agregado de `/de-compra`; el re-juicio no encontró nada.

### Idempotencia del alta: judgment-day
- JUDGMENT: APPROVED (ronda 1: 4 hallazgos confirmados y corregidos; re-juicio del delta: los 4 resueltos, sin defectos severos).
- Sugerencias de ambos jueces, para aplicar cuando corresponda:
  - Un campo nuevo en la huella debe llevar una etiqueta con su nombre (y la línea o compra), además de agregarse solo si difiere del valor por defecto; sin etiqueta, dos campos opcionales podrían dar la misma huella.
  - Web: tras un 409 `clave_de_idempotencia_reutilizada`, el alta que se haga después de revisar el listado usa una clave nueva.

### Idempotencia del alta administrativa (web)
- Ruta: delegada (un escritor). `paginas/pagos/claveDeAlta.ts` guarda una clave pendiente por tenant, usuario y destino (el proveedor, o ninguno), la misma desde las tres puertas del alta (Pagos, Proveedores y cuenta del proveedor), en memoria y en `sessionStorage`. La empresa no entra en el destino.
- La clave se suelta solo con 201, 200 `repetido` o 409 `clave_de_idempotencia_reutilizada`. Tras cualquier otro rechazo se conserva (permitido: un intento fallido no la toma), así que no hace falta distinguir si hubo un envío anterior sin resultado.
- No se relaja nada de #715: ante un resultado incierto el alta se cierra, se vacía, avisa y relee. Cerrar y reabrir conserva la clave aunque cambie el contenido; "Ya lo revisé" no la cambia.
- Visible: aviso persistente en las tres puertas. Con 200 `repetido`: "No se creó un pago nuevo: ya estaba registrado. Si es otro pago, registralo de nuevo." (sin toast de éxito). Con `clave_de_idempotencia_reutilizada`: "Este pago no se registró: un intento anterior ya se había guardado (puede haberse eliminado). Revisá el listado de pagos." El texto viaja en `ResultadoDelAlta.aviso`.
- Límites: otra pestaña, otro equipo o cerrar la pestaña pierden la clave. Cada pantalla tiene un solo lugar para el aviso: uno nuevo reemplaza al anterior sin revisar. Los pagos de personal siguen sin clave.
- Evidencia: RED observado antes de implementar (5 de 5 de la clave y 10 de 10 del alta). `tsc -b` y `oxlint` de los archivos tocados limpios. vitest completo 418 archivos, 12548 correctas y 2 fallos por carga (`Familia` y `ModalDeNuevaFamilia`, más de 100 artículos), que pasan solos (125); tras el último ajuste, pagos, proveedores y cuenta corriente 613 correctas.
- Mutaciones (revertidas), cada una en rojo: no soltar en éxito, soltar ante un rechazo, soltar ante un resultado desconocido, no soltar o no tratar `reutilizada`, ignorar `repetido`, soltar desde personal, retirar sin comparar, y quitar memoria, lectura, escritura o `try` del almacenamiento.
- Ronda 1 de corrección (F1 clave por destino, F2 alcance por tenant y usuario, F3 aviso de `repetido`, F4 aviso de `reutilizada`, F5 relectura comparada contra la cuenta previa al envío): corregidos. RED observado antes de implementar (18 fallos de 27). Mutaciones (revertidas), 14, cada una en rojo: destino, tenant o usuario fuera de la entrada o del alta; soltar todas las entradas; tratar `repetido` como éxito; aviso genérico para `reutilizada`; quitar el aviso en cada una de las tres pantallas; afirmar el registro ante una relectura fallida; y quitar la relectura en Pagos. `tsc -b` y `oxlint` de los archivos tocados limpios; vitest completo 418 archivos y 12562 correctas.
- Ronda 2 de corrección (los avisos de `repetido` y `reutilizada` seguían a la vista tras un alta posterior que creaba el pago): corregido. `paginas/pagos/avisosDelAlta.ts` (`avisoTrasElAlta`) decide en las tres puertas: un pago creado borra esos dos avisos y conserva los demás, incluido el de resultado incierto; un alta rechazada o cancelada no cambia nada. RED observado antes de implementar (6 de 6 casos de borrado en las pantallas; la prueba unitaria no resolvía el módulo). Mutaciones (revertidas), 9, cada una en rojo: no borrar, borrar todo, quitar cada uno de los dos avisos, ignorar el aviso nuevo, volver al cableado anterior en cada una de las tres pantallas y borrar ante un rechazo en Pagos. `tsc -b` y `oxlint` de los archivos tocados limpios; vitest completo 419 archivos, 12578 correctas y 2 fallos por carga (`Familia` y `ModalDeNuevaFamilia`, más de 100 artículos), que pasan solos (125).

### Idempotencia del alta (web): judgment-day
- JUDGMENT: APPROVED (dos rondas de corrección; re-juicio final sin defectos nuevos).
- Visual (Vite con la API simulada, oscuro, claro y 400 px): a 400 px el texto del aviso tocaba el botón; corregido.
- Sospechas de un solo juez y pendientes, sin cambiar:
  - Los comentarios de `AvisoDePagoIncierto.tsx` y `useAltaDePago.ts` dicen que el aviso queda hasta que se revisa; un alta exitosa también quita los de repetido y clave usada.
  - Pagar desde una fila de compra en la cuenta del proveedor no quita esos dos avisos.
  - Hay un solo lugar para el aviso: uno nuevo reemplaza a uno incierto sin revisar.
  - Si la pantalla se desmonta durante el envío, el aviso de repetido o clave usada no se ve.
  - A 400 px el botón "Nuevo pago" de la cabecera de Pagos queda cortado.
