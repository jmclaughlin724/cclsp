# cclsp Depth Merge: rope refactoring + full LSP feature set + pyright/pg/tsserver

Live task tracker: [TASKS.md](./TASKS.md)

## Objective

Make cclsp the single LSP MCP server for routine monorepo polyglot work with heavy refactoring, by adding:

1. Generic LSP tools for `completions`, `signature help`, `code actions` (list + apply), `inlay hints`, `semantic tokens`, and `type hierarchies`.
2. Python rope-backed refactoring tools (`move`, `change_signature`, `extract`, `inline`) that exceed standard LSP rename.
3. First-class `pyright`, Postgres (`postgrestools`), and `tsserver`-backed TypeScript server entries; adapter-enable the existing `rust` entry (`rust-analyzer`, entry `src/language-servers.ts:63`, binary present locally at v1.97.1) so all Phase-2 features work for Rust.
4. `oxlint` (oxc) LSP integration: lint diagnostics + fix code actions for JS/TS running **alongside** tsserver, not instead of it.
5. Decommission `lsp-mcp`'s `pyright-mcp` backend by subsuming its entire tool surface (all 11 tools are standard LSP requests cclsp will own generically).

Observable outcome: cclsp grows from 12 to 23 MCP tools (oxlint adds zero new tools — it feeds `get_diagnostics` and `get_code_actions`/`run_code_action` through multi-server routing); every new tool returns real data against the cleat-chasers monorepo (TS/Python/SQL); a small Rust cargo fixture exercises inlay hints, semantic tokens, type hierarchy, and code actions through rust-analyzer; `pyright-mcp` is removed from the lsp-mcp gateway; a `.ts` file shows merged tsserver + oxlint diagnostics and oxlint quick-fixes in `get_code_actions`.

## Background

- cclsp (`~/projects/cclsp`, fork at v0.7.1) is a config-driven MCP server: root `index.ts` entry → `src/lsp-client.ts` (ServerManager, DocumentManager) → `src/lsp/operations.ts` (820-line LSP request layer) → per-server subprocesses routed by file extension from `LANGUAGE_SERVERS` in `src/language-servers.ts` (18 entries; Python = pylsp only).
- Adapter registry `src/lsp/adapters/` already contains `PyrightAdapter` (timeout extension + initialize params customization) — pyright support is half-built; only the config entry is missing.
- lsp-mcp (`~/projects/lsp-mcp`) proves the demand: rope refactors in 0.15–38 ms, but is limited to Python/TS/Vue and routes gateway→backend MCP subprocess.
- **Routing limitation blocking oxlint**: `src/lsp-client.ts:58` resolves one server per extension (`server.extensions.includes(extension)`, first match). oxlint must run **concurrently** with typescript-language-server on `ts/tsx/js/jsx`: tsserver owns hover/definition/completions/rename; oxlint owns publishDiagnostics + lint-fix code actions. A plain config entry would silently disable one of the two. Editors run tsserver + oxlint in parallel; cclsp needs the same fan-out.
- **oxlint LSP contract (verified from oxc.rs docs)**: command `oxc_language_server --stdio`; binary ships in the `oxlint` npm package; `initializationOptions` is a **nonstandard per-workspace-folder array** `[{ workspaceUri, options: { configPath, typeAware, unusedDisableDirectives, disableNestedConfig, tsConfigPath, ... } }]` — workspaceUri is runtime state a static config cannot supply, so an adapter must inject it at initialize. File references in options resolve relative to the workspace folder. Server may also pull config via `workspace/configuration`. Capabilities: diagnostics (publish) + code actions/fixes; no hover/definition/completions — capability gating (already planned) covers the mismatch.
- cleat-chasers already depends on `oxlint` + `oxlint-tsgolint` (type-aware) — the server binary resolves from workspace node_modules; no global install needed for E2E.
- **rust-analyzer**: already a first-class entry (`name: 'rust'`, command `['rust-analyzer']`, ext `rs`, `src/language-servers.ts:63`); binary installed at `~/.cargo/bin/rust-analyzer` 1.97.1. It is the richest verification target for Phase 2 (completions, signatureHelp, codeActions incl. custom `rust-analyzer.*` commands, inlayHints, semanticTokens, typeHierarchy, callHierarchy — full LSP 3.17 coverage) — but it **dynamically registers** semanticTokens/inlayHints via `client/registerCapability` and pulls settings via `workspace/configuration`.
- **Reverse-request gap (verified)**: `src/lsp/server-manager.ts:349` handles server→client requests only via the opt-in per-adapter `adapter.handleRequest`; the only server→client message otherwise handled is the `publishDiagnostics` notification (`server-manager.ts:387`). No generic handlers exist for `client/registerCapability`, `client/unregisterCapability`, `workspace/configuration`, `workspace/applyEdit`, or progress — left unanswered, rust-analyzer's dynamic features and oxlint's settings pull silently no-op.
- `pyright-mcp` (lsp-mcp `backends/python/pyright-mcp/`) is a TS MCP server wrapping pyright LSP: hover, definition, references, completions, symbols, diagnostics, signature_help, search, status — **nothing non-LSP; nothing cclsp's generic layer won't cover**. Consolidation = deletion + gateway cleanup, not porting.
- "pg" is interpreted as **Postgres via `postgrestools`** (Supabase-community Postgres language server), matching this machine's cleat-chasers Supabase stack. If the intent was different, only Phase 3's server entry changes.

