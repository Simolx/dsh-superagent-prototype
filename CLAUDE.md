# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Run with pnpm (the pinned package manager is in `package.json`; Node `^24.22.3 || >=26.13.1`).

```sh
pnpm install
pnpm check                 # typecheck + test + build: the full gate
pnpm typecheck             # tsc --noEmit
pnpm test                  # vitest run, all tests
pnpm test tests/policy.spec.ts        # one test file
pnpm test tests/policy.spec.ts -t 'gate'   # one test by name
pnpm build                 # tsdown, writes lib/
```

There is no lint script. `lib/` is generated and gitignored; `pnpm check` is the expected pre-commit verification.

To exercise the running service (needs an installed DSH profile, see `docs/006-deployment.md`):

```sh
scripts/dsh-superagent start|stop|restart|status [--profile superagent] [--url ...]
```

`status` exits 0 normally, 1 when down/broken, 2 when a component (Source, Policy sync) is unhealthy, 3 when it waits for setup. Install flow: `pnpm install && pnpm build`, create a profile with `dsh superagent --from-default-profile web`, then `dsh plugin --profile superagent add "link:$PWD"`.

## What this repository is

A DSH (DeepSeek Harness) bundle: a proactive agent for one GitHub or GitCode repository (optionally Feishu). A Source turns external events into Triggers; Eval (a deterministic gate plus a model assessment) decides whether they authorize work; an accepted Trigger becomes a Ticket with a Mandate; an Assignment hands the Ticket to an Executor that runs a DSH Session in its own directory and reports back through the Source's Channel. A React panel shows what needs a person.

The concepts and their exact rules are in `docs/001-domain.md`; the implementation map is `docs/007-architecture.md` (module and test tables). The numbered docs are meant to be read in order, and the tests enforce that ordering.

## Architecture

Three plugin entries are built by `tsdown.config.ts`:

- `src/index.ts` — the main bundle plugin: `apply()` builds a `Runtime` and exposes the `orchestrator` service to Source plugins.
- `src/sources/github.ts`, `src/sources/feishu.ts` — Source plugins, exported as `./github-watch` and `./feishu-watch`.
- `src/client/index.tsx` — the browser panel, bundled separately as CommonJS wrapped in `window.__ModuleLoader__.load({...})` (CJS-on-browser is why the second tsdown config exists).

`cordis.patch.yml` inserts the three plugins (Feishu disabled by default) and defines the two agent presets Executor Sessions run under (`dsh-superagent-worker`, `dsh-superagent-router`). Tests read it, so preset changes must keep `tests/bundle-patch.spec.ts` passing.

Layers and their import rules (enforced by review and partly by tests):

| Path | Role |
| --- | --- |
| `src/core` | Pure domain: Engine and its parts (`intake`, `evals`, `tickets`, `assignments`, `replies`), ports, model types. No I/O and no imports from outside `src/core` (except Node hashing). |
| `src/app` | Composition and glue: `Runtime` (composition root), Store, Effects, Outbox, Passes, Settings, Prompts, Sessions, views, HTTP routes, Session tools. |
| `src/sources` | Source kinds, their Channels/readers/triggers, the registry. Must not import from `src/app`; they see only `SourceContext`. |
| `src/executor` | `DshExecutor`: turns an Assignment into a worker DSH Session and its directory. |
| `src/infra` | CLI transport (`Commands`), agent process environment, paths, health board, text. |
| `src/client` | React panel. Imports only types from the host side, plus plain values from `src/admission.ts`, `src/limits.ts`, `src/setup.ts`, `src/navigation.ts`, `src/sources/host.ts`, `src/core/errors.ts`, `src/core/reasons.ts`, and the filter lists in `src/app/api.ts`. |
| top-level `src/*.ts` | Shared contracts: `policy.ts` (Policy schemas, gate, Mandate revalidation), `admission.ts`, `limits.ts`, `kv.ts` (every `kv` key/owner), `deployment.ts`, `setup.ts`, `navigation.ts`. |

Dependency style: each class receives a narrow host interface (`Pick` types: `ExecutorHost`, `AssessorHost`, `SourceHost`, `HttpHost`, …), never the whole Runtime. Requests are imperative (`stopTicket`); recorded facts are past tense (`assignmentStarted`). User-caused refusals are `UserError` codes in `src/core/errors.ts`.

State ownership is single-writer: Engine writes Triggers/Threads/Decisions/Tickets/Assignments; Sources write their own read positions and Thread `meta`; Settings writes settings; Effects writes effect rows; the Outbox owns receipts. Persistence is one SQLite database at `<stateDir>/orchestrator.sqlite`, schema 11 with a one-step migration in `src/app/migration.ts`; all KV keys are declared in `src/kv.ts` and tested there.

## Repository conventions the tests enforce

These are not style preferences — `pnpm test` fails if they are broken:

- Every file under `src/` is listed in the **Modules** table of `docs/007-architecture.md`, and every `tests/*.spec.ts(x)` in its **Tests** table. Add a file, update the table (`tests/docs.spec.ts`).
- Numbered docs may link only to earlier-numbered docs, and every local link must resolve.
- Every `class` in `src` has a JSDoc block immediately before it (`tests/class-docs.spec.ts`).
- Panel copy exists in both `locale/en.json` and `locale/zh.json` via `src/client/locales.ts` (`tests/locales.spec.ts`).
- Prompt text lives in `prompts/` and is assembled by `src/app/skill-files.ts`; line-per-sentence files are joined into paragraphs. `tests/cards.spec.ts` asserts the rules the built-in text must state, and `tests/model-surface.spec.ts` checks everything models read within a size budget.
- Imports use explicit `.ts`/`.tsx` extensions (tsconfig `allowImportingTsExtensions`), ESM, `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`, types imported with `import type`.

Source code is written without semicolons, with single quotes and compact one-line guard clauses; follow the surrounding file.

## Tests

Vitest, no globals; tests import `describe`/`it`/`expect` explicitly from `vitest`. Panel tests opt into jsdom with a `// @vitest-environment jsdom` first line and use helpers from `tests/fixtures/panel.tsx` plus a route-based fake API in `tests/fixtures/panel-server.ts`. Domain tests run on `MemoryRepositories` (`src/core/memory.ts`) or on the full application via the simulated host in `tests/fixtures/host.ts`.

## Where changes belong

- New Source: follow `docs/008-cookbook.md` end to end, including its checklist, the module/test tables, Policy part, Channel and plugin registration.
- Domain behavior: `src/core/**` with tests in `tests/core-engine.spec.ts`/`stage.spec.ts`; keep `docs/001-domain.md` authoritative and update it if a rule changes.
- Panel: `src/client/**`; keep both locales and the settings draft/history behavior covered by the panel tests.
- Settings shape changes: update `src/policy.ts` schemas, `src/kv.ts` if persisted, and the migration when stored records change shape.
