import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LSPClient } from '../src/lsp-client.js';
import { getCodeActionsTool, runCodeActionTool } from '../src/tools/code-actions.js';
import { getCompletionsTool } from '../src/tools/completion.js';
import { getDiagnosticsTool } from '../src/tools/diagnostics.js';
import { getHoverTool } from '../src/tools/hover.js';
import { getInlayHintsTool } from '../src/tools/inlay-hints.js';
import { findDefinitionTool } from '../src/tools/navigation.js';
import { getSemanticTokensTool } from '../src/tools/semantic-tokens.js';
import { getSignatureHelpTool } from '../src/tools/signature-help.js';
import { prepareCallHierarchyTool } from '../src/tools/symbols.js';
import { getTypeHierarchyTool } from '../src/tools/type-hierarchy.js';

const CLEAT_CHASERS = '/Users/johnmclaughlin/projects/cleat-chasers';
const TS_BIN = `${CLEAT_CHASERS}/node_modules/.bin/typescript-language-server`;
const OXLINT_BIN = `${CLEAT_CHASERS}/node_modules/.bin/oxlint`;
const TS_FIXTURE = '/tmp/cclsp-e2e';
const RS_FIXTURE = '/tmp/cclsp-rs';

const ENV_TS = `${CLEAT_CHASERS}/apps/web/src/env.ts`;
const SERVER_PY = `${CLEAT_CHASERS}/services/agent-mcp/cleat_chasers_agent_mcp/server.py`;
const CORE_SQL = `${CLEAT_CHASERS}/supabase/schemas/fantasy/00_core.sql`;
const LINTME_TS = `${TS_FIXTURE}/src/lintme.ts`;
const MAIN_RS = `${RS_FIXTURE}/src/main.rs`;

const config = {
  servers: [
    {
      extensions: ['ts', 'tsx', 'js', 'jsx'],
      command: [TS_BIN, '--stdio'],
      rootDir: CLEAT_CHASERS,
    },
    {
      extensions: ['ts', 'tsx', 'js', 'jsx'],
      command: [TS_BIN, '--stdio'],
      rootDir: TS_FIXTURE,
    },
    {
      extensions: ['ts', 'tsx', 'js', 'jsx'],
      command: [OXLINT_BIN, '--lsp'],
      rootDir: TS_FIXTURE,
      role: 'lint',
    },
    {
      extensions: ['py', 'pyi'],
      command: ['npx', '--yes', '--package', 'pyright', 'pyright-langserver', '--stdio'],
      rootDir: CLEAT_CHASERS,
    },
    {
      extensions: ['sql'],
      command: ['npx', '--yes', '@postgres-language-server/cli', 'lsp-proxy'],
      rootDir: CLEAT_CHASERS,
    },
    {
      extensions: ['rs'],
      command: [process.env.HOME + '/.cargo/bin/rust-analyzer'],
      rootDir: RS_FIXTURE,
    },
  ],
};

interface Check {
  name: string;
  run: () => Promise<string | null>;
}

const checks: Check[] = [];
let client: LSPClient;

function check(name: string, run: () => Promise<string | null>): void {
  checks.push({ name, run });
}

function toolText(result: { content: Array<{ text: string }> }): string {
  return result.content.map((c) => c.text).join('\n');
}

function expectContent(name: string, haystack: string, needle: string): string | null {
  return haystack.includes(needle) ? null : `${name}: expected to contain "${needle}"`;
}

