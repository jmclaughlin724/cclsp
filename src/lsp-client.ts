import { readFileSync } from 'node:fs';

import { logger } from './logger.js';
import {
  getMergedCapabilities,
  getSemanticTokensLegend,
  serverSupports,
} from './lsp/capabilities.js';
import { loadConfig } from './lsp/config.js';
import {
  getValidSymbolKinds,
  decodeSemanticTokens,
  executeCommand as opsExecuteCommand,
  findDefinition as opsFindDefinition,
  findImplementation as opsFindImplementation,
  findReferences as opsFindReferences,
  findSymbolsByName as opsFindSymbolsByName,
  getCodeActions as opsGetCodeActions,
  getCompletions as opsGetCompletions,
  getDiagnostics as opsGetDiagnostics,
  getInlayHints as opsGetInlayHints,
  getSemanticTokens as opsGetSemanticTokens,
  getSignatureHelp as opsGetSignatureHelp,
  hover as opsHover,
  incomingCalls as opsIncomingCalls,
  outgoingCalls as opsOutgoingCalls,
  prepareCallHierarchy as opsPrepareCallHierarchy,
  prepareTypeHierarchy as opsPrepareTypeHierarchy,
  renameSymbol as opsRenameSymbol,
  resolveCodeAction as opsResolveCodeAction,
  typeHierarchySubtypes as opsTypeHierarchySubtypes,
  typeHierarchySupertypes as opsTypeHierarchySupertypes,
  workspaceSymbol as opsWorkspaceSymbol,
  symbolKindToString,
} from './lsp/operations.js';
import { ServerManager } from './lsp/server-manager.js';
import { selectServersForFile } from './lsp/server-selection.js';
import type {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  CodeAction,
  CompletionItem,
  Config,
  DecodedSemanticToken,
  InlayHint,
  LSPServerConfig,
  Location,
  Position,
  Range,
  ServerDiagnostics,
  ServerState,
  SignatureHelp,
  SourcedCodeAction,
  SymbolInformation,
  SymbolMatch,
  TypeHierarchyItem,
} from './lsp/types.js';
import type { SymbolKind } from './lsp/types.js';
import { uriToPath } from './utils.js';

const WORKSPACE_SYMBOL_STARTUP_TIMEOUT_MS = 5_000;

export class LSPClient {
  private config: Config;
  serverManager = new ServerManager();

  constructor(configPath?: string) {
    this.config = loadConfig(configPath);
  }

  getServerForFile(filePath: string): LSPServerConfig | null {
    return selectServersForFile(this.config.servers, filePath).primary;
  }

  getServerConfigsForFile(filePath: string): LSPServerConfig[] {
    const { primary, lint } = selectServersForFile(this.config.servers, filePath);
    return primary ? [primary, ...lint] : lint;
  }

  async restartServers(extensions?: string[]): Promise<{
    success: boolean;
    restarted: string[];
    failed: string[];
    message: string;
  }> {
    const restarted: string[] = [];
    const failed: string[] = [];

    logger.debug(
      `[restartServers] Request to restart servers for extensions: ${extensions ? extensions.join(', ') : 'all'}\n`
    );

    const serversToRestart: ServerState[] = [];

    for (const serverState of this.serverManager.getRunningServers().values()) {
      if (!extensions || extensions.some((ext) => serverState.config.extensions.includes(ext))) {
        serversToRestart.push(serverState);
      }
    }

    if (serversToRestart.length === 0) {
      const message = extensions
        ? `No LSP servers found for extensions: ${extensions.join(', ')}`
        : 'No LSP servers are currently running';
      return { success: false, restarted: [], failed: [], message };
    }

    for (const state of serversToRestart) {
      const serverDesc = `${state.config.command.join(' ')} (${state.config.extensions.join(', ')})`;

      try {
        await this.serverManager.restartServer(state);

        restarted.push(serverDesc);
        logger.debug(`[restartServers] Successfully restarted: ${serverDesc}\n`);
      } catch (error) {
        failed.push(`${serverDesc}: ${error}`);
        logger.error(`[restartServers] Failed to restart: ${serverDesc}: ${error}\n`);
      }
    }

    const success = failed.length === 0;
    let message: string;

    if (success) {
      message = `Successfully restarted ${restarted.length} LSP server(s)`;
    } else if (restarted.length > 0) {
      message = `Restarted ${restarted.length} server(s), but ${failed.length} failed`;
    } else {
      message = `Failed to restart all ${failed.length} server(s)`;
    }

    return { success, restarted, failed, message };
  }

  async syncFileContent(filePath: string): Promise<void> {
    try {
      const serverStates = await this.getServerStatesForFile(filePath);
      const fileContent = readFileSync(filePath, 'utf-8');

      for (const serverState of serverStates) {
        if (!serverState.documentManager.isOpen(filePath)) {
          await serverState.documentManager.ensureOpen(filePath);
        }
        serverState.documentManager.sendChange(filePath, fileContent);
      }
    } catch (error) {
      logger.error(`[syncFileContent] Failed to sync file ${filePath}: ${error}\n`);
    }
  }

