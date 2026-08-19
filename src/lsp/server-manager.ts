import { spawn } from 'node:child_process';

import { logger } from '../logger.js';
import { isRecord, pathToUri } from '../utils.js';
import { VERSION } from '../version.js';
import { adapterRegistry } from './adapters/registry.js';
import { DiagnosticsCache } from './diagnostics.js';
import { DocumentManager } from './document-manager.js';
import { JsonRpcTransport } from './json-rpc.js';
import { terminateProcessTree } from './process-tree.js';
import { handleReverseNotification, handleReverseRequest } from './reverse-requests.js';
import type {
  Diagnostic,
  InitializeParams,
  LSPMessage,
  LSPServerConfig,
  ServerState,
} from './types.js';

interface ServerStartup {
  state: ServerState;
  ready: Promise<ServerState>;
}

function isDiagnosticLike(value: unknown): value is Diagnostic {
  return isRecord(value) && isRecord(value.range) && typeof value.message === 'string';
}

function parseCapabilities(initializeResult: unknown): Record<string, unknown> {
  if (isRecord(initializeResult) && isRecord(initializeResult.capabilities)) {
    return initializeResult.capabilities;
  }
  return {};
}

function parsePublishDiagnosticsParams(
  params: unknown
): { uri: string; diagnostics: Diagnostic[]; version?: number } | null {
  if (!isRecord(params) || typeof params.uri !== 'string') {
    return null;
  }
  const diagnostics = Array.isArray(params.diagnostics)
    ? params.diagnostics.filter(isDiagnosticLike)
    : [];
  return typeof params.version === 'number'
    ? { uri: params.uri, diagnostics, version: params.version }
    : { uri: params.uri, diagnostics };
}

export class ServerManager {
  private readonly servers: Map<string, ServerState> = new Map();
  private readonly serversStarting: Map<string, ServerStartup> = new Map();
  private readonly serversStopping: WeakMap<ServerState, Promise<void>> = new WeakMap();
  private disposePromise: Promise<void> | undefined;
  private disposed = false;

  async getServer(serverConfig: LSPServerConfig): Promise<ServerState> {
    if (this.disposed) {
      throw new Error('Cannot start an LSP server while cclsp is shutting down');
    }

    const key = JSON.stringify(serverConfig);

    if (this.servers.has(key)) {
      logger.debug('[DEBUG getServer] Using existing server instance\n');
      const server = this.servers.get(key);
      if (!server) {
        throw new Error('Server exists in map but is undefined');
      }
      return server;
    }

    const existingStartup = this.serversStarting.get(key);
    if (existingStartup) {
      logger.debug('[DEBUG getServer] Waiting for server startup in progress\n');
      return existingStartup.ready;
    }

    logger.debug('[DEBUG getServer] Starting new server instance\n');
    const spawnedServer = this.startServer(serverConfig);
    const ready = spawnedServer.ready
      .then(async (serverState) => {
        if (this.disposed) {
          await this.stopServer(serverState);
          throw new Error('LSP server startup was cancelled because cclsp is shutting down');
        }
        this.servers.set(key, serverState);
        logger.debug('[DEBUG getServer] Server started and cached\n');
        return serverState;
      })
      .finally(() => {
        this.serversStarting.delete(key);
      });
    this.serversStarting.set(key, { state: spawnedServer.state, ready });
    return ready;
  }

  getRunningServers(): Map<string, ServerState> {
    return this.servers;
  }

  dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }

    this.disposed = true;
    this.disposePromise = (async () => {
      const startingServers = [...this.serversStarting.values()];
      const serversToStop = new Set([
        ...this.servers.values(),
        ...startingServers.map(({ state }) => state),
      ]);
      await Promise.allSettled(
        [...serversToStop].map((serverState) => this.stopServer(serverState))
      );
      await Promise.allSettled(startingServers.map(({ ready }) => ready));
      this.servers.clear();
      this.serversStarting.clear();
    })();

    return this.disposePromise;
  }

  private isPylspServer(serverConfig: LSPServerConfig): boolean {
    return serverConfig.command.some((cmd) => cmd.includes('pylsp'));
  }

  private startServer(serverConfig: LSPServerConfig): ServerStartup {
    const [command, ...args] = serverConfig.command;
    if (!command) {
      throw new Error('No command specified in server config');
    }
    const childProcess = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: serverConfig.rootDir || process.cwd(),
      detached: process.platform !== 'win32',
    });

    let initializationResolve: (() => void) | undefined;
    const initializationPromise = new Promise<void>((resolve) => {
      initializationResolve = resolve;
    });

    const adapter = adapterRegistry.getAdapter(serverConfig);
    if (adapter) {
      logger.info(
        `Using adapter "${adapter.name}" for server: ${serverConfig.command.join(' ')}\n`
      );
    }

    const transport = new JsonRpcTransport(childProcess, (message: LSPMessage) => {
      this.handleMessage(message, serverState);
    });

    const documentManager = new DocumentManager(transport);
    const diagnosticsCache = new DiagnosticsCache();

    const serverState: ServerState = {
      process: childProcess,
      transport,
      documentManager,
      initialized: false,
      initializationPromise,
      startTime: Date.now(),
      config: serverConfig,
      restartTimer: undefined,
      diagnosticsCache,
      adapter,
    };

    serverState.initializationResolve = initializationResolve;

    childProcess.stderr?.on('data', (data: Buffer) => {
      process.stderr.write(data);
    });

    childProcess.on('exit', (code, signal) => {
      const key = JSON.stringify(serverConfig);
      const desc = serverConfig.command.join(' ');
      const wasIntentional = !this.servers.has(key);

      if (!wasIntentional) {
        logger.warn(`LSP server exited unexpectedly: ${desc} (code: ${code}, signal: ${signal})\n`);
      } else {
        logger.debug(`LSP server exited: ${desc} (code: ${code}, signal: ${signal})\n`);
      }

      transport.rejectAllPending(`LSP server process exited (code: ${code}, signal: ${signal})`);

      if (serverState.restartTimer) {
        clearTimeout(serverState.restartTimer);
        serverState.restartTimer = undefined;
      }
      this.servers.delete(key);
      void this.stopServer(serverState).catch((error) => {
        logger.error(`Failed to clean up exited LSP server tree for ${desc}: ${error}\n`);
      });
    });

    childProcess.on('error', (error) => {
      const key = JSON.stringify(serverConfig);
      const desc = serverConfig.command.join(' ');
      logger.error(`LSP server process error: ${desc}: ${error}\n`);

      transport.rejectAllPending(`LSP server process error: ${error.message}`);
      this.servers.delete(key);
    });

    const initializeParams: InitializeParams = {
      processId: childProcess.pid || null,
      clientInfo: { name: 'cclsp', version: VERSION },
      capabilities: {
        textDocument: {
          synchronization: {
            didOpen: true,
            didChange: true,
            didClose: true,
          },
          definition: { linkSupport: false },
          typeDefinition: {},
          implementation: {},
          references: {
            includeDeclaration: true,
            dynamicRegistration: false,
          },
          rename: { prepareSupport: true },
          callHierarchy: {},
          typeHierarchy: {},
          documentSymbol: {
            symbolKind: {
              valueSet: [
                1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
                24, 25, 26,
              ],
            },
            hierarchicalDocumentSymbolSupport: true,
          },
          completion: {
            completionItem: {
              snippetSupport: true,
              labelDetailsSupport: true,
              resolveSupport: {
                properties: ['documentation', 'detail', 'additionalTextEdits'],
              },
            },
            completionItemKind: {
              valueSet: [
                1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
                24, 25,
              ],
            },
            contextSupport: true,
          },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          signatureHelp: {
            signatureInformation: {
              parameterInformation: { labelOffsetSupport: true },
              activeParameterSupport: true,
            },
          },
          codeAction: {
            codeActionLiteralSupport: {
              codeActionKind: {
                valueSet: [
                  '',
                  'quickfix',
                  'refactor',
                  'refactor.extract',
                  'refactor.inline',
                  'refactor.rewrite',
                  'source',
                  'source.organizeImports',
                  'source.fixAll',
                ],
              },
            },
            resolveSupport: { properties: ['edit', 'command'] },
            dataSupport: true,
          },
          inlayHint: {},
          semanticTokens: {
            requests: { full: { delta: false }, range: true },
            tokenTypes: [
              'namespace',
              'type',
              'class',
              'enum',
              'interface',
              'struct',
              'typeParameter',
              'parameter',
              'variable',
              'property',
              'enumMember',
              'event',
              'function',
              'method',
              'macro',
              'keyword',
              'modifier',
              'comment',
              'string',
              'number',
              'regexp',
              'operator',
              'decorator',
            ],
            tokenModifiers: [
              'declaration',
              'definition',
              'readonly',
              'static',
              'deprecated',
              'abstract',
              'async',
              'modification',
              'documentation',
              'defaultLibrary',
            ],
            formats: ['relative'],
          },
          publishDiagnostics: { relatedInformation: true },
          formatting: {},
          diagnostic: {
            dynamicRegistration: false,
            relatedDocumentSupport: false,
          },
        },
        workspace: {
          workspaceEdit: {
            documentChanges: true,
          },
          workspaceFolders: true,
          configuration: true,
          executeCommand: {},
          symbol: {},
        },
        window: {
          workDoneProgress: true,
        },
      },
      rootUri: pathToUri(serverConfig.rootDir || process.cwd()),
      workspaceFolders: [
        {
          uri: pathToUri(serverConfig.rootDir || process.cwd()),
          name: 'workspace',
        },
      ],
    };

    if (serverConfig.initializationOptions !== undefined) {
      initializeParams.initializationOptions = serverConfig.initializationOptions;
    } else if (this.isPylspServer(serverConfig)) {
      initializeParams.initializationOptions = {
        settings: {
          pylsp: {
            plugins: {
              jedi_completion: { enabled: true },
              jedi_definition: { enabled: true },
              jedi_hover: { enabled: true },
              jedi_references: { enabled: true },
              jedi_signature_help: { enabled: true },
              jedi_symbols: { enabled: true },
              pylint: { enabled: false },
              pycodestyle: { enabled: false },
              pyflakes: { enabled: false },
              yapf: { enabled: false },
              rope_completion: { enabled: false },
            },
          },
        },
      };
    }

    const ready = (async (): Promise<ServerState> => {
      try {
        const finalParams = adapter?.customizeInitializeParams
          ? adapter.customizeInitializeParams(initializeParams)
          : initializeParams;

        const initializeResult = await transport.sendRequest('initialize', finalParams);
        serverState.capabilities = parseCapabilities(initializeResult);

        transport.sendNotification('initialized', {});

        const INITIALIZATION_TIMEOUT = 3000;
        try {
          await Promise.race([
            initializationPromise,
            new Promise<void>((_, reject) =>
              setTimeout(() => reject(new Error('Initialization timeout')), INITIALIZATION_TIMEOUT)
            ),
          ]);
        } catch (error) {
          logger.debug(
            `[DEBUG startServer] Initialization timeout or failed for ${serverConfig.command.join(' ')}, proceeding anyway: ${error}\n`
          );
          serverState.initialized = true;
          if (serverState.initializationResolve) {
            serverState.initializationResolve();
            serverState.initializationResolve = undefined;
          }
        }

        this.setupRestartTimer(serverState);

        return serverState;
      } catch (error) {
        await this.stopServer(serverState);
        throw error;
      }
    })();

    return { state: serverState, ready };
  }

  private handleMessage(message: LSPMessage, serverState?: ServerState) {
    if (!message.method || !serverState) {
      return;
    }

    if (message.id !== undefined) {
      void this.respondToServerRequest(message.method, message.id, message.params, serverState);
      return;
    }

    if (handleReverseNotification(message.method)) {
      return;
    }

    const { adapter } = serverState;
    if (adapter?.handleNotification) {
      const handled = adapter.handleNotification(message.method, message.params, serverState);
      if (handled) {
        return;
      }
    }

    if (message.method === 'initialized') {
      logger.debug('[DEBUG handleMessage] Received initialized notification from server\n');
      serverState.initialized = true;

      const resolve = serverState.initializationResolve;
      if (resolve) {
        resolve();
        serverState.initializationResolve = undefined;
      }
    } else if (message.method === 'textDocument/publishDiagnostics') {
      const params = parsePublishDiagnosticsParams(message.params);
      if (params?.uri) {
        logger.debug(
          `[DEBUG handleMessage] Received publishDiagnostics for ${params.uri} with ${params.diagnostics?.length || 0} diagnostics${params.version !== undefined ? ` (version: ${params.version})` : ''}\n`
        );
        serverState.diagnosticsCache.update(params.uri, params.diagnostics || [], params.version);
      }
    }
  }

  private async respondToServerRequest(
    method: string,
    id: number,
    params: unknown,
    serverState: ServerState
  ): Promise<void> {
    const respond = (result: unknown) => {
      serverState.transport.sendMessage({ jsonrpc: '2.0', id, result });
    };

    try {
      const generic = await handleReverseRequest(method, params, serverState);
      if (generic.handled) {
        respond(generic.result ?? null);
        return;
      }
    } catch (error) {
      logger.error(`[respondToServerRequest] Generic handler failed for ${method}: ${error}\n`);
      respond(null);
      return;
    }

    const { adapter } = serverState;
    if (adapter?.handleRequest) {
      adapter
        .handleRequest(method, params, serverState)
        .then((result) => respond(result ?? null))
        .catch((error) => {
          logger.debug(
            `[respondToServerRequest] Adapter did not handle request: ${method} - ${error}\n`
          );
          respond(null);
        });
      return;
    }

    logger.debug(
      `[respondToServerRequest] No handler for server request: ${method}; responding with default\n`
    );
    respond(this.defaultResponseFor(method, params));
  }

  private defaultResponseFor(method: string, params: unknown): unknown {
    if (method === 'workspace/configuration') {
      const items = isRecord(params) && Array.isArray(params.items) ? params.items : [];
      return items.map(() => null);
    }
    return null;
  }

  setupRestartTimer(serverState: ServerState): void {
    if (serverState.config.restartInterval && serverState.config.restartInterval > 0) {
      const minInterval = 0.1;
      const actualInterval = Math.max(serverState.config.restartInterval, minInterval);
      const intervalMs = actualInterval * 60 * 1000;

      logger.debug(
        `[DEBUG setupRestartTimer] Setting up restart timer for ${actualInterval} minutes\n`
      );

      serverState.restartTimer = setTimeout(() => {
        void this.restartServer(serverState).catch((error) => {
          logger.error(`[restartServer] Failed to restart LSP server: ${error}\n`);
        });
      }, intervalMs);
    }
  }

  async restartServer(serverState: ServerState): Promise<ServerState> {
    if (this.disposed) {
      throw new Error('Cannot restart an LSP server while cclsp is shutting down');
    }

    logger.info(
      `[DEBUG restartServer] Restarting LSP server for ${serverState.config.command.join(' ')}\n`
    );

    await this.stopServer(serverState);
    const newServerState = await this.getServer(serverState.config);
    logger.info(
      `[DEBUG restartServer] Successfully restarted LSP server for ${serverState.config.command.join(' ')}\n`
    );
    return newServerState;
  }

  private stopServer(serverState: ServerState): Promise<void> {
    const existingStop = this.serversStopping.get(serverState);
    if (existingStop) {
      return existingStop;
    }

    const stopPromise = (async () => {
      if (serverState.restartTimer) {
        clearTimeout(serverState.restartTimer);
        serverState.restartTimer = undefined;
      }

      this.servers.delete(JSON.stringify(serverState.config));
      await terminateProcessTree(
        serverState.process,
        async () => {
          try {
            await serverState.transport.sendRequest('shutdown', null, 500);
          } catch (error) {
            logger.debug(
              `[stopServer] LSP shutdown request failed for ${serverState.config.command.join(' ')}: ${error}\n`
            );
          }
        },
        () => serverState.transport.sendNotification('exit', null)
      );
      serverState.transport.rejectAllPending('LSP server stopped');
    })();

    this.serversStopping.set(serverState, stopPromise);
    return stopPromise;
  }
}
