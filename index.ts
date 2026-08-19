#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { logger } from './src/logger.js';
import { LSPClient } from './src/lsp-client.js';
import { codeActionTools } from './src/tools/code-actions.js';
import { completionTools } from './src/tools/completion.js';
import { diagnosticsTools } from './src/tools/diagnostics.js';
import { hoverTools } from './src/tools/hover.js';
import { inlayHintTools } from './src/tools/inlay-hints.js';
import { navigationTools } from './src/tools/navigation.js';
import { pythonRefactorTools } from './src/tools/python-refactor.js';
import { refactoringTools } from './src/tools/refactoring.js';
import { registerTools } from './src/tools/registry.js';
import { semanticTokenTools } from './src/tools/semantic-tokens.js';
import { serverTools } from './src/tools/server.js';
import { signatureHelpTools } from './src/tools/signature-help.js';
import { symbolTools } from './src/tools/symbols.js';
import { typeHierarchyTools } from './src/tools/type-hierarchy.js';
import { VERSION } from './src/version.js';
import { ropeWorker } from './src/workers/rope-worker.js';

const args = process.argv.slice(2);
if (args.length > 0) {
  const subcommand = args[0];

  if (subcommand === 'setup') {
    const { main } = await import('./src/setup.js');
    await main();
    process.exit(0);
  } else {
    console.error(`Unknown subcommand: ${subcommand}`);
    console.error('Available subcommands:');
    console.error('  setup    Configure cclsp for your project');
    console.error('');
    console.error('Run without arguments to start the MCP server.');
    process.exit(1);
  }
}

const lspClient = new LSPClient();

const server = new Server(
  {
    name: 'cclsp',
    version: VERSION,
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

const allTools = [
  ...navigationTools,
  ...refactoringTools,
  ...diagnosticsTools,
  ...hoverTools,
  ...symbolTools,
  ...serverTools,
  ...completionTools,
  ...signatureHelpTools,
  ...codeActionTools,
  ...inlayHintTools,
  ...semanticTokenTools,
  ...typeHierarchyTools,
  ...pythonRefactorTools,
];

registerTools(server, allTools, lspClient);

const FORCE_EXIT_TIMEOUT_MS = 5000;
const SHUTDOWN_SIGNALS = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const;
const signalHandlers = new Map<NodeJS.Signals, () => void>();
let shutdownPromise: Promise<void> | undefined;

function shutdown(reason: string, exitCode = 0, closeServer = true): Promise<void> {
  if (shutdownPromise) {
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
    return shutdownPromise;
  }

  process.exitCode = exitCode;
  logger.info(`Shutting down cclsp: ${reason}\n`);
  const forceExitTimer = setTimeout(() => {
    process.exit(process.exitCode ?? exitCode);
  }, FORCE_EXIT_TIMEOUT_MS);
  forceExitTimer.unref();

  shutdownPromise = (async () => {
    await Promise.allSettled([lspClient.dispose(), ropeWorker.dispose()]);
    if (closeServer) {
      await server.close();
    }
  })().finally(() => {
    clearTimeout(forceExitTimer);
    for (const [signal, handler] of signalHandlers) {
      process.off(signal, handler);
    }
    signalHandlers.clear();
  });

  return shutdownPromise;
}

server.onclose = () => {
  void shutdown('MCP transport closed', 0, false);
};

process.stdin.once('end', () => {
  void shutdown('stdin ended');
});

process.stdin.once('close', () => {
  void shutdown('stdin closed');
});

process.stdin.once('error', (error) => {
  logger.error(`stdin error: ${error}\n`);
  void shutdown('stdin error', 1);
});

for (const signal of SHUTDOWN_SIGNALS) {
  const handler = () => {
    void shutdown(signal);
  };
  signalHandlers.set(signal, handler);
  process.on(signal, handler);
}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info('CCLSP Server running on stdio\n');
}

void main().catch(async (error) => {
  logger.error(`Server error: ${error}\n`);
  await shutdown('server error', 1);
});
