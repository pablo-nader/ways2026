# Un día de pedido con varias entregas

## Objective
A supplier that visits one day (e.g. Wednesday) can take orders for more than one delivery day (Thursday and/or Friday).

## Problem
`proveedores_dias_pedido` allows at most one live row per (proveedor, dia_pedido): domain (`ReglaDePedidos`), unique index `ux_proveedores_dias_pedido_proveedor_dia`, service diff (`ReemplazarDiasAsync` keyed by `DiaPedido`) and the web editor all reject a repeated order day.

## Decisions
- Uniqueness moves to the pair (proveedor, dia_pedido, dia_entrega). Repeated pair -> `dia_pedido_repetido` keeps its code, message becomes "Un pedido y entrega no puede figurar dos veces." (pair wording).
- Owner decision (2026-12-07): the calendar shows one card per delivery, each with its own OC. The "pedidos por hacer hoy" count treats a (proveedor, order day) as done when at least one of its deliveries already has an OC.
- Recurring orders and OC prefill are independent of these rules (no change).

## Data model summary
- `proveedores_dias_pedido`: drop `ux_proveedores_dias_pedido_proveedor_dia (id_proveedor, id_tenant, dia_pedido) WHERE deleted_at IS NULL`, create `ux_proveedores_dias_pedido_proveedor_dia_entrega (id_proveedor, id_tenant, dia_pedido, dia_entrega) WHERE deleted_at IS NULL`. No backfill (existing data already satisfies the wider index).

## Tasks
- [x] T1 Backend: domain rule, service diff by pair, index migration, error mapping, calendar order + pending count, docs/10. Route: delegated (2+ non-trivial files).
- [x] T2 Web: editor validation + add-row default, calendar keys, tests. Route: delegated (same writer).
- [x] T1+T2 committed in 69558410.
- [x] T2b "Se compra personalmente": supplier flag `se_compra_personalmente` (proveedores, bool, default false). Owner decision (2026-12-07): the user loads purchase days (or any day) with no separate delivery; goods arrive the same day (dia_entrega = dia_pedido, demora 0). Calendar shows it that day as a purchase to make. Route: delegated (2+ non-trivial files).
- [ ] T3 judgment-day -> PR with auto-merge + Auto-fix.

## Checks
- dotnet build; Domain/Application unit tests; integration tests for proveedores pedidos, calendario, manejador de errores, migración; structural guard tests.
- Ways.Web: vitest (proveedores, calendario), `tsc -b`, oxlint.

## Progress
- Exploration done (2026-12-07).
- T1/T2 implemented in the working tree (2026-12-07), no commit yet. Migration `ProveedoresDiasPedidoVariasEntregas`.
- Observed: `dotnet build` 0 errors; Domain tests 2958 passed (RED observed first on the repeated-day rule); Application tests 1936 passed (includes structural guards); web vitest (proveedores, calendario, PedidosYEntregas, proveedorFormulario) 243 passed, `tsc -b` clean, `oxlint` warnings only.
- Count rule lives in `CalendarioDePedidos.ContarProveedoresConPedidoPorHacer` (domain, unit-tested); integration test covers two deliveries with and without an OC.
- Observed: integration subset (Proveedores|Calendario|ManejadorDeErrores|Migracion) 470 passed, 0 failed.

## T2b detail
- Model summary: `proveedores.se_compra_personalmente boolean NOT NULL DEFAULT false` (migration `ProveedoresSeCompraPersonalmente`, no backfill, no new constraint). docs/10 part 02 updated.
- Rule: `ReglaDePedidos.Validar(..., seCompraPersonalmente)` rejects a delivery day different from the order day or a non-zero delay with cualquier dia as 400 `entrega_en_compra_personal`; an omitted delay with the flag defaults to 0.
- Calendar: `PedidoDelCalendario` and `ProveedorDeCualquierDia` carry `seCompraPersonalmente`; web chips and panel say "compra".
- Observed T2b: `dotnet build` 0 errors; Domain tests 2966 passed; Application tests 1941 passed; integration subset (Proveedor|Calendario|ManejadorDeErrores|Migracion) 802 passed, 0 failed (32 min); web vitest (proveedores, calendario, PedidosYEntregas, proveedorFormulario) 260 passed, `tsc -b` clean, `oxlint` 0 errors (25 warnings, none new).
