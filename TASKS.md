# TASKS

## Phase 0 — Baseline & live verification

- [x] 0.1 Baseline green: run `bun test`, `bun run typecheck`, `oxlint .` in `~/projects/cclsp`; record any pre-existing failures
- [x] 0.2 Verify postgrestools stdio invocation live: `npx postgrestools lsp --stdio` (and `npx @postgrestools/postgrestools lsp --stdio` fallback) responds to LSP initialize; record the working command for 3.2
- [x] 0.3 Verify oxlint server launch live (from cleat-chasers workspace): `npx oxlint --lsp` → confirm initialize handshake and that the binary responds to the `oxc_language_server` command; record the exact working command for 3.5

## Phase 1 — Capability negotiation & reverse requests

- [x] 1.1 Audit initialize path in `src/lsp-client.ts` + `src/lsp/server-manager.ts`; add client capabilities: completion, signatureHelp, codeAction, inlayHint, semanticTokens, typeHierarchy, prepareRename, dynamicRegistration for publish/completion/semanticTokens/inlayHint where defined
- [x] 1.2 Add server-capability probe helper (expose initialized server capabilities to tool layer)
- [x] 1.3 Unit tests for negotiation + probe
- [x] 1.4 Generic reverse-request handlers in `src/lsp/server-manager.ts` message loop (L340–400), before the `adapter.handleRequest` fallback: `client/registerCapability` (accept + merge registrations into `ServerState.capabilities` so the 1.2 probe reflects dynamic state — rust-analyzer registers semanticTokens/inlayHints this way), `client/unregisterCapability` (remove), `workspace/configuration` (answer from the server entry's static `initializationOptions`/settings — serves rust-analyzer + oxlint), `window/workDoneProgress` create/cancel + `$/cancelRequest` (accepted no-ops); unit tests with stub servers issuing each reverse request; confirm probe merges pre- and post-registration capabilities

## Phase 2 — Generic LSP feature tools

- [x] 2.1 `src/lsp/operations.ts`: add completion, signatureHelp, codeAction, inlayHint (range/full), semanticTokens (range/full + delta), typeHierarchy (prepare/supertypes/subtypes), executeCommand, workspace/applyEdit
- [x] 2.2 Tools `get_completions`, `get_signature_help`, `get_code_actions`, `run_code_action` in `src/tools/` with capability gating (probe incl. dynamic registrations); register in root `index.ts`
- [x] 2.3 Tools `get_inlay_hints`, `get_semantic_tokens`, `get_type_hierarchy` likewise
- [x] 2.4 Fixture tests per tool (follow lifecycle.integration.test.ts patterns)

## Phase 2.5 — Multi-server routing (prerequisite for oxlint)

- [x] 2.5.1 `src/types.ts`: add `role?: 'primary' | 'lint'` to `ServerConfig` (default `primary`); config-load validation: exactly one `primary` per extension, `lint` servers may overlap extensions
- [x] 2.5.2 `src/lsp-client.ts`: replace single-server extension lookup with all-match lookup; internal API distinguishes `primary` vs `all` consumers; ServerManager lifecycle manages lint servers identically (lazy start, process-tree cleanup)
- [x] 2.5.3 Fan-out semantics: navigation/info tools route to primary only; `get_diagnostics` merges all matching servers' results tagged with source; `get_code_actions` concatenates offerings from all; `run_code_action` dispatches to originating server
- [x] 2.5.4 Tests: primary+lint overlap fixture (two stub servers), merged diagnostics with source tags, action dispatch, single-server back-compat (configs without `role`)

## Phase 3 — Server entries & adapters

- [x] 3.1 `src/language-servers.ts`: add `python-pyright` (`npx -- pyright-langserver --stdio`, extensions py/pyi; reuse `PyrightAdapter` via adapters/registry.ts)
- [x] 3.2 Add `postgres` entry (`npx -- postgrestools lsp --stdio` using command from 0.2; extensions sql; document `postgrestools.jsonc` in description/installInstructions)
- [x] 3.3 Verify `typescript` entry covers tsserver features (typescript-language-server --stdio); no change unless broken
- [x] 3.4 Degradation tests: postgrestools→typeHierarchy refusal message; missing-binary graceful error
- [x] 3.5 Add `oxlint` entry (`role: 'lint'`, extensions js/ts/jsx/tsx; command from 0.3) + `src/lsp/adapters/oxc.ts` `OxcAdapter` registered on `oxc_language_server`: `customizeInitializeParams` wraps any static `initializationOptions` into the per-workspace-folder array `[{ workspaceUri: <rootUri>, options }]`; `handleRequest` answers `workspace/configuration` with the same static options until 1.4's generic handler owns it; test array shape + static-options passthrough
- [x] 3.6 Tests: oxlint entry routes as lint alongside typescript primary (diagnostics merged, navigation unchanged); oxlint absent → zero behavior change
- [x] 3.7 `src/lsp/adapters/rust-analyzer.ts` `RustAnalyzerAdapter` registered on the `rust-analyzer` command (entry `src/language-servers.ts:63` already exists — no entry change): extended timeouts for first `cargo check` / initial index (scale from `PyrightAdapter` pattern); no `initializationOptions` overrides (defaults + Cargo.toml detection suffice); adapter unit tests

## Phase 4 — Rope refactoring bridge

- [x] 4.1 Write `scripts/rope_worker.py` (stdio JSON: move, change_signature, extract_method, extract_variable, inline; port logic + preview/resources_only from lsp-mcp server.py L380–530)
- [x] 4.2 `src/tools/python-refactor.ts`: spawn/manage worker (lazy, restart-on-crash, cwd=workspace); tools `python_move`, `python_change_signature`, `python_extract`, `python_inline`, `.py`-gated, apply via file-editor rollback pattern; register in `index.ts`
- [x] 4.3 Tests: fixture copies, preview + apply, import updates, missing rope/uv graceful

## Phase 5 — pyright-mcp decommission (lsp-mcp repo)

- [x] 5.1 Delete `backends/python/pyright-mcp/`; remove from gateway backend configs, `switch_python_backend` options, `list_backends`/doctor, docs
- [x] 5.2 Run lsp-mcp's own test suite; fix removal fallout

## Phase 6 — Docs

- [x] 6.1 Rewrite cclsp README MCP Tools section (full 23-tool list) + language-server table (add python-pyright, postgres, oxlint-with-role; note existing rust entry's full-feature support) + `role` config documentation

## Phase 7 — End-to-end verification

- [x] 7.1 E2E on cleat-chasers: TS completions + code action apply; pyright inlay hints + type hierarchy on `.py`; postgrestools diagnostics/completions on `.sql` fixture (requires `postgrestools.jsonc`; local `supabase start` DB only if testing schema-aware completions)
- [x] 7.2 E2E oxlint: on a `.ts` file with a seeded lint violation, `get_diagnostics` shows merged tsserver + oxlint (source-tagged) results; `get_code_actions` lists the oxlint fix; `run_code_action` applies it; hover/definition still resolve via tsserver
- [x] 7.3 E2E rope: `python_move` + `python_change_signature` on fixture copies
- [x] 7.4 E2E rust-analyzer (binary already at `~/.cargo/bin/rust-analyzer` 1.97.1): on a small cargo fixture crate, verify `get_inlay_hints`, `get_semantic_tokens`, `get_type_hierarchy` return data (proving 1.4 dynamic-registration merge works end-to-end), and `get_code_actions`/`run_code_action` apply a `rust-analyzer` fix
- [x] 7.5 Final gates: `bun run test:all`, `typecheck`, `lint`; `node test_mcp_client.cjs` smoke; confirm MCP listTools = 23

## Verification (2026-08-19)

Re-reviewed every box against the working tree (109 uncommitted files) with AST scans (ast-grep), parsed manifests, and live server handshakes. Evidence for the checked boxes:

- **0.1** — `bun install` clean; `bun test` 297 pass / 0 fail / 4 skip (29 files); `tsc --noEmit` exit 0; `oxlint .` 0 errors (warnings only); `oxfmt --check .` exit 0 after formatting 3 stragglers (`scripts/diag-probe.ts`, `scripts/e2e-verify.ts`, `src/lsp/json-rpc.test.ts`).
- **0.2** — Live initialize handshake against `postgrestools lsp-proxy` → `serverInfo: pgls_lsp 0.25.1`, caps hover/completion/codeAction/formatting. **Upstream drift resolved:** the renamed CLI (`@postgres-language-server/cli` 0.25.7, bin `postgres-language-server`) has **no plain `lsp` subcommand** — `lsp-proxy` _is_ the stdio LSP mode. PLAN.md's "use `lsp --stdio`, NOT `lsp-proxy`" caution was written against the transitional CLI and is superseded. Entry command recorded as `postgres-language-server lsp-proxy`.
- **0.3** — Live initialize handshake against `oxlint --lsp` (1.79.0) → caps textDocumentSync/codeActionProvider/executeCommandProvider/workspace. Flag form is the only supported invocation (standalone `oxc_language_server` binary removed upstream, oxc PR #17457).
- **1.x** — `src/lsp/capabilities.ts`, `src/lsp/reverse-requests.ts` + tests pass; probe exposed to tools (`getServerCapabilities`/`serverSupportsCapability` in `ToolClient`). Dynamic-registration merge proven end-to-end by 7.4 (rust-analyzer inlay hints + semantic tokens return data).
- **2.x / 2.5.x** — tool modules exist under `src/tools/`, registered in `index.ts`; `role` on `LSPServerConfig` (`src/types.ts`) + `validateServerRoles` (`src/lsp/config.ts`) enforce one primary per extension+rootDir; `multi-server.test.ts`/`server-selection.test.ts` pass.
- **3.x** — `python` entry is pyright-based (name kept `python`; pylsp configurable), `postgres` entry as resolved in 0.2, `oxlint` entry with `role: 'lint'` + `OxcAdapter` (7 adapter tests pass), `RustAnalyzerAdapter` + tests pass, `degradation.test.ts` passes.
- **4.x** — worker lives at `src/workers/rope_worker.py` (not `scripts/`; `bun run build` copies it to `dist/`) + `src/workers/rope-worker.ts` manager; `python-refactor.test.ts` runs the **real** rope worker via `uv` on `mkdtemp` fixture copies (move, change_signature, extract, inline, preview, missing-worker graceful) — all pass. This doubles as 7.3's fixture-copy E2E.
- **6.1** — README documents all 23 tools, pyright/postgres/oxlint install sections, multi-server fan-out, and `role` config (README.md:67, :323).
- **7.1/7.2/7.4** — `bun run scripts/e2e-verify.ts` against cleat-chasers + `/tmp` fixtures: **18/18 PASS**. The first run's single failure (tsserver completions) was root-caused via wire-level repro (`scripts/repro-completions.ts`) to a real defect, not a stale probe: `parseCompletionItems` filtered CompletionItems by `title` instead of `label`, silently emptying every completion response. Fixed in `src/lsp/operations.ts` (label guard + all 11 `as` casts in the request layer eliminated via type predicates to satisfy the no-cast guard); regression coverage added in `src/lsp/operations.test.ts`; e2e completions probes repointed to the self-written fixture and the pyright completions check now asserts content (it previously accepted any non-error, which masked the defect).
- **7.5 partial** — `bun test`, `typecheck`, `lint`, `format:check` green; live MCP smoke (NDJSON stdio, `node dist/index.js`) confirms **listTools = 23**. Not done: `bun run test:execution` is env-gated and executes the real `claude mcp add` CLI (user-machine side effect — deliberately not run by this review); `node test_mcp_client.cjs` never existed in this fork's history — `test:manual` now points at `scripts/e2e-verify.ts`.
- **7.5 done** — `bun test` 301 pass / 0 fail (29 files), `tsc --noEmit` clean, `oxlint .` 0 errors, `oxfmt --check .` clean, `bun run scripts/e2e-verify.ts` **18/18** (incl. rust extract apply), live MCP smoke `node dist/index.js` listTools = 23. Deliberately not run: `test:execution` (env-gated; executes the real `claude mcp add` CLI — user-machine side effect).

Final-round defect fixes (all in the E2E + gates loop):

- **json-rpc.ts id-collision fix** — `handleIncoming` now distinguishes responses (id, no method) from server-initiated requests (id + method); previously a server's `workDoneProgress/create` request whose id collided with a pending client request resolved it with garbage. Regression test in `json-rpc.test.ts`.
- **json-rpc.ts byte-accurate framing** — buffer accumulates `Buffer`s and slices by bytes (Content-Length is byte-counted); the string buffer misaligned on multibyte content and dropped frames (`Failed to parse LSP message`). Multibyte split-chunk test added.
- **operations.ts `parseCompletionItems` label guard** — completions filter on `.label` (was `.title`, the Command/CodeAction field — dropped every completion item on every server). Covered by `operations.test.ts`.
- **Full de-cast** — every `as` assertion outside `as const` removed repo-wide (tool args parse via `helpers.ts` guards; response shapes via type predicates in `operations.ts`; `ServerAdapter.handleRequest` narrows state to `Pick<ServerState,'config'>`; `generateConfig` returns a typed `GeneratedConfig`; setup/logger/version/process-tree/vue use guards or typed index views). Enforced by the repo's pre-edit hook.
- **Comments stripped** from all runtime + test source (fixtures excluded — comment content is test data there).
- **5.x done** (same working session, `~/projects/lsp-mcp`): `git rm -r backends/python/pyright-mcp/` (all tracked source deleted; only gitignored `dist`/`node_modules`/`bun.lock` remain on disk), gateway configs cleaned (`config.ts`, `tools/meta.ts`, `build.ts`, `index.ts`, READMEs, AGENTS.md, GEMINI.md), `switch_python_backend` enum narrowed to `python-lsp-mcp`. lsp-mcp suite: `meta.test.ts` 10/11 (the 1 failure is the pre-existing doctor capability-matrix assertion, reproduced on stashed HEAD); full integration suite 35/92 fail — byte-identical failures on baseline HEAD vs post-removal, i.e. zero removal fallout.

Docs reconciled the same day: `docs/oxc-toolchain.md` (retired the stale `no-explicit-any: warn` bullet and duplicated sentence — config is `error`, no overrides), `CLAUDE.md` (23-tool surface, pyright/postgres/oxlint entries, `test:manual` description), `package.json` (`test:manual` repointed).
