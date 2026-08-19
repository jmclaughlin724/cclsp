export type {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  CodeAction,
  CodeDescription,
  Command,
  CompletionItem,
  CompletionList,
  Config,
  DecodedSemanticToken,
  DefinitionResult,
  Diagnostic,
  DiagnosticRelatedInformation,
  DocumentDiagnosticReport,
  DocumentSymbol,
  InlayHint,
  LSPError,
  LSPLocation,
  LSPServerConfig,
  Location,
  MarkupContent,
  ParameterInformation,
  Position,
  Range,
  ReferenceResult,
  SemanticTokens,
  SemanticTokensLegend,
  ServerDiagnostics,
  SignatureHelp,
  SignatureInformation,
  SourcedCodeAction,
  SymbolInformation,
  SymbolMatch,
  SymbolSearchParams,
  TextEdit,
  TypeHierarchyItem,
  WorkspaceEdit,
} from '../types.js';
export { DiagnosticSeverity, DiagnosticTag, SymbolKind, SymbolTag } from '../types.js';

import type { ChildProcess } from 'node:child_process';

import type { Diagnostic, LSPError, LSPServerConfig } from '../types.js';

export interface LSPMessage {
  jsonrpc: string;
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: LSPError;
}

export interface ServerState {
  process: ChildProcess;
  transport: {
    sendRequest(method: string, params: unknown, timeout?: number): Promise<unknown>;
    sendMessage(message: LSPMessage): void;
    sendNotification(method: string, params: unknown): void;
    rejectAllPending(reason: string): void;
  };
  documentManager: {
    ensureOpen(filePath: string): Promise<boolean>;
    sendChange(filePath: string, text: string): void;
    isOpen(filePath: string): boolean;
    getVersion(filePath: string): number;
  };
  initialized: boolean;
  initializationPromise: Promise<void>;
  startTime: number;
  config: LSPServerConfig;
  restartTimer?: NodeJS.Timeout;
  initializationResolve?: () => void;
  diagnosticsCache: {
    update(uri: string, items: Diagnostic[], version?: number): void;
    get(uri: string): Diagnostic[] | undefined;
    waitForIdle(
      uri: string,
      options?: {
        maxWaitTime?: number;
        idleTime?: number;
        checkInterval?: number;
      }
    ): Promise<void>;
  };
  adapter?: ServerAdapter;

  capabilities?: Record<string, unknown>;

  dynamicCapabilities?: Map<string, unknown>;
}

export interface ServerAdapter {
  readonly name: string;

  matches(config: LSPServerConfig): boolean;

  customizeInitializeParams?(params: InitializeParams): InitializeParams;

  handleNotification?(method: string, params: unknown, state: ServerState): boolean;

  handleRequest?(
    method: string,
    params: unknown,
    state: Pick<ServerState, 'config'>
  ): Promise<unknown>;

  getTimeout?(method: string): number | undefined;

  isCommandAllowed?(command: string): boolean;
}

export interface InitializeParams {
  processId: number | null;
  clientInfo: { name: string; version: string };
  capabilities: unknown;
  rootUri: string;
  workspaceFolders: Array<{ uri: string; name: string }>;
  initializationOptions?: unknown;
}
