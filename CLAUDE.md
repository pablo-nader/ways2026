# Ways — Project Instructions

ERP/POS rewrite (multi-tenant SaaS). Stack: .NET 10 (`src/Ways.Api|Domain|Infrastructure`) + React 19/Vite/TS (`src/Ways.Web`) + PostgreSQL. Legacy PHP system in `alsina/` (reference only — never modify its logic).

## Authoritative docs

- `docs/01-features-existentes.md` — functional parity contract (audited against the legacy code).
- `docs/09-multi-tenancy.md` — tenancy hierarchy, scoping rules, isolation layers.
- `docs/10-modelo-de-datos.md` — the definitive schema. Every new table must match its scoping category and naming convention (`id_x` PKs, Spanish snake_case plurals). It is an index (principles + a section → file → tables map); the content lives in `docs/10-modelo-de-datos/`, one file per section. Read the index, then only the part that holds the table being touched — never the whole folder. New tables go in the matching part and get a row in the index.

## Database changes

Schema changes (EF Core migrations, DDL, entity model changes) no longer need the owner's
prior approval: that gate belonged to the project's initial stage. Follow `docs/10` for
scoping and naming, keep the model summary in the ODD feature document as evidence, and
ship the migration with its tests (see the `db-error-backstops` and `rls-migration-backfills`
skills).

## Code style

- `.editorconfig` at the repo root is law (C# rules from alborbackend; general/front rules from the albor-3 MFE). Fix violations; never suppress without justification.
- Comments: only when the code cannot express the intent by itself. When a comment is warranted, write it in Spanish (neutral, professional). No narrative, redundant, or changelog comments (S125 enforces no commented-out code).
- Identifiers: C#/TS code in English; database objects follow the Spanish naming convention of doc 10.
- Grids: every data column of every grid in Ways.Web is sortable; the actions column is exempt. Use `EncabezadoOrdenable` (server grids sort via `orden`/`direccion`); new or changed grids ship a test asserting it (see the `grid-columns-sortable` skill).

## Testing policy

- Every feature ships with unit tests at minimum. Domain logic must be testable without a database (see `PoliticaDeRoles` as the reference pattern).
- Add integration tests for API endpoints and e2e tests for critical user flows whenever feasible.
- A task is not done until its tests pass.

## Skills (self-improving)

- Project skills live in `.claude/skills/` and are created on demand — when a real pattern emerges, not speculatively.
- When an agent detects a recurring mistake or repeated correction (same feedback twice or more), it must create or update the relevant skill so it does not happen again, then run `gentle-ai skill-registry refresh`.

## PR validation gate (solo-dev review protocol, MANDATORY)

The project owner works alone: no human reviews PRs. Every PR must therefore pass an
adversarial automated review before it is sent:

1. After generating the commits for a PR slice, run the **judgment-day** protocol
   (`judgment-day` skill): two independent blind review agents judge the diff, verdicts
   are compared, confirmed issues are fixed, and the fix delta is re-judged. The budget is
   the skill's: at most two fix rounds and two scoped re-judgments, never reset or extended.
   A re-judgment sees only the frozen findings plus the fix delta, not the whole diff again.
2. Create the PR (per `branch-pr` skill) only on `JUDGMENT: APPROVED`. If any confirmed
   issue remains after round two, the verdict is `ESCALATED`: stop, do not open the PR, and
   report the remaining findings to the owner for a decision.
3. Every finished stage or slice that reached `APPROVED` ships as a PR automatically, without asking: open it, enable
   auto-merge (main requires green CI) and enable the desktop app's Auto-fix monitor so CI
   failures are resolved without the owner's intervention. Then continue with the next slice.
4. Review findings that reveal a recurring mistake must feed the skills loop (see Skills
   section): update or create the skill so the next slice doesn't repeat it.

## Agent orchestration

- Parallelize delegated work whenever tasks are independent.
- Choose the lowest-cost model acceptable for each task: haiku for mechanical work, sonnet for standard implementation/exploration, opus only for genuinely hard architecture or design decisions.
