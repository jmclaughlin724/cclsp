# oxc Toolchain

This document is the canonical record of the Biome → oxc migration: what was implemented, why each decision was made, and how to verify it. `CLAUDE.md` summarizes; this file explains.

## Versions (as of 2026-08-19)

- `oxlint` 1.79.0 — linter
- `oxfmt` 0.64.0 — formatter
- `oxlint-tsgolint` 7.0.2001 (devDependency) — required companion package for `--type-aware` / `--type-check`

## Config resolution (upstream contract)

Both tools discover config by walking up from each linted/formatted file to the nearest `.oxlintrc.json` / `.oxfmtrc.json` (oxc.rs: linter/config.html, formatter/config.html). Therefore:

- Exactly one config pair lives at repo root. Auto-discovery only; no `-c` flags anywhere (scripts, hooks, CI).
- Never create oxc configs outside the repo (e.g., in `/tmp` or scratch dirs). Files outside the repo resolve no config and get upstream defaults — that is correct isolation, not something to work around.
- `$schema` points at `./node_modules/<pkg>/configuration_schema.json` — pinned to the installed version, works offline.

## Formatter: `.oxfmtrc.json`

oxfmt owns every format it supports: JS/TS/JSON/Markdown/YAML/TOML. There are no file-type exclusions. The only `ignorePatterns` entry is `dist` (generated build output; the repo `.gitignore` contains `!dist/index.js`, which un-ignores the bundle, so it must be re-excluded explicitly). `node_modules` is skipped by oxfmt by default.

- Style values come from `oxfmt --migrate biome` (run against the former `biome.json`) plus two deliberate hand-adds: `sortImports: true` (replaces Biome's `organizeImports`; the migrate tool does not carry it over) and the `dist` ignore.
- `sortPackageJson` is on by default (upstream default) — `package.json` keys and `keywords` are alphabetized. That is intended, not drift.
- Pre-cutover semantic verification: every changed JSON/YAML/TOML file was deep-compared against the git index (parsed, not textual) — zero semantic drift. Markdown changes are structural only (list-block spacing); no prose reflow.

## Linter: `.oxlintrc.json`

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "categories": { "correctness": "error", "suspicious": "warn" },
  "rules": {
    "prefer-const": "error",
    "typescript/no-explicit-any": "error",
    "typescript/restrict-template-expressions": "warn",
    "typescript/await-thenable": "warn"
  },
  "ignorePatterns": ["dist"]
}
```

Decision record:

- **`correctness: error`, `suspicious: warn`** — correctness is the upstream default-enabled category; suspicious is deliberately `warn`, not `off` or `error`. Several suspicious rules (e.g., `unicorn/no-array-reverse` → `Array#toReversed()`, `unicorn/no-array-sort` → `Array#toSorted()`) recommend Node 20+ APIs, but `package.json` declares `engines: node >=18`. Making suspicious an error would either break Node 18 consumers or force mass rewrites; making it off would discard useful signal. Warn is the maximum compatible strength. If `engines` is ever raised to >=20, promote to error.
- **No demotions** — an earlier iteration demoted `no-unused-vars` / `no-useless-fallback-in-spread` / `no-useless-spread` to warn for migration convenience. All three were restored to full severity and the 24 resulting violations fixed in source (unused imports removed, `catch {}` for unused catch bindings, unused destructured bindings dropped from the binding pattern, trailing unused parameters omitted from signatures). Demoting rules to hide debt is not acceptable; fix the code. Repo policy: no `_`-prefixed identifiers — an unused binding is removed, never underscore-renamed.
- **`prefer-const: error`** — carried from Biome `useConst: error`. Verified firing.
- **`typescript/no-explicit-any: error`** — began as carried-over Biome `noExplicitAny: warn` with a test override; both were retired and the rule is now `error` everywhere including tests (see the no-silent-suppression decision below for the retype work). Biome's `noUselessElse` has no direct oxlint rule name; its construct is covered by `eslint/no-else-return` inside `suspicious` (verified firing on the exact construct).
- **`ignorePatterns: ["dist"]` only** — `node_modules` is ignored by oxlint upstream; patterns are rooted at the config file's directory.
- **Rule severities are decided, documented, and visible — never silently suppressed** — `typescript/no-explicit-any` is now `error` everywhere, including tests: the carried-over Biome-era test exemption is retired, and every former `any`/double-cast site was retyped with real types (public member promotions on `LSPClient` where tests legitimately exercise internals; a `ToolClient` Pick surface + `makeToolClient` factory in `tools/registry.ts` for MCP handler mocks; a `TransportProcess` minimal surface in `lsp/json-rpc.ts` for process fixtures; honest fixtures like `makeServerState`). Two genuine floating-promise findings surfaced by this gate were fixed in source (`void mock.module(...)` in `src/setup.test.ts`). Current `warn` profiles: `typescript/restrict-template-expressions` (26 pre-existing sites interpolating caught `error: unknown` into template literals across mixed-ownership files — cleanup is incremental, not a migration blocker) and `typescript/await-thenable` (includes false positives on `await expect(...).rejects` in bun:test). Repo policy: no `_`-prefixed identifiers — an unused binding is removed, never underscore-renamed.