async function warmUntil(
  label: string,
  probe: () => Promise<string>,
  needle: string
): Promise<void> {
  let lastText = '';
  for (let attempt = 0; attempt < 40; attempt++) {
    lastText = await probe();
    if (lastText.includes(needle)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  console.log(`warm-up exhausted for ${label}; last response: ${lastText.slice(0, 160)}`);
}

async function warmServers(): Promise<void> {
  await warmUntil(
    'tsserver (cleat-chasers)',
    () => getHoverTool.handler({ file_path: ENV_TS, line: 1, character: 7 }, client).then(toolText),
    'APP_ENVIRONMENTS'
  );
  await warmUntil(
    'tsserver (fixture)',
    () =>
      getHoverTool.handler({ file_path: LINTME_TS, line: 3, character: 34 }, client).then(toolText),
    'label'
  );
  await warmUntil(
    'pyright',
    () =>
      getHoverTool
        .handler({ file_path: SERVER_PY, line: 267, character: 6 }, client)
        .then(toolText),
    'is_denied_context_path'
  );
  await warmUntil(
    'rust-analyzer',
    () =>
      getHoverTool.handler({ file_path: MAIN_RS, line: 1, character: 5 }, client).then(toolText),
    'add'
  );
}

check('ts hover on env.ts', async () => {
  const text = toolText(
    await getHoverTool.handler({ file_path: ENV_TS, line: 1, character: 7 }, client)
  );
  if (text.startsWith('Error')) return `ts hover: ${text}`;
  return expectContent('ts hover', text, 'APP_ENVIRONMENTS');
});

check('ts find_definition APP_ENVIRONMENTS', async () => {
  const text = toolText(
    await findDefinitionTool.handler({ file_path: ENV_TS, symbol_name: 'APP_ENVIRONMENTS' }, client)
  );
  if (text.startsWith('Error')) return `ts definition: ${text}`;
  return expectContent('ts definition', text, 'env.ts');
});

check('ts completions on fixture', async () => {
  const text = toolText(
    await getCompletionsTool.handler(
      { file_path: LINTME_TS, line: 3, character: 34, limit: 5 },
      client
    )
  );
  if (text.startsWith('Error')) return `ts completions: ${text}`;
  return expectContent('ts completions', text, 'Completions at');
});

check('pyright hover on server.py', async () => {
  const text = toolText(
    await getHoverTool.handler({ file_path: SERVER_PY, line: 267, character: 6 }, client)
  );
  if (text.startsWith('Error')) return `pyright hover: ${text}`;
  return expectContent('pyright hover', text, 'is_denied_context_path');
});

check('pyright completions on server.py', async () => {
  const text = toolText(
    await getCompletionsTool.handler({ file_path: SERVER_PY, line: 268, character: 10 }, client)
  );
  if (text.startsWith('Error')) return `pyright completions: ${text}`;
  return expectContent('pyright completions', text, 'Completions at');
});

check('pyright signature help at call site', async () => {
  const text = toolText(
    await getSignatureHelpTool.handler({ file_path: SERVER_PY, line: 281, character: 39 }, client)
  );
  if (text.startsWith('Error')) return `pyright signature help: ${text}`;
  return expectContent('pyright signature help', text, '(path');
});

check('pyright call hierarchy prepare', async () => {
  const text = toolText(
    await prepareCallHierarchyTool.handler(
      { file_path: SERVER_PY, line: 267, character: 6 },
      client
    )
  );
  if (text.startsWith('Error')) return `pyright call hierarchy: ${text}`;
  return expectContent('pyright call hierarchy', text, 'is_denied_context_path');
});

check('pgls diagnostics on 00_core.sql', async () => {
  const text = toolText(await getDiagnosticsTool.handler({ file_path: CORE_SQL }, client));
  if (text.startsWith('Error')) return `pgls diagnostics: ${text}`;
  return null;
});

check('pgls completions degrade gracefully without DB', async () => {
  const text = toolText(
    await getCompletionsTool.handler({ file_path: CORE_SQL, line: 1, character: 1 }, client)
  );
  if (text.startsWith('Error')) return `pgls completions: ${text}`;
  return null;
});

check('merged diagnostics carry both sources', async () => {
  const text = toolText(await getDiagnosticsTool.handler({ file_path: LINTME_TS }, client));
  if (text.startsWith('Error')) return `merged diagnostics: ${text}`;
  const ts = expectContent('merged diagnostics', text, 'typescript-language-server');
  if (ts) return ts;
  return expectContent('merged diagnostics', text, 'oxlint');
});

check('oxlint quick fix listed with source tag', async () => {
  const text = toolText(
    await getCodeActionsTool.handler(
      { file_path: LINTME_TS, line: 2, character: 1, end_character: 10 },
      client
    )
  );
  if (text.startsWith('Error')) return `oxlint actions: ${text}`;
  return expectContent('oxlint actions', text, 'oxlint}');
});

check('run_code_action applies the oxlint fix', async () => {
  const listed = toolText(
    await getCodeActionsTool.handler(
      { file_path: LINTME_TS, line: 2, character: 1, end_character: 10 },
      client
    )
  );
  const oxlintLine = listed.split('\n').find((line) => line.includes('oxlint}'));
  const match = oxlintLine?.match(/^\d+\.\s+(.+?)(?:\s+\[|\s+\()/);
  if (!match?.[1]) return `oxlint fix apply: no oxlint-tagged action in:\n${listed}`;
  const title = match[1].trim();
  const text = toolText(
    await runCodeActionTool.handler(
      { file_path: LINTME_TS, line: 2, character: 1, end_character: 10, title },
      client
    )
  );
  if (text.startsWith('Error') || text.includes('Failed')) return `oxlint fix apply: ${text}`;
  const content = await Bun.file(LINTME_TS).text();
  return content.includes('debugger') ? 'oxlint fix apply: debugger statement still present' : null;
});

check('ts hover still served by primary on fixture', async () => {
  const text = toolText(
    await getHoverTool.handler({ file_path: LINTME_TS, line: 3, character: 34 }, client)
  );
  if (text.startsWith('Error')) return `fixture hover: ${text}`;
  return expectContent('fixture hover', text, 'label');
});

check('rust hover on add', async () => {
  const text = toolText(
    await getHoverTool.handler({ file_path: MAIN_RS, line: 1, character: 5 }, client)
  );
  if (text.startsWith('Error')) return `rust hover: ${text}`;
  return expectContent('rust hover', text, 'add');
});

check('rust inlay hints decode', async () => {
  const text = toolText(await getInlayHintsTool.handler({ file_path: MAIN_RS }, client));
  if (text.startsWith('Error')) return `rust inlay hints: ${text}`;
  return expectContent('rust inlay hints', text, ': i32');
});

check('rust semantic tokens decode', async () => {
  const text = toolText(await getSemanticTokensTool.handler({ file_path: MAIN_RS }, client));
  if (text.startsWith('Error')) return `rust semantic tokens: ${text}`;
  return expectContent('rust semantic tokens', text, 'Semantic tokens');
});

check('rust type hierarchy degrades explicitly', async () => {
  const text = toolText(
    await getTypeHierarchyTool.handler({ file_path: MAIN_RS, line: 1, character: 5 }, client)
  );
  return expectContent('rust type hierarchy degradation', text, 'does not support type hierarchy');
});

check('rust code action extracts a function', async () => {
  const listed = toolText(
    await getCodeActionsTool.handler(
      { file_path: MAIN_RS, line: 7, character: 20, end_character: 27 },
      client
    )
  );
  const extractLine = listed.split('\n').find((line) => line.includes('Extract into function'));
  if (!extractLine) {
    return `rust actions: no extract action in:\n${listed}`;
  }
  const match = extractLine.match(/^\d+\.\s+(.+?)(?:\s+\[|\s+\()/);
  if (!match?.[1]) {
    return 'rust actions: could not parse extract title';
  }
  const applied = toolText(
    await runCodeActionTool.handler(
      { file_path: MAIN_RS, line: 7, character: 20, end_character: 27, title: match[1] },
      client
    )
  );
  if (applied.startsWith('Error') || applied.includes('Failed')) {
    return `rust apply: ${applied}`;
  }
  const content = await Bun.file(MAIN_RS).text();
  return content.includes('fn fun_name') ? null : 'rust apply: expected extracted function in file';
});

async function main(): Promise<void> {
  await Bun.write(
    LINTME_TS,
    'const label: number = "oops";\ndebugger;\nexport function f() { return label; }\n'
  );
  await Bun.write(
    MAIN_RS,
    'fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n\nfn main() {\n    let total = add(1, 2);\n    println!("{total}");\n}\n'
  );

  const configDir = mkdtempSync(join(tmpdir(), 'cclsp-e2e-config-'));
  const configPath = join(configDir, 'cclsp.json');
  await Bun.write(configPath, JSON.stringify(config));

  client = new LSPClient(configPath);

  await warmServers();

  const failures: string[] = [];
  for (const { name, run } of checks) {
    try {
      const failure = await run();
      if (failure) {
        failures.push(failure);
        console.log(`FAIL ${name}: ${failure}`);
      } else {
        console.log(`PASS ${name}`);
      }
    } catch (error) {
      failures.push(`${name}: threw ${error instanceof Error ? error.message : String(error)}`);
      console.log(`FAIL ${name}: threw ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await client.dispose();
  console.log(`\n${checks.length - failures.length}/${checks.length} checks passed`);
  if (failures.length > 0) {
    process.exit(1);
  }
}

await main();
