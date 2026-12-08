# Calendario: marcar "Sin pedido"

## Objective
On the supplier calendar ("Pedidos y entregas"), mark a supplier's day as "Sin pedido" so it stops counting as pending that day.

## Owner decisions (2026-12-07)
- Undoable ("Desmarcar"); store who and when marked it (shown as tooltip "Marcado por <usuario>, d/m hh:mm").
- One mark per supplier per day: covers all that supplier's cards that day (several deliveries) and also "Compra" (se compra personalmente) suppliers.
- An OC for that day wins over the mark (card shows the OC, state "Hecho").
- Approved prototype: https://claude.ai/artifact/BLYZjebeeZhmsf6GvzEaCa ("Sin pedido" button on the supplier row, cards muted/dashed with "Desmarcar").

## Base
Stacked on `pnader/pedido-varias-entregas` (db39ff78).

## Tasks
- [ ] T1 Backend: table + migration, domain rule, mark/unmark endpoints, calendar projection + pending count. Route: delegated.
- [ ] T2 Web: calendar actions/states per prototype + tests. Route: delegated (same writer).
- [ ] T3 judgment-day -> stacked PR with auto-merge + Auto-fix.

## Progress

### T1/T2 status (writer pass 2, 2026-12-07)
Owner decision applied: the mark is per PUNTO DE VENTA.

Model summary: `proveedores_dias_sin_pedido` (id_proveedor_dia_sin_pedido PK, id_tenant, id_proveedor, id_punto_venta, fecha date,
id_usuario, created_at/updated_at/deleted_at). FKs: (id_proveedor,id_tenant)->proveedores, (id_punto_venta,id_tenant)->puntos_venta,
id_tenant->tenants, id_usuario->usuarios (all Restrict). Unique
`ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha` (id_proveedor,id_tenant,id_punto_venta,fecha) WHERE deleted_at IS NULL
-> 23505 mapped to 409 `sin_pedido_repetido`. RLS via `HabilitarRlsDeTenant`. Migration `20261207235849_ProveedoresDiasSinPedido`.
Calendar / count with idPuntoVenta use only that PV's marks; without it marks of any PV count, mirroring how orders are filtered.

- [x] T1 backend (domain rule, table+migration, service, endpoints, projection, count, proveedor baja)
- [x] T2 web (client, helpers, panel/chips, .ws-cal-sin-pedido class)

Verification (observed): Domain 2972 pass; Application 1941 pass; integration filter (Calendario|SinPedido|Migracion|Rls|ManejadorDeErrores|
SuperficieDeAutorizacion|AislamientoDeTenant|RutasDeLaSpa) 599 pass; Vitest 73 pass; tsc -b clean; oxlint 0 errors.
Mutation evidence: removing `SinPedido is null` from the count, or the conOrden guard, turns the domain tests red; removing the PV filter of
the marks turns `LaMarcaDeUnPuntoDeVentaNoOcultaElPedidoPendienteEnOtro` red; disabling the 23505 catch turns
`SiOtraMarcaGanaLaCarreraEnElInsertElServicioDevuelveLaSuyaSinErrorNiFilaDuplicada` red (DbUpdateException).
Next: T3 judgment-day -> stacked PR.
