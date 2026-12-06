# articulos-grilla-rediseno

Objective: redesign the back-office Artículos GRID per the approved prototype (artifact PfyscfqBfpaxS4fzzARXyq, Main.dc.html). Editor modal is OUT of scope and must not change.

Scope: `src/Ways.Web/src/paginas/articulos/GrillaDeArticulos.tsx` (+ test), `Articulos.tsx`, `api/articulos.ts`, `EtiquetasGondola.tsx` consumer, and the paged endpoint `GET /api/articulos/grilla` (+ new export).

## Contract (backend <-> web)
- New query params on `/api/articulos/grilla`: `idFamilia` (int), `sinFamilia` (bool), `stock` (`con` | `sin` | `negativo`). `idFamilia` + `sinFamilia` together -> 400 `filtro_familia_ambiguo`; unknown `stock` -> 400 `filtro_stock_invalido`.
- New `orden` keys: `familia`, `stock` (existing keys kept; `disponibilidad`, `precioDesde/Hasta` stay in the API, the web stops using them).
- New row fields: `idFamilia` (int?), `familia` (string?), `stock` (decimal, total across sucursales, 0 when no rows). Familia soft-deleted or FK dangling == no familia (skill dangling-fk-read-models).
- Stock semantics: sum of `Stock.Cantidad` per article. con > 0, sin == 0 (incl. no rows), negativo < 0.
- Export: `GET /api/articulos/grilla/export?...same filters...&orden&direccion&formato=xlsx`, same policy as grid, row cap via GuardaDeTope, columns = Código, Nombre, Familia, Proveedor, Costo (role-gated), Precio, Stock, Estado.

## Tasks
- [ ] T1 Backend: projection + sort + filter familia/stock, tests (unit + integration), structural guards
- [ ] T2 Backend: grid export endpoint + tests
- [ ] T3 Web: new grid (columns, one-line rows, fixed layout, filters, actions, footer), tests
- [ ] T4 Web: Exportar button, EtiquetasGondola consistency, tests, tsc -b, oxlint
- [ ] T5 judgment-day, PRs (backend, then web stacked), auto-merge, Auto-fix

## Route declaration
T1-T2 delegated writer (2+ non-trivial files, tests); T3-T4 delegated writer (grid + tests rewrite). Parallel: disjoint paths (src/Ways.* backend vs src/Ways.Web).

## Evidence
(commits and check results get appended here)