## Desired behavior and architecture

Canonical owners (all under `src/`):

| Surface                                               | Owner                                                                                                  | Change                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server entries (pyright, pg, oxlint, tsserver verify) | `src/language-servers.ts`                                                                              | add `python-pyright`, `postgres`, `oxlint` entries; verify `typescript` entry                                                                                                                                                                                                                                                                                                             |
| Extension→server routing (single→multi)               | `src/lsp-client.ts` + `src/types.ts` (`ServerConfig` gains `role?: 'primary' \| 'lint'`)               | lookup returns ALL matching servers; tool layer fans out by role; unambiguous: exactly one `primary` per extension set (validated at config load)                                                                                                                                                                                                                                         |
| Server-specific init customization                    | `src/lsp/adapters/`                                                                                    | new `OxcAdapter` (injects per-workspace-folder `initializationOptions` array with runtime `rootUri`); registry match on `oxc_language_server`                                                                                                                                                                                                                                             |
| Client capability negotiation                         | `src/lsp-client.ts` + `src/lsp/server-manager.ts` initialize path                                      | advertise completion, signatureHelp, codeAction, inlayHint, semanticTokens, typeHierarchy, prepareRename; expose server-capability probe                                                                                                                                                                                                                                                  |
| LSP requests                                          | `src/lsp/operations.ts`                                                                                | add `textDocument/completion`, `signatureHelp`, `codeAction`, `inlayHint/*`, `semanticTokens/*`, `typeHierarchy/*`, `executeCommand`, `workspace/applyEdit` handling                                                                                                                                                                                                                      |
| Reverse requests & dynamic registration               | `src/lsp/server-manager.ts` (message loop ~L340–400) + `src/lsp/types.ts` (`ServerState.capabilities`) | generic handlers: `client/registerCapability` → accept + merge into server capability state; `client/unregisterCapability` → remove; `workspace/configuration` → answer from the server entry's static `initializationOptions`/settings (serves rust-analyzer + oxlint); `window/workDoneProgress`/cancel → accepted no-ops; adapter `handleRequest` remains the server-specific fallback |
| Generic MCP tools                                     | `src/tools/*.ts` + root `index.ts` registration                                                        | `get_completions`, `get_signature_help`, `get_code_actions`, `run_code_action`, `get_inlay_hints`, `get_semantic_tokens`, `get_type_hierarchy`                                                                                                                                                                                                                                            |
| Python refactors                                      | `scripts/rope_worker.py` (new) + `src/tools/python-refactor.ts` (new)                                  | `python_move`, `python_change_signature`, `python_extract`, `python_inline`                                                                                                                                                                                                                                                                                                               |
| Server-specific init customization                    | `src/lsp/adapters/`                                                                                    | new `OxcAdapter` (injects per-workspace-folder `initializationOptions` array with runtime `rootUri`); new `RustAnalyzerAdapter` (extended timeouts for first `cargo check`; no initializationOptions overrides — defaults + Cargo.toml detection suffice); registry matches on `oxc_language_server` / `rust-analyzer`                                                                    |

Design decisions:

