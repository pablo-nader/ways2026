# POS: artículos desactivados y códigos que no existen

## Objective
A deactivated article (`activo = false`) does not exist for counter sales, and the cashier always notices
when a typed or scanned code did not load anything.

## Problem
- `GET /api/articulos?soloVendibles=true` (the search of the register) filters `DisponibleVenta` but not `Activo`.
- `GET /api/articulos/escaneo` answers the same 404 for an unknown code and for a deactivated article.
- The POS shows both as a banner and leaves the code in the input.

## Rule
- `soloVendibles=true` excludes `Activo = false` too (register, budgets, delivery notes, combos and label pickers).
  `incluirNoVendibles=true` (returns) and the listing without the flag are unchanged.
- Scan of a deactivated article: 404 `articulo_dado_de_baja`, with or without `incluirNoVendibles`. An active
  internal-use article stays 404 `no_encontrado`.
- POS: 404 on scan, or offline code missing from the local copy → modal + cleared input. A failed read (500, no
  network without local copy) keeps the banner and the text.
- The modal survives the scanner: printable keys and the Enter that ends them are swallowed, so an inadvertent scan
  cannot dismiss it. A plain Enter, Escape, click close it and focus goes back to the code input.

## Constraints
No schema change. RDD off. Delivery: `single-pr` (~300 lines forecast).

## Tasks
- [x] T1 — Backend: filter + error code, integration tests. Route: delegated (writer trigger).
- [x] T2 — Web: modal in `Pos.tsx`, Vitest. Route: delegated, same writer.
- [ ] T3 — POS release is a separate owner decision (needs `pos-v*` tag).

## Checks
`dotnet build`, unit tests, `npx vitest run` on the touched files, `tsc`, `eslint`. Integration tests: no Docker on
this machine at writing time, they run in CI.

## Evidence
- T1: `dotnet build` 0 errors; `dotnet test tests/Ways.Domain.Tests` 2713 passed. Integration tests (scan of an inactive
  article by code and barcode, inactive + internal use with and without `incluirNoVendibles`, active internal use stays
  `no_encontrado`, another tenant's inactive article stays `no_encontrado`, `soloVendibles` excludes inactive while the
  plain listing and `soloVendibles&incluirNoVendibles` include it) compile but were NOT run: no Docker here, they run in CI.
  Backend mutation evidence is pending CI.
- T2: `npx vitest run src/pos src/paginas/Pos.test.tsx` 41 files / 1863 tests passed; `npx tsc -b --noEmit` clean;
  `npm run lint` no errors (only pre-existing warnings). Mutation proofs (red, then reverted): dropping the scanner-read
  flag fails the burst and "plain Enter after read" tests; dropping `evento.repeat` fails the held-Enter test; ignoring
  space keyup fails the space test; using the raw entry instead of the code fails `3*999`; removing
  `avisoDeCodigo !== null` from `cajaDeEscritorioOcupada` fails the F2/scanner test; changing the 404
  branch fails the five modal tests.
- Judgment Day: APPROVED in round 0 (no severe findings). Info rows: F9 half of a test title was unproven (removed);
  an article removed with "Dar de baja" (soft delete) still answers as a code that does not exist, because its code can
  be reused; an article deactivated after the last sync keeps selling from the local copy until the next one.
