# Rediseño del editor de artículos (alta y edición)

## Objective
Replace the back-office article editor with the approved prototype: one single Guardar, tabs
(General / Precios / Códigos / Ofertas / Familia), familia-first alta, no explanatory legends.

Spec: https://claude.ai/artifact/PfyscfqBfpaxS4fzzARXyq (`project/Editor.dc.html`, `Alta.dc.html`).

## Owner decisions (fixed)
- ONE Guardar for everything (no instant per-section saves). Image upload may run right after the save.
- Alta starts with a Familia step; familias are never proposed (list only after >= 2 letters, only matches).
- Familia drives the 16 shared fields + fixed-list prices (locked, "De la familia" link icon); with
  "desglosa costo" the 5 composition fields stay editable.
- Member edit: one "Cambio en la familia" question (Toda la familia / Solo este / Cancelar).
- All Disponibilidad lives in General. Costo lives in Precios (Por, Sin IVA, IVA, Con IVA, Imp. Int.,
  Descuento (%), Final). Price suggestion always shown and ALWAYS rounded UP to the empresa multiple.
- No explanatory legends. Grid Duplicar stays disabled. Grid is out of scope (#676/#678).

## Delivery strategy
stacked-to-main, three slices. Forecast ~2.5k authored lines (backend ~700, web ~1.8k).

## Tasks
- [ ] S1-T1 — `SugeridorDePrecio` rounds UP (ceiling) + tests. Route: delegated writer.
- [ ] S1-T2 — Atomic save: one transaction for General + costo + precios (incl. programados /
      cancelar programado) + códigos de barra + códigos de proveedor + disponibilidad; alta and
      edición; alcance Familia/SoloEste; NombreFamiliaNueva; integration + structural tests.
- [ ] S2-T1 — Web: tabs shell, footer, dirty dots, discard guard, single-save client, Familia step (alta).
- [ ] S2-T2 — Web: General / Códigos tabs, shared-field locking, alta rápida.
- [ ] S3-T1 — Web: Precios tab (costo order, sugerencia, lista table, programar, historial inline).
- [ ] S3-T2 — Web: edición header, Ofertas/Combos tab (combo prefill entry), Familia tab, alcance question.

## Acceptance
- A single request persists everything atomically; any failure leaves nothing written.
- Suggestion = ceil to multiple of `redondeo_sugerencia_precio` everywhere it is shown.
- Web: no per-section instant saves remain; Guardar disabled without changes; orange dot per dirty tab.
- Structural guards, `tsc -b`, oxlint, unit + integration tests green.

## Progress / evidence
(updated per task)