- **Rope bridge = dedicated stdio worker, not an MCP hop.** `scripts/rope_worker.py` is a ~150-line Python process speaking line-delimited JSON-RPC over stdio (cclsp already owns a JSON-RPC layer in `src/lsp/json-rpc.ts`; the worker protocol can be far simpler). Spawned lazily on first `.py` refactor, restarted on crash, cwd = active workspace. Port the rope calls from `lsp-mcp/backends/python/python-lsp-mcp/src/rope_mcp/server.py` (`move` L393, `change_signature` L426, extract/inline equivalents) — that file is the reference implementation for argument shapes and preview mode (`resources_only`).
- **Capability-gated tools.** Every new tool checks the active server's advertised capabilities and degrades with an explicit message (“`<server>` does not support semanticTokens”) rather than erroring. postgrestools supports completions/diagnostics/hover but not typeHierarchy; pyright supports all 3.17 features including inlay hints. The probe must consult the initialize result **plus** any capabilities added later via dynamic `client/registerCapability` (rust-analyzer registers semanticTokens/inlayHints this way) — the 1.2 probe reads merged state.
- **Python = two cooperating owners by concern**: pyright (or pylsp) handles LSP requests; rope worker handles refactors. Server selection for `.py` LSP ops picks pyright by default (`python-pyright` entry), pylsp remains configurable; refactor tools bypass LSP entirely.
- **Multi-server fan-out semantics**: navigation/info tools (hover, definition, references, completions, symbols, rename, type hierarchy, inlay hints, semantic tokens) route to the **primary** server only. `get_diagnostics` queries **all** matching servers and merges results, each tagged with its source (existing DiagnosticsCache already keys publishDiagnostics per server; extend `src/lsp/diagnostics.ts` merge path). `get_code_actions`/`run_code_action` query **all** matching servers and concatenate offerings; `run_code_action` dispatches to the server that produced the action. `role` defaults to `primary` when unset — back-compat for all existing configs.
- **Apply flows**: `run_code_action` resolves `CodeAction` command/edit payloads (apply via `workspace/applyEdit` / `executeCommand`); rope tools write via rope's change application with `preview: true` default-off parity to lsp-mcp signatures (both `preview` modes must round-trip through cclsp's `file-editor.ts` rollback safety that rename already uses).
- **pyright-mcp consolidation**: delete `lsp-mcp/backends/python/pyright-mcp/`; remove it from `lsp-mcp/lsp-mcp/src/` backend configs, `switch_python_backend` options, `list_backends`/doctor surface, and docs. `python-lsp-mcp` keeps rope+pyright runtime switching; note its refactor tools are superseded by cclsp but out of scope to remove there.

Phase ordering note: multi-server routing (2.5) lands **before** the oxlint entry (3.5) because the entry is inert — and silently wrong — without it.

## Files to inspect first

- `index.ts` (root) — tool registration list
- `src/lsp-client.ts`, `src/lsp/server-manager.ts` — initialize/capabilities path
- `src/lsp/operations.ts` — request patterns to follow
- `src/lsp/adapters/pyright.ts`, `src/lsp/adapters/registry.ts`
- `src/language-servers.ts` — entry shape
- `src/lsp/document-manager.ts` — didOpen/didChange sync (completions/hints need in-sync buffers)
- `src/lsp/server-manager.ts` L340–400 — message loop where reverse-request handlers land
- `src/tools/refactoring.ts` — apply/rollback pattern
- lsp-mcp `server.py` lines 380–530 — rope reference implementation

## Included scope

- Everything in the objective, plus README rewrite (its MCP Tools section documents only 6 of 12 current tools).
- Setup generator (`cclsp setup`) must surface the two new server entries automatically (it derives from `LANGUAGE_SERVERS`).
- Fixture-based bun tests colocated per new tool, following `src/lsp/lifecycle.integration.test.ts` patterns.

## Excluded scope

