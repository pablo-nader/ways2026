# Lista derivada sobre ofertas/combos + piso costo + margen

## Objective
1. Derived price lists apply their % on top of offers and combos instead of defeating them.
   Example: pancho base 3000, derived list -10%, offer 2x5000 → 2 units charge 4500 (today: 5400, offer silently lost).
2. No sale line ever ends below `cost × (1 + margin%)`, margin configurable (default 10%), for any list, offer, combo or manual adjustment.

## Problem (evidence)
- `ServicioDePrecios.PreciosVigentesEnLoteAsync` returns the derived price; `ServicioDeOfertas.Preparar` uses it as `PrecioOriginal`, so `ResolvedorDeOfertas.DescuentoDe` clamps the discount to 0 when the derived price is under the offer unit price.
- `ResolvedorDeCombos.Intentar` charges `combo.Precio` unscaled and skips the combo when the derived total is already lower.
- No cost floor exists anywhere; offline snapshot carries no cost (`fuenteDeArticulos.ts` sets `costoNominal: null`).

## Decisions
- Owner (2026-12-07): the offline POS receives a server-computed minimum unit price per article (never the raw cost, never shown in UI), so the floor holds offline too.
- Semantics (agent default, stated to owner): offers resolve against the BASE list price; derived final = round2(finalBase × (1 + p/100)); the line keeps `PrecioUnitario` = derived list price and the difference goes to `DescuentoUnitario`. Combo charge = APesoEntero(combo.Precio × (1 + p/100)). Offer matching by list (`ofertas_listas`) still uses the line's own list.
- Floor: parameter `margen_minimo_costo_porcentaje` in `parametros` (Caja scope, default 10). Floor applies only when `CostoNominal > 0`. Applied last (after offers, combos, manual adjustment) per line; silently raises the line total, recorded explicitly so totals reconcile.

