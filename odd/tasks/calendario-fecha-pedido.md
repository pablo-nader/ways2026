# calendario-fecha-pedido

## Objetivo
Que el calendario de proveedores siga dando por hecho un pedido cuando su orden de compra cambia de fecha esperada.

## Problema
`CalendarioDePedidos.PedidosDelDia` comparaba `o.FechaEsperada == entrega`: al mover la entrega de una orden creada desde una
sugerencia (feriados, cambios de recorrido), el pedido volvía a aparecer por hacer. La orden no guardaba de qué día de pedido salió.

## Decisión
- Columna nullable `ordenes_compra.fecha_pedido` (`date`): el día de pedido del calendario desde el que se creó la orden.
- Una orden no anulada del proveedor con `fecha_pedido == día` da por hechas todas las entregas de ese proveedor ese día (igual que
  el contador por proveedor). Solo si `fecha_pedido` es NULL se compara por `fecha_esperada`. Gana la orden más vieja; la orden gana
  sobre "sin pedido". La columna de entregas sigue usando `fecha_esperada`.
- POST: acepta `fechaPedido` (2000..2100, si no 400 `fecha_pedido_invalida`); no se valida contra las reglas del proveedor.
- PUT: una `fechaPedido` enviada reemplaza a la guardada; omitida se conserva, salvo que cambie el proveedor (se limpia). No se
  descarta nunca un valor enviado (dto-contract-honesty). No hay forma de limpiarla explícitamente.
- Vista del POS (`ObtenerPedidosDelDiaDePosAsync`): sale de `ObtenerCalendarioAsync`, así que lo hereda sin cambios.
- Respuestas de escritura y detalle devuelven `fechaPedido`.
- `OrdenDelCalendario.FechaEsperada` pasa a nullable (una orden con fecha de pedido puede no tener fecha esperada).

## Tareas
- [x] T1 Dominio, columna, migración, servicio, contrato, doc 05 y tests de backend (commit a997cf1c)
- [x] T2 Web: el calendario manda `fechaPedido` en el estado, la precarga lo valida y la orden nueva lo envía al crear
- [x] Ruta: inline por tareas (cambio acotado); trigger de escritor no aplicó al delegar porque ya era un bounded writer

## Evidencia
- Domain: `CalendarioDePedidos` 45/45; mutación (`pedido == fecha` → `FechaEsperada == entrega`) deja 4 rojos.
- Integración: `CalendarioDePedidosEndpointsTests` 23/23; mutaciones del OR de la semana y del OR del conteo dejan rojos.
- Integración filtrada (Calendario, ProveedoresSinPedido, OrdenesCompra, OrdenesDeCompra, PedidosDelDiaPos, AislamientoDeTenant,
  SuperficieDeAutorizacion): 332/332. `Ways.Application.Tests`: 1988/1988.
- Web: vitest de los 5 archivos tocados verde; `tsc -b` limpio; `oxlint` sin errores.
- Migración `20261211215928_OrdenesDeCompraFechaPedido`: solo DDL, sin backfill (no aplica rls-migration-backfills).
- Tabla existente: sin cambio de scoping, sin índice ni FK nuevos (no aplica db-error-backstops).
