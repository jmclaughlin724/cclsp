# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

cclsp is an MCP (Model Context Protocol) server that bridges Language Server Protocol (LSP) functionality to MCP tools. It allows MCP clients to access LSP features like "go to definition" and "find references" through a standardized interface.

## Development Commands

```bash
# Install dependencies
bun install

# Development with hot reload
bun run dev

# Build for production
bun run build

# Run the built server
bun run start
# or directly
node dist/index.js

# Run setup wizard to configure LSP servers
cclsp setup

# Quality assurance
bun run lint         # Check code style and issues
bun run lint:types   # Type-aware lint + experimental type-check
bun run lint:fix     # Auto-fix safe issues
bun run format       # Format code with oxfmt
bun run typecheck    # Run TypeScript type checking
bun run test         # Run unit tests
bun run test:manual  # Run the end-to-end verification harness (scripts/e2e-verify.ts)

# Full pre-publish check
npm run prepublishOnly  # build + test + typecheck
```

## Architecture

### Core Components

**MCP Server Layer** (`index.ts`)

- Entry point that implements MCP protocol
- Exposes 23 MCP tools (navigation, refactoring, diagnostics, hover, symbols, call hierarchy, completions, signature help, code actions, inlay hints, semantic tokens, type hierarchy, Python rope refactors) — see the README MCP Tools section
- Handles MCP client requests and delegates to LSP layer
- Includes subcommand handling for `cclsp setup`

**LSP Client Layer** (`src/lsp-client.ts`)

- Manages multiple LSP server processes concurrently
- Handles LSP protocol communication (JSON-RPC over stdio)
- Maps file extensions to appropriate language servers
- Maintains process lifecycle and request/response correlation
- Auto-detects and applies server-specific adapters

**Server Adapter System** (`src/lsp/adapters/`)

- Built-in adapters for LSP servers with non-standard behavior
- Vue Language Server adapter handles custom `tsserver/request` protocol
- Pyright adapter provides extended timeouts for large projects
- Automatically detected based on server command (no configuration needed)
- Internal use only - not user-extensible

**Configuration System** (`cclsp.json` or via `CCLSP_CONFIG_PATH`)

- Defines which LSP servers to use for different file extensions
- Supports environment-based config via `CCLSP_CONFIG_PATH` env var
- Interactive setup wizard via `cclsp setup` command
- File scanning with gitignore support for project structure detection

### Data Flow

1. MCP client sends tool request (e.g., `find_definition`)
2. Main server resolves file path and extracts position
3. LSP client determines appropriate language server for file extension
4. If server not running, spawns new LSP server process
5. Sends LSP request to server and correlates response
6. Transforms LSP response back to MCP format

### LSP Server Management

The system spawns separate LSP server processes per configuration. Each server:

- Starts lazily when the first matching MCP tool request arrives
- Runs as child process with stdio communication
- Maintains its own initialization state
- Handles multiple concurrent requests
- Receives a bounded LSP `shutdown` followed by `exit`; Windows snapshots descendants first and force-cleans only survivors after a grace window

CCLSP uses one idempotent cleanup path for MCP transport closure, stdin end/close/error, `SIGHUP`, `SIGINT`, and `SIGTERM`. Repeated signals reuse the active shutdown; signal handlers are removed once it settles, restoring the operating system defaults. Command wrappers plus every descendant language-server process are included in that teardown.

Supported language servers (configurable):

- TypeScript: `typescript-language-server`
- Python: `pyright` (`pylsp` remains configurable via a manual `cclsp.json` entry)
- Go: `gopls`
- Rust: `rust-analyzer`
- Postgres: `postgres-language-server lsp-proxy` (schema-aware features need a db connection)
- oxlint: `oxlint --lsp` as a `role: "lint"` server alongside the TypeScript primary

## Configuration

The server loads configuration in this order:

1. `CCLSP_CONFIG_PATH` environment variable pointing to config file
2. `cclsp.json` file in working directory
3. Fails if neither is found (no default fallback)

### Interactive Setup

Use `cclsp setup` to configure LSP servers interactively:

- Scans project for file extensions (respects .gitignore)
- Presents pre-configured language server options
- Generates `cclsp.json` configuration file
- Validates server availability before configuration

Each server config requires:

- `extensions`: File extensions to handle (array)
- `command`: Command array to spawn LSP server
- `rootDir`: Working directory for LSP server (optional)
- `restartInterval`: Auto-restart interval in minutes (optional, helps with long-running server stability, minimum 1 minute)

### Example Configuration

```json
{
  "servers": [
    {
      "extensions": ["py"],
      "command": ["pylsp"],
      "restartInterval": 5
    },
    {
      "extensions": ["ts", "tsx", "js", "jsx"],
      "command": ["typescript-language-server", "--stdio"],
      "restartInterval": 10
    }
  ]
}
```

## Code Quality & Testing

The project uses oxlint for linting and oxfmt for formatting (the oxc toolchain):

- **Linting**: oxlint with correctness category (error) + suspicious category (warn); `prefer-const` and `typescript/no-explicit-any` both error everywhere including tests (no overrides); no silent suppressions — every rule severity is decided in `.oxlintrc.json` and documented in `docs/oxc-toolchain.md`
- **Type-aware linting**: `bun run lint:types` (oxlint --type-aware --type-check; requires `oxlint-tsgolint`)
- **Formatting**: oxfmt with 2-space indents, single quotes, semicolons always, trailing commas (es5), LF endings, width 100, sorted imports; owns all supported formats (JS/TS/JSON/Markdown/YAML/TOML)
- **Config resolution**: `.oxlintrc.json` and `.oxfmtrc.json` live at repo root only, auto-discovered — never pass `-c`, never create configs outside the repo; `dist` (built bundle) is the only ignore
- Full decision record and verification battery: [docs/oxc-toolchain.md](docs/oxc-toolchain.md)
- **TypeScript**: Strict type checking with `--noEmit`
- **Testing**: Bun test framework with unit tests in `src/*.test.ts`

Run quality checks before committing:

```bash
bun run lint:fix && bun run format && bun run typecheck && bun run test
```

## LSP Protocol Details

The implementation handles LSP protocol specifics:

- Content-Length headers for message framing
- JSON-RPC 2.0 message format
- Request/response correlation via ID tracking
- Server initialization handshake
- Lazy server startup: path-based tools start one matching server, while workspace-symbol requests start configured servers independently with a five-second per-server startup deadline and aggregate successful responses
- Complete process-tree cleanup on MCP disconnect, stdin closure, or process signals
- Automatic server restart based on configured intervals
- Manual server restart via MCP tool
- Server-specific adapters for non-standard protocol extensions

### Server Adapters

Some LSP servers deviate from the standard protocol or have special requirements. cclsp includes built-in adapters to handle these cases automatically:

#### Vue Language Server Adapter

The Vue Language Server uses a non-standard `tsserver/request` protocol for TypeScript integration. The adapter:

- Handles `tsserver/request` notifications from the server
- Responds with minimal project information to unblock the server
- Extends timeouts for operations requiring TypeScript analysis (60s for documentSymbol, 45s for definition/references/rename)
- Automatically detected when command contains `vue-language-server` or `@vue/language-server`

#### Pyright Adapter

Pyright can be slow on large Python projects. The adapter:

- Extends timeouts for operations that may analyze many files (45-60s)
- Automatically detected when command contains `pyright` or `basedpyright`

**Note**: Adapters are internal to cclsp and not user-extensible. They are automatically selected based on the server command - no configuration needed.
