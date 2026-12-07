# Idempotencia del pago de personal

## Objetivo
Que repetir un pago de personal cuya respuesta se perdió no pague dos veces al empleado.

## Problema
`POST /api/personal/{id}/pagos` y `POST /api/pos/personal/{id}/pagos` no tienen clave de idempotencia: cada envío escribe un
asiento, el pago de sueldos y el descuento de cuenta corriente. El alta administrativa de pagos ya la tiene (ver
`odd/tasks/pagos-rediseno.md`).

## Alcance
- Clave opcional `claveDeIdempotencia` en las dos rutas. Sin clave el comportamiento no cambia (main se despliega solo y las
  cajas instaladas tardarán en mandarla).
- La web y la app de escritorio quedan para un slice posterior.

## Decisiones
- La clave vive en `movimientos_personal`: el asiento `pago` es lo único que se escribe exactamente una vez por pedido (el pago de
  sueldos no existe en un pago de solo descuento). Columnas `clave_de_idempotencia` y `huella_de_solicitud` nullable, índice
  único `ux_movimientos_personal_clave (id_tenant, clave_de_idempotencia)`. Sin backfill.
- Las dos rutas comparten el espacio de claves (un solo índice) y la ruta entra en la huella: usar en una ruta la clave de la
  otra es 409, nunca un reintento. El espacio es independiente del de `pagos` (alta administrativa).
- El 404 del personal y los 403 de cada ruta se deciden antes de buscar la clave.
- Pago anulado, o reasignado a otro empleado: 409 `clave_de_idempotencia_reutilizada`.

## Tareas

### Backend
- [x] B1: tests en rojo (integración y huella).
- [x] B2: modelo, migración, servicio, endpoints, respaldo 23505.
- [x] B3: doc 10, verificación, mutaciones y commit.

### Web (slice posterior)
- [x] W1: un GUID por alta en el pago de personal del back office (cuenta del empleado y pantalla Pagos con empleado elegido).
- [x] W2: un GUID por alta en el pago de personal del POS.
- [x] W3: avisos de `repetido: true` y de 409 `clave_de_idempotencia_reutilizada`.

## Verificaciones
- `dotnet test tests/Ways.Application.Tests`
- `dotnet test tests/Ways.Domain.Tests`
- `dotnet test tests/Ways.IntegrationTests` filtrado: clases de pago de personal, `PagoDePersonalIdempotenciaTests`,
  `PagosIdempotenciaTests`, `SuperficieDeAutorizacion`, `AislamientoDeTenant` y `ManejadorDeErrores`.

## Evidencia
- Ruta: delegada (un escritor).
- RED antes de implementar: 32 de 36 casos de `PagoDePersonalIdempotenciaTests` fallando; `HuellaDePagoDePersonalTests` no
  compilaba (sin la clase ni el campo).
- Ways.Application.Tests 1952 y Ways.Domain.Tests 2954 correctas; integración filtrada (las clases que tocan el personal y sus
  pagos, `PagosIdempotenciaTests`, `SuperficieDeAutorizacion`, `AislamientoDeTenant` y `ManejadorDeErrores`) 577 correctas.
- Mutaciones (revertidas), casos que fallan en cada una: sin la búsqueda previa 2; sin atrapar `ErrorDominio` 3; sin atrapar
  23505 4; sin el chequeo de anulado 2; sin comparar la huella 4; sin el chequeo de reasignado 1; índice no único 8; sin la rama
  de `ManejadorDeErrores` 2; ruta fuera de la huella 2 de integración y 1 unitario; cada campo y subcampo fuera de la huella,
  su caso y el valor literal.
- `PagoDePersonalDelPosTests` pasa a esperar `repetido` en el recibo.
- Judgment-day, ronda de corrección 1 (un hallazgo): un `ErrorDominio` de los chequeos previos a la transacción (turno, medio)
  salía sin volver a buscar la clave. La preparación pasa a estar dentro del `try` que la relee. La re-judgment queda pendiente.
  - RED sobre el código anterior: 5 casos nuevos fallando de 41; con la corrección, 41 correctas.
  - Ways.Application.Tests 1952 correctas; integración filtrada (`PagoDePersonal`, `CuentaDePersonal`, `PagosIdempotenciaTests`)
    186 correctas.
  - Mutaciones (revertidas): preparación fuera del `try`, 5 casos; sin la búsqueda previa, 1 (`periodo_conciliado` de
    `ElReintentoRespondeAunqueElEstadoActualYaRechazariaLaSolicitud`, que ahora exige cero transacciones: la búsqueda posterior
    responde lo mismo, así que ese conteo es lo que la distingue). Reemplaza el "sin la búsqueda previa 2" de arriba.
