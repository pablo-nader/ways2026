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

## Next step
T1: judgment-day APPROVED (sin CRITICAL; se corrigió igual el centavo de deriva entre ofertas aplicadas y descuento de línea). Integración la cubre CI del PR. Sigue T2.