## Type-aware linting

`lint:types` runs `oxlint --type-aware --type-check .`:

- `--type-aware` enables rules that need type information (e.g., `no-floating-promises`, `no-unsafe-type-assertion`); requires the `oxlint-tsgolint` package.
- `--type-check` is experimental full type-check diagnostics; requires `--type-aware` to be set (docs: config-file-reference.html).
- **tsconfig requirement**: tsgolint builds its TypeScript programs from the repo `tsconfig.json` and does not auto-include ambient `@types/*` packages the way `tsc` does. Without an explicit `compilerOptions.types`, every `process` / `console` / `node:*` reference fails with TS2591/TS2584. `tsconfig.json` therefore pins `"types": ["node", "bun"]` — dropping either entry re-breaks this gate.
- Runtime is ~0.3–0.8s on this repo, so CI runs it as a separate additive step; the fast `lint` gate stays syntax-only for quick feedback.

## Scripts and CI

| Script            | Command                                        | Purpose                                                               |
| ----------------- | ---------------------------------------------- | --------------------------------------------------------------------- |
| `lint`            | `oxlint .`                                     | fast gate, 0 errors required                                          |
| `lint:fix`        | `oxlint --fix .`                               | safe fixes                                                            |
| `lint:fix-unsafe` | `oxlint --fix-suggestions --fix-dangerously .` | suggestions + dangerous fixes (may change behavior — review the diff) |
| `lint:types`      | `oxlint --type-aware --type-check .`           | type-aware + experimental type-check gate                             |
| `format`          | `oxfmt .`                                      | format all owned formats                                              |
| `format:check`    | `oxfmt --check .`                              | CI format gate                                                        |

CI (`.github/workflows/ci.yml`) runs Lint, Lint (type-aware), Typecheck, Test — each via `bun run <script> --if-present`, so script names remain the single source of truth.

## LSP modes (reference for the PLAN.md integration workstream)

Both tools ship LSP servers: `oxlint --lsp` and `oxfmt --lsp` (stdio). Note: there is no `oxlint lsp` subcommand, and the standalone `oxc_language_server` binary was removed from the npm package (oxc PR #17457) — the flag is the only supported invocation.

## Verification battery

Run from repo root:

```bash
bun install                                   # deps resolve
bun run lint                                  # 0 errors
bun run lint:types                            # 0 errors
bun run format:check                          # exit 0
bun run typecheck                             # exit 0
bun test                                      # 0 fail
rg -il biome . -g '!node_modules' -g '!.git' -g '!docs/oxc-toolchain.md'   # zero hits (this doc records the migration history and is the only intentional mention)
find . -name '.oxlintrc*' -o -name '.oxfmtrc*' # exactly two, at repo root
```

## Upstream references

- Linter config: https://oxc.rs/docs/guide/usage/linter/config.html
- Linter config reference: https://oxc.rs/docs/guide/usage/linter/config-file-reference.html
- Type-aware: https://oxc.rs/docs/guide/usage/linter/type-aware.html
- Formatter config: https://oxc.rs/docs/guide/usage/formatter/config.html
- Formatter CLI: https://oxc.rs/docs/guide/usage/formatter/cli.html
- Oxlint CLI: https://oxc.rs/docs/guide/usage/linter/cli