  async getServer(filePath: string): Promise<ServerState> {
    logger.debug(`[getServer] Getting server for file: ${filePath}\n`);

    const serverConfig = this.getServerForFile(filePath);
    if (!serverConfig) {
      throw new Error(`No LSP server configured for file: ${filePath}`);
    }

    logger.debug(`[getServer] Found server config: ${serverConfig.command.join(' ')}\n`);

    return this.serverManager.getServer(serverConfig);
  }

  async getServerStatesForFile(filePath: string): Promise<ServerState[]> {
    const configs = this.getServerConfigsForFile(filePath);
    if (configs.length === 0) {
      throw new Error(`No LSP server configured for file: ${filePath}`);
    }
    return Promise.all(configs.map((config) => this.serverManager.getServer(config)));
  }

  private async getServerStateByDescription(
    filePath: string,
    server: string
  ): Promise<ServerState> {
    const states = await this.getServerStatesForFile(filePath);
    const match = states.find((state) => state.config.command.join(' ') === server);
    if (!match) {
      throw new Error(`Server "${server}" is not available for file: ${filePath}`);
    }
    return match;
  }

  async findDefinition(filePath: string, position: Position): Promise<Location[]> {
    const serverState = await this.getServer(filePath);
    return opsFindDefinition(serverState, filePath, position);
  }

  async findReferences(
    filePath: string,
    position: Position,
    includeDeclaration = true
  ): Promise<Location[]> {
    const serverState = await this.getServer(filePath);
    return opsFindReferences(serverState, filePath, position, includeDeclaration);
  }

  async renameSymbol(
    filePath: string,
    position: Position,
    newName: string
  ): Promise<{
    changes?: Record<string, Array<{ range: { start: Position; end: Position }; newText: string }>>;
  }> {
    const serverState = await this.getServer(filePath);
    return opsRenameSymbol(serverState, filePath, position, newName);
  }

  symbolKindToString(kind: SymbolKind): string {
    return symbolKindToString(kind);
  }

  getValidSymbolKinds(): string[] {
    return getValidSymbolKinds();
  }

  async findSymbolsByName(
    filePath: string,
    symbolName: string,
    symbolKind?: string
  ): Promise<{ matches: SymbolMatch[]; warning?: string }> {
    const serverState = await this.getServer(filePath);
    return opsFindSymbolsByName(serverState, filePath, symbolName, symbolKind);
  }

