---
name: grid-columns-sortable
description: "Trigger: new or modified grid/table in Ways.Web (a <table> with a <thead>, PaginaCatalogo columns, a report grid), adding or removing a column, delegating a grid screen to a writer agent. Every data column of every grid is sortable; only the actions column is exempt. The slice ships a test asserting it."
license: Apache-2.0
metadata:
  author: ways-project
  version: "1.0"
---

## Activation Contract

Owner rule (2026-12-05): **every data column of every grid in `Ways.Web` is sortable; the actions column is exempt.**
Load whenever a grid is created, a column is added, renamed or removed, or a grid brief is written for an agent.

## Hard Rules

1. **Headers use `EncabezadoOrdenable`** (`src/componentes/grilla`), never a bare `<th>`, for every column that shows data.
   The actions column ("Acciones", row buttons only) keeps a plain `<th scope="col">`. A column that mixes data and buttons is a
   data column and sorts.
2. **Client-side grids** (the whole set is in memory): `useOrdenamiento(filas, columnas)` with one accessor per column.
   **Small tables inside modals fed by a fully loaded list are grids too** (for example the pagos table of "Ver pagos"): they
   sort client-side with `useOrdenamiento`, never with a bare `<th>`. Server sorting is only for paged listings.
3. **Server-paginated grids** (the page is a slice): sorting must happen on the server, or the order would only cover the
   visible page. The screen keeps `orden` state (`OrdenDeServidor<Columna>`), sends `orden` + `direccion` through
   `agregarOrdenAlQuery` (`api/reportes.ts`), resets to page 1 on a change, and the endpoint maps each key to a real
   `ORDER BY` with a stable tie-break (id). The allowed keys are a `COLUMNAS_ORDENABLES_DE_X` const in `api/`, the same one the
   endpoint validates (see `COLUMNAS_ORDENABLES_DE_COMPRAS` and `siguienteOrdenDeCompras`).
4. **Derived columns sort by what they show**, not by a raw field that orders differently (a status label, a computed pending
   amount): the server expression or the client accessor mirrors the displayed value.
5. A new column on an existing server grid adds its key to the endpoint, to the `COLUMNAS_ORDENABLES_DE_X` const and to the
   pinned test, in the same PR.

## Test (mandatory, ships with the grid)

A component test renders the grid with rows and asserts that **every `columnheader` except the actions one has a button**
(it is sortable) and that activating one sets `aria-sort`; for server grids also that the request carries `orden` and
`direccion`. Pin the key list so a column added without sorting fails:

```tsx
const encabezados = screen.getAllByRole('columnheader').filter((th) => th.textContent !== 'Acciones')
for (const th of encabezados) expect(within(th).getByRole('button')).toBeInTheDocument()
```

## Decision Gates

| Situation | Action |
|---|---|
| Header with only icon buttons below it | Actions column: plain `<th>`, exempt |
| Column renders chips, badges, dates | Data column: sortable, by the underlying value |
| Server grid, endpoint lacks `orden` | Add it (and its test) before shipping the grid |
| Pre-existing grid not touched by the slice | Out of scope; do not widen the slice, record it as a follow-up |

## Output Contract

The PR shows `EncabezadoOrdenable` on each data header, the sorting wiring (client hook or server `orden`/`direccion`), and
the test above passing.