- No Vue/Volar backend in cclsp ( lsp-mcp's vue backend stays canonical for Vue).
- No changes to cleat-chasers source; it is only a verification workspace.
- No gateway/`lsp-mcp` architecture changes beyond pyright-mcp removal.
- No publishing/release work.

## Constraints

- Uncommitted user changes exist in `~/projects/cclsp`: `.devcontainer/devcontainer.json` and `.github/workflows/ci.yml` — do not touch or revert.
- One writer per repo; cclsp work stays in `~/projects/cclsp`, lsp-mcp edits in `~/projects/lsp-mcp`.
- No git branches/worktrees; commits only when requested; no `--no-verify`.
- Keep type safety (no `as any`); follow oxlint + oxfmt + tsc gates.
- Tools must fail gracefully when a server binary (pyright, postgrestools, rope) is not installed — cclsp must not crash or hang on missing prerequisites.

## Fast-changing external claims and authoritative sources

- postgrestools package/binary is mid-rename (`postgrestools` ↔ `@postgrestools/postgrestools`; CLI `lsp` vs `lsp-proxy`). **Verify the exact stdio invocation at implementation time** against https://pg-language-server.com/latest/reference/cli/ and npm. Use plain `lsp --stdio` (single process), NOT `lsp-proxy` (daemon+proxy pair — conflicts with cclsp's process-tree management). Config file: `postgrestools.jsonc` at workspace root; without a `db` block, linting/diagnostics work but schema-aware completions need a local `supabase start` DB (127.0.0.1:54322).
- pyright: `pyright-langserver --stdio` from npm `pyright` — stable, confirmed via microsoft/pyright docs.
- rust-analyzer: LSP 3.17 coverage and options are stable across releases; authoritative reference at implementation time: https://rust-analyzer.github.io/manual.html (initializationOptions via `{ settings: { "rust-analyzer": {...} } }` — defaults accepted; do not override `checkOnSave` behavior). Out of scope: `ra-multiplex` process sharing (unneeded complexity for an agent-workload server).
- oxlint LSP options are fast-moving (type-aware via `oxlint-tsgolint`, nested-config toggles). Authoritative source at implementation time: https://oxc.rs/docs/guide/usage/linter/lsp-config-reference — prefer the `/…​.md` form, which the docs explicitly offer for LLM consumption. Do not hardcode option semantics beyond what the adapter must inject (`workspaceUri` array shape).

## Phase outline

0. Baseline: `bun test`, `tsc --noEmit`, `oxlint .` green; verify postgrestools invocation live.
1. Capability negotiation + probe + generic reverse-request handlers (dynamic registration, `workspace/configuration`).
2. Generic LSP tools with tests.
   2.5 Multi-server routing: `role` field, all-match lookup, fan-out in diagnostics/code-action tools, primary-only routing elsewhere, config validation (one primary per extension), merged-diagnostics source tagging.
3. Server entries (python-pyright reusing `PyrightAdapter`, postgres, oxlint + `OxcAdapter`, tsserver verify) + degradation tests.
4. Rope worker + `python_*` tools + tests.
5. pyright-mcp decommission in lsp-mcp.
6. README/setup docs update; `RustAnalyzerAdapter` + rust fixture E2E (binary already installed).
7. End-to-end verification against cleat-chasers + `test_mcp_client.cjs` smoke.

## Local checks

cclsp: `bun test`, `bun run typecheck`, `bun run lint`, `bun run test:all`, `node test_mcp_client.cjs` (post-merge). lsp-mcp (Phase 5 only): its own `bun test` in `lsp-mcp/lsp-mcp` and backends touched by removal. Each check runs once at the phase that owns it; final `test:all` on completion.

## Rollback

Additive feature work on a fork; per-phase commits requested at phase boundaries make `git revert` per phase trivial. Phase 5 is the only cross-repo edit; revert restores pyright-mcp verbatim. No data or external-service risk.

## Success criteria

1. Tool inventory (via MCP listTools) = 12 + 7 generic + 4 python_* = 23 tools (oxlint adds 0).
2. Against cleat-chasers fixtures: TS completions + code actions, pyright inlay hints + type hierarchy on `.py`, postgrestools completions/diagnostics on `.sql`, rope `move` + `change_signature` verified on fixture copies.
3. Rust fixture (small cargo crate under cclsp test fixtures): rust-analyzer answers hover, inlay hints, semantic tokens, and type hierarchy (proving dynamic registration + probe merge), and `get_code_actions`/`run_code_action` apply a `rust-analyzer` fix.
4. Multi-server: a `.ts` file's `get_diagnostics` returns merged results tagged by source (typescript-language-server + oxlint), and `get_code_actions` offers oxlint fixes; navigation tools still hit tsserver only.
5. Graceful-capability messages on an unsupported server/tool pair.
6. `pyright-mcp` absent from lsp-mcp gateway; lsp-mcp own tests pass.
7. All local checks green.

Definition of done: all TASKS.md required boxes checked and both control files accurate.