  async getDiagnostics(filePath: string): Promise<ServerDiagnostics[]> {
    const serverStates = await this.getServerStatesForFile(filePath);
    const results = await Promise.allSettled(
      serverStates.map(async (serverState) => ({
        server: serverState.config?.command?.join(' ') ?? 'unknown',
        diagnostics: await opsGetDiagnostics(serverState, filePath),
      }))
    );

    const merged: ServerDiagnostics[] = [];
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        if (result.value.diagnostics.length > 0) {
          merged.push(result.value);
        }
      } else {
        const server = serverStates[index]?.config?.command?.join(' ') ?? 'unknown';
        logger.error(`[getDiagnostics] Failed for ${server}: ${result.reason}\n`);
      }
    }
    return merged;
  }

  async hover(
    filePath: string,
    position: Position
  ): Promise<{
    contents: string | { kind: string; value: string };
    range?: { start: Position; end: Position };
  } | null> {
    const serverState = await this.getServer(filePath);
    return opsHover(serverState, filePath, position);
  }

  async workspaceSymbol(query: string): Promise<SymbolInformation[]> {
    const symbolResults = await Promise.allSettled(
      this.config.servers.map(async (serverConfig) => {
        let startupTimeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const serverState = await Promise.race([
            this.serverManager.getServer(serverConfig),
            new Promise<never>((_, reject) => {
              startupTimeout = setTimeout(
                () =>
                  reject(
                    new Error(
                      `LSP server startup timed out after ${WORKSPACE_SYMBOL_STARTUP_TIMEOUT_MS}ms`
                    )
                  ),
                WORKSPACE_SYMBOL_STARTUP_TIMEOUT_MS
              );
            }),
          ]);
          return await opsWorkspaceSymbol(serverState, query);
        } finally {
          if (startupTimeout) {
            clearTimeout(startupTimeout);
          }
        }
      })
    );
    const symbols: SymbolInformation[] = [];

    for (const [index, result] of symbolResults.entries()) {
      if (result.status === 'fulfilled') {
        symbols.push(...result.value);
        continue;
      }

      const serverConfig = this.config.servers[index];
      logger.error(
        `[workspaceSymbol] Failed for ${serverConfig?.command.join(' ') ?? 'configured server'}: ${result.reason}\n`
      );
    }

    return symbols;
  }

  async findImplementation(filePath: string, position: Position): Promise<Location[]> {
    const serverState = await this.getServer(filePath);
    return opsFindImplementation(serverState, filePath, position);
  }

  async getServerCapabilities(filePath: string): Promise<Record<string, unknown>> {
    const serverState = await this.getServer(filePath);
    await serverState.initializationPromise;
    return getMergedCapabilities(serverState);
  }

  async serverSupportsCapability(filePath: string, capability: string): Promise<boolean> {
    const serverState = await this.getServer(filePath);
    await serverState.initializationPromise;
    return serverSupports(serverState, capability);
  }

  async prepareCallHierarchy(filePath: string, position: Position): Promise<CallHierarchyItem[]> {
    const serverState = await this.getServer(filePath);
    return opsPrepareCallHierarchy(serverState, filePath, position);
  }

  async getCompletions(filePath: string, position: Position): Promise<CompletionItem[]> {
    const serverState = await this.getServer(filePath);
    return opsGetCompletions(serverState, filePath, position);
  }

  async getSignatureHelp(filePath: string, position: Position): Promise<SignatureHelp | null> {
    const serverState = await this.getServer(filePath);
    return opsGetSignatureHelp(serverState, filePath, position);
  }

  async getCodeActions(filePath: string, range: Range): Promise<SourcedCodeAction[]> {
    const serverStates = await this.getServerStatesForFile(filePath);
    const results = await Promise.allSettled(
      serverStates.map(async (serverState) => {
        const actions = await opsGetCodeActions(serverState, filePath, range);
        const server = serverState.config?.command?.join(' ') ?? 'unknown';
        return actions.map((action) => ({ server, action }));
      })
    );

    const merged: SourcedCodeAction[] = [];
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        merged.push(...result.value);
      } else {
        const server = serverStates[index]?.config?.command?.join(' ') ?? 'unknown';
        logger.error(`[getCodeActions] Failed for ${server}: ${result.reason}\n`);
      }
    }
    return merged;
  }

  async resolveCodeAction(
    server: string,
    filePath: string,
    action: CodeAction
  ): Promise<CodeAction> {
    const serverState = await this.getServerStateByDescription(filePath, server);
    return opsResolveCodeAction(serverState, action);
  }

  async executeCommand(
    server: string,
    filePath: string,
    command: string,
    args?: unknown[]
  ): Promise<unknown> {
    const serverState = await this.getServerStateByDescription(filePath, server);
    return opsExecuteCommand(serverState, command, args);
  }

  async anyServerSupportsCapability(filePath: string, capability: string): Promise<boolean> {
    const serverStates = await this.getServerStatesForFile(filePath);
    for (const serverState of serverStates) {
      await serverState.initializationPromise;
      if (serverSupports(serverState, capability)) {
        return true;
      }
    }
    return false;
  }

  async getInlayHints(filePath: string, range: Range): Promise<InlayHint[]> {
    const serverState = await this.getServer(filePath);
    return opsGetInlayHints(serverState, filePath, range);
  }

  async getSemanticTokens(filePath: string, range?: Range): Promise<DecodedSemanticToken[] | null> {
    const serverState = await this.getServer(filePath);
    const capabilities = getMergedCapabilities(serverState);
    const legend = getSemanticTokensLegend(capabilities);
    if (!legend) {
      return null;
    }

    const result = await opsGetSemanticTokens(serverState, filePath, range);
    if (!result) {
      return null;
    }
    return decodeSemanticTokens(result.data, legend);
  }

  async prepareTypeHierarchy(filePath: string, position: Position): Promise<TypeHierarchyItem[]> {
    const serverState = await this.getServer(filePath);
    return opsPrepareTypeHierarchy(serverState, filePath, position);
  }

  async typeHierarchySupertypes(item: TypeHierarchyItem): Promise<TypeHierarchyItem[]> {
    const serverState = await this.getServer(uriToPath(item.uri));
    return opsTypeHierarchySupertypes(serverState, item);
  }

  async typeHierarchySubtypes(item: TypeHierarchyItem): Promise<TypeHierarchyItem[]> {
    const serverState = await this.getServer(uriToPath(item.uri));
    return opsTypeHierarchySubtypes(serverState, item);
  }

  async describeServerForFile(filePath: string): Promise<string> {
    const serverState = await this.getServer(filePath);
    return serverState.config.command.join(' ');
  }

  async incomingCalls(item: CallHierarchyItem): Promise<CallHierarchyIncomingCall[]> {
    const filePath = uriToPath(item.uri);
    const serverState = await this.getServer(filePath);
    return opsIncomingCalls(serverState, item);
  }

  async outgoingCalls(item: CallHierarchyItem): Promise<CallHierarchyOutgoingCall[]> {
    const filePath = uriToPath(item.uri);
    const serverState = await this.getServer(filePath);
    return opsOutgoingCalls(serverState, item);
  }

  dispose(): Promise<void> {
    return this.serverManager.dispose();
  }
}