## Delivery
Strategy: ask-on-risk → stacked-to-main (owner's standing choice). Forecast: T1 ~400 lines, T2 ~700 lines. One PR per task.

## Tasks
- [x] T1 — Derived % over offers and combos (server offers + escalón curves, `ResolvedorDeCombos` + `motorDeCombos.ts` parity). Route: delegated (writer trigger, 2+ non-trivial files).
- [ ] T2 — Cost floor: parameter, server clamp in sale + reliquidación, `precioMinimo` in POS snapshot, web offline mirror. Route: delegated.

## Progress
- 2026-12-07: exploration done (pricing pipeline mapped), owner decision on offline floor recorded, worktree `.claude/worktrees/lista-derivada-y-piso` on `pnader/lista-derivada-y-piso`.

- 2026-12-07 T1 (writer): commits `096eb732` (server: SobreListaDerivada, PreciosDeListaEnLoteAsync, combos con porcentaje) y `aebba133` (web: motorDeCombos + instantaneaOffline). RED observado (6/8 fallaban en ResolucionSobreListaDerivadaTests; paridad TS 2/25; C# por compilación), GREEN después; mutación: Preparar con Monto en vez de MontoBase (7/8 fallan) y cobro de combo sin factor (C# 2 y TS 3 fallan), revertidas. Domain 2963 OK, Application 1920 OK, vitest src/pos 1375 OK, tsc -b OK, oxlint sin hallazgos nuevos. Diseño: las ofertas se resuelven sobre el precio base y `ResolvedorDeOfertas.SobreListaDerivada` lleva el resultado a la lista (el snapshot offline y `coberturaDeOfertas.ts` heredan los valores ya escalados); `ResultadoDeResolucion.PorcentajeDeLista` (JsonIgnore) alimenta a los combos del servidor.

- 2026-12-07 T2 (writer): piso de costo + margen. Commits `a355f5fb` (dominio, parámetro, columna, migración, reliquidación), `84b652e4` (servidor, instantánea) `023597a3` (vista previa online + paridad C#) y `b33c2f60` (web). Modelo de datos: `items_comprobante_venta.ajuste_por_piso numeric(14,2) NOT NULL DEFAULT 0` + CHECK `ck_items_comprobante_venta_ajuste_por_piso_no_negativo (>= 0)`, sin backfill (migración `PisoDeCostoEnItemsDeVenta`, solo AddColumn + AddCheck); parámetro `margen_minimo_costo_porcentaje` (decimal, default 10, caja, >= 0, 400 `margen_minimo_invalido`) sin migración; el encabezado no guarda el piso: `total = subtotal − descuento_total − descuento_manual_total + recargo_manual_total + SUM(items.ajuste_por_piso)`. Diseño: piso unitario = round2(CostoNominal × (1 + m/100)) (solo con costo > 0), piso de línea = ceil(cantidad × piso unitario), aplicado al final en `CalculadorDeTotales` (`LineaParaCalcular.PrecioMinimoUnitario`; `AjustePorPisoCobrado` graba tal cual lo que cobró el dispositivo). Online: `ServicioDeVentas.MaterializarItems` con costo y margen del PV; sin piso en devolución, envío ni líneas sin artículo. Offline: la línea nueva `ajustePorPiso` se graba sin recalcular (sin él, 0; solo con precio offline; nunca en devolución); la instantánea trae `precioMinimo` por artículo (nunca el costo) y `/resolver-con-combos` devuelve `precioMinimoUnitario` (con `idPuntoVenta` opcional) para la vista previa. Reliquidación: `LineaAReliquidar.PrecioMinimoUnitario` (el lector lee costo y margen por PV, 3 consultas constantes). Web: `calcularTotalesDeLinea` con piso (`productoAlPesoHaciaArriba` exacto), payload offline con `ajustePorPiso`, parámetro en `PARAMETROS_CONOCIDOS`.
  Evidencia: RED por compilación (`LineaParaCalcular.PrecioMinimoUnitario`/`ReglaDePisoDeCosto` inexistentes); GREEN: Domain 2992+ OK, Application 1930 OK (incluye guardas estructurales), vitest completo 12573/12573 verdes (417 archivos); `tsc -b` y `oxlint` sin hallazgos nuevos; Domain 3002, Application 1930. Mutación: clamp (`Math.Max(minimo − total, 0)` → `0`) tumba 5/23 en C# y 7/10 en la tabla de paridad TS; techo (`Math.Ceiling` → `Math.Round`) tumba 1 en C# (3 × 2750,10) y 2 en TS; revertidas. Paridad C#/TS: `ParidadDePisoDeCostoConElCalculadorWebTests` y `pos/paridadDePisoDeCosto.test.ts` (10 vectores iguales). Integración: `VentaConPisoDeCostoTests` (9 casos) compila, NO corrida acá (había un testhost ajeno sobre el mismo Docker): queda para CI.
  Límites: remitos/presupuestos (en pausa) y la facturación fiscal directa por líneas no aplican piso; el encabezado/ticket no imprime el piso aparte (subtotal − descuentos ≠ total cuando actúa).
  Seguimiento T2 (encabezado): `comprobantes_venta.ajuste_por_piso_total numeric(14,2) NOT NULL DEFAULT 0` + CHECK `ck_comprobantes_venta_ajuste_por_piso_total_no_negativo (>= 0)`, plegado en la misma migración `PisoDeCostoEnItemsDeVenta` (regenerada; sigue sin backfill). Se llena desde `TotalesCalculados.AjustePorPisoTotal` en `ServicioDeVentas` (plan → fila), se copia al espejo fiscal y viaja en `ComprobanteEmitido`/`PagoACuentaRegistrado` (`AjustePorPisoTotal`, default 0); remitos/presupuestos no lo escriben y la reliquidación no toca el encabezado. Identidad: `subtotal − descuento_total − descuento_manual_total + recargo_manual_total + ajuste_por_piso_total = total` (docs/10 parte 04). Web: `totalesSinPiso` (descuento neto del piso con piso 0 mínimo, sobrante al recargo) en el ticket impreso y `DetalleDeVenta`, sin rótulo nuevo; el comprobante sintético offline suma el piso al total. `ItemEmitido.ajustePorPiso` no se expone (ninguna vista lo necesita). La vista previa del carrito (`Pos.tsx`) no tiene subtotal/descuento, así que no cambia.

## Next step
T1: judgment-day APPROVED (sin CRITICAL; se corrigió igual el centavo de deriva entre ofertas aplicadas y descuento de línea). Integración la cubre CI del PR. Sigue T2.