- Límite: el alta administrativa (`ServicioDePagos`) sigue sin releer la clave tras un rechazo previo a su transacción; queda
  fuera de este slice.

## Contrato para la web
- Pedido (las dos rutas): `claveDeIdempotencia?: string` (GUID).
- Respuesta de `/api/personal/{id}/pagos`: el movimiento de siempre más `repetido: boolean`.
- Respuesta de `/api/pos/personal/{id}/pagos`: `idMovimiento`, `fecha`, `importe`, `repetido`.
- 201 con `repetido: false` al crear; 200 con `repetido: true` al repetir; 400 `clave_de_idempotencia_invalida`; 409
  `clave_de_idempotencia_reutilizada`.
- La clave se reenvía mientras el resultado sea desconocido, aunque cambie el contenido; tras un 409 de clave reutilizada hay
  que mandar al usuario a revisar la cuenta del empleado antes de usar una nueva.

## Judgment-day del backend
- JUDGMENT: APPROVED (ronda 1: un hallazgo confirmado y corregido; re-juicio sin hallazgos).
- Sospechas de un solo juez, sin cambiar:
  - Doc 10 y el resumen del endpoint del POS dicen que la clave de una ruta da 409 en la otra; si los permisos de la ruta rechazan antes, responde 403.
  - La guarda de campos de la huella no recorre `LineaDeSolicitudDePago`.

## Web
- Ruta: delegada (un escritor). Puertas cubiertas: `CuentaDePersonal` (Registrar pago) y `Pagos` con empleado (`useAltaDePago`)
  sobre `/api/personal/{id}/pagos`; `PagosDelTurno` (POS web y escritorio) sobre `/api/pos/personal/{id}/pagos`. Asignar un
  empleado al editar un sueldo es un `PUT`, no un alta, y no lleva clave.
- `paginas/pagos/claveDeAlta.ts`: una clave por tenant, usuario y destino (proveedor, o empleado por ruta); `enviarConClave`
  la suelta solo con 201, 200 `repetido` o 409 `clave_de_idempotencia_reutilizada`.
- Visible: con `repetido` y con la clave ya usada no hay toast de éxito; queda un aviso con "Ya lo revisé" (en el POS y en
  la cuenta del empleado el formulario o la modal se vacían y cierran). Un pago posterior creado los quita; el de resultado
  incierto queda. En el POS, `repetido` abre el cajón y la clave ya usada no.
- Sin `crypto.randomUUID` se usa el respaldo con `Math.random`; sin `sessionStorage` la clave queda en memoria. Sin conexión
  el pago a un empleado sigue deshabilitado en el POS.
- Límites: cerrar la pestaña o la app de escritorio pierde la clave pendiente (también recargar, sin `sessionStorage`); cada
  ruta tiene su clave, así que un resultado desconocido en el POS no protege un reintento desde el back office; el cajero no
  puede abrir la cuenta del empleado que menciona el aviso. Sin verificación visual en navegador ni release del escritorio.
- Evidencia: RED observado antes de implementar (28 casos fallando de 286 en los cinco archivos de prueba). `tsc -b` limpio y
  `oxlint` de los archivos tocados sin avisos. vitest completo: 419 archivos, 12617 correctas y 1 fallo por carga
  (`ModalDeNuevaFamilia`, más de 100 artículos), que pasa solo (56 correctas).
- Mutaciones (revertidas), 23, cada una en rojo: ruta fuera de la entrada; entrada del empleado igual a la del proveedor; no
  soltar en éxito; soltar ante cualquier fallo; no tratar el 409; ignorar `repetido`; no borrar el aviso de clave usada del
  personal; usar el texto del proveedor; en cada una de las tres puertas, no enviar la clave o guardarla en otra entrada;
  tratar `repetido` como éxito; no borrar o borrar de más los avisos; y abrir o no abrir el cajón del POS donde no corresponde.


## Judgment-day de la web, ronda 1 (pendiente de decisión)
- Crítico confirmado por ambos jueces: en el POS la clave pendiente no vence ni se liga al turno. Un pago igual en un turno posterior recibe `repetido` con el movimiento viejo, se abre el cajón y no se registra nada en el turno actual.
- Advertencias confirmadas: el aviso de clave usada no sirve en el POS (el cajero no puede abrir la cuenta del empleado y omite que los datos pueden diferir); ante resultado desconocido el POS dice "No se pudo registrar el pago"; el cambio de cajero pierde la protección y no figura en los límites.
- Sin corregir hasta que el dueño decida el comportamiento del cajón.
