# Base articles, presentations, units and automatic article names

## Objective

Implement the owner-approved prototype (2026-12-13): base articles, presentations,
units of measure and automatically composed article names.
Prototype: `https://claude.ai/artifact/DqSWC3N83QeNzhXLisiGLb` (`Main`, `Base`, `Presentaciones`).

## Scope

In: article entity/service/DTOs, new catalogs, base articles, automatic names, article
General tab, base-article and presentation grids, menu.
Out (session `articulos-compuestos`): recipes, stock on sale, cost, `PestanaPrecios`,
composition tab. No POS release or tags.

## Model

| Table | Scoping | Columns |
|---|---|---|
| `productos`, `variantes` | catalog (`id_empresa NULL`) | `CatalogoSimple` |
| `presentaciones` | catalog | + `abreviatura` NULL |
| `unidades_medida` | catalog | + `abreviatura` NOT NULL |
| `articulos_base` | tenant-wide | `id_producto`, `id_marca`, `id_variante` (all NULL, at least one) |
| `articulos` (new columns) | tenant-wide | `id_articulo_base`, `id_producto`, `id_variante`, `id_presentacion`, `tamano numeric(12,3)`, `id_unidad_medida`, `nombre_personalizado NOT NULL DEFAULT true` |

Decisions:

- The base is the source of truth for product, brand and variant. Articles with a base keep
  a server-maintained copy so existing brand readers (reports, offers, grids) are untouched.
  Only the article service and the base service write it.
- Existing articles become personalized through the column default: no data backfill, no
  name changes.
- One base per (product, brand, variant): unique index with NULLS NOT DISTINCT.
- All new article columns are own fields, not family-shared.
- Request contract: `Caracteristicas` nested object; absent on edit keeps what is stored.
  With an automatic name the request sends no name. With a base, product/brand/variant must
  be empty or equal to the base's.
- Name: product, brand, variant, presentation abbreviation, size + unit abbreviation,
  omitting empty parts. Unit abbreviation `un` renders as `x12`. Decimal comma.
- Composed name over 150 characters or empty is rejected.
- Renames and article writes that compose names are serialized with a per-tenant advisory
  lock taken first (shared for article writes, exclusive for renames).
- Removing an article from a base is applied when the base modal is saved.

## Tasks

- [x] T1 Domain name rule and tests (delegated: writer)
- [x] T2 Catalogs, base articles, migration, RLS, backstops, docs/10 (delegated: writer)
- [x] T3 Article contract, service, name propagation, integration tests (delegated: writer)
- [x] T4 Judgment-day, PR backend, auto-merge, Auto-fix
- [x] T5 Web: article General tab and quick creates, both article forms (delegated: writer)
- [x] T6 Web: base articles, presentations, catalog screens, menu, SPA routes
- [x] T7 Visual check against the prototype on `articulos-base.localhost`
- [x] T8 Judgment-day, PR web

## Delivery

Stacked PRs to main: backend (T1–T4), then web (T5–T8). Fetch before opening and before
merging the migration PR; if `articulos-compuestos` merged a migration first, drop ours,
integrate `origin/main` and regenerate.

## Evidence

- T1-T3: commits 77f15916, cfd4d0ef, a67f45ec, 2c0cf01a. Domain 3108/3108 and
  Application 2013/2013 passed; new integration classes 64/64; broad integration filter
  1673/1679, the 6 failing family lock-order tests fixed (their classes 118/118). Full
  integration suite left to CI. Route: delegated writer (2+ non-trivial files).
- T4: judgment-day round 1 APPROVED (no severe finding from either judge).
- T5-T6: commits b7713b10, 21475046. On the final tree: `npx vitest run` 434 files,
  12961/12961 passed; `api/bajas` (test added afterwards) 30/30; `npx tsc -b` clean;
  `npx oxlint` exit 0, no warning in the new files; `RutasDeLaSpaTests` 45/45. Not visually
  checked (T7). Route: delegated writer.
- T5-T6 review fixes: full `npx vitest run` 12981/12983, the 2 failures being 5 s timeouts
  under load in the family >100 items tests (both files 125/125 alone); `npx tsc -b` and
  `npx oxlint` exit 0.

Follow-ups (info findings):

- A full-save client that sends no `Caracteristicas` with a stale automatic name turns the
  article personalized. The web (T5) must always send `Caracteristicas`, with no name for
  automatic articles.
- Catalog edits recompose even when name/abbreviation did not change.
- The two new CHECK backstop mappings have no direct test.
- Units of measure are not seeded.

Web close:

- T4: PR #742 merged with green CI.
- T7: screenshots on a throwaway local database compared with the prototype. The full-width
  base selector fix came after the screenshots and was checked by class only.
- T8: judgment-day APPROVED; no severe findings. Warnings fixed in two rounds and re-judged.
