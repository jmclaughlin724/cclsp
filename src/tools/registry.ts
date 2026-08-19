import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import type { LSPClient } from '../lsp-client.js';

export type ToolClient = Pick<
  LSPClient,
  | 'getDiagnostics'
  | 'hover'
  | 'findDefinition'
  | 'findReferences'
  | 'findImplementation'
  | 'findSymbolsByName'
  | 'workspaceSymbol'
  | 'symbolKindToString'
  | 'prepareCallHierarchy'
  | 'incomingCalls'
  | 'outgoingCalls'
  | 'getSignatureHelp'
  | 'prepareTypeHierarchy'
  | 'typeHierarchySupertypes'
  | 'typeHierarchySubtypes'
  | 'renameSymbol'
  | 'getCompletions'
  | 'getInlayHints'
  | 'restartServers'
  | 'getSemanticTokens'
  | 'getCodeActions'
  | 'executeCommand'
  | 'getServerCapabilities'
  | 'resolveCodeAction'
  | 'serverSupportsCapability'
  | 'anyServerSupportsCapability'
  | 'describeServerForFile'
  | 'syncFileContent'
>;

export function makeToolClient(partial: Partial<ToolClient> = {}): ToolClient {
  const noop = async (): Promise<never> => {
    throw new Error('ToolClient method not stubbed in this test');
  };
  return {
    getDiagnostics: partial.getDiagnostics ?? noop,
    hover: partial.hover ?? noop,
    findDefinition: partial.findDefinition ?? noop,
    findReferences: partial.findReferences ?? noop,
    findImplementation: partial.findImplementation ?? noop,
    findSymbolsByName: partial.findSymbolsByName ?? noop,
    workspaceSymbol: partial.workspaceSymbol ?? noop,
    symbolKindToString: partial.symbolKindToString ?? ((kind: number) => String(kind)),
    prepareCallHierarchy: partial.prepareCallHierarchy ?? noop,
    incomingCalls: partial.incomingCalls ?? noop,
    outgoingCalls: partial.outgoingCalls ?? noop,
    getSignatureHelp: partial.getSignatureHelp ?? noop,
    prepareTypeHierarchy: partial.prepareTypeHierarchy ?? noop,
    typeHierarchySupertypes: partial.typeHierarchySupertypes ?? noop,
    typeHierarchySubtypes: partial.typeHierarchySubtypes ?? noop,
    renameSymbol: partial.renameSymbol ?? noop,
    getCompletions: partial.getCompletions ?? noop,
    getInlayHints: partial.getInlayHints ?? noop,
    restartServers: partial.restartServers ?? noop,
    getSemanticTokens: partial.getSemanticTokens ?? noop,
    getCodeActions: partial.getCodeActions ?? noop,
    executeCommand: partial.executeCommand ?? noop,
    getServerCapabilities: partial.getServerCapabilities ?? noop,
    resolveCodeAction: partial.resolveCodeAction ?? noop,
    serverSupportsCapability: partial.serverSupportsCapability ?? noop,
    anyServerSupportsCapability: partial.anyServerSupportsCapability ?? noop,
    describeServerForFile: partial.describeServerForFile ?? noop,
    syncFileContent: partial.syncFileContent ?? noop,
  };
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, client: ToolClient) => Promise<ToolResult>;
}

export type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

export function registerTools(server: Server, tools: ToolDefinition[], client: LSPClient): void {
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    };
  });

  const toolMap = new Map(tools.map((t) => [t.name, t]));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      const tool = toolMap.get(name);
      if (!tool) {
        throw new Error(`Unknown tool: ${name}`);
      }
      return await tool.handler(args ?? {}, client);
    } catch (error) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  });
}
