import type { SemanticTokensLegend } from '../types.js';
import { isRecord } from '../utils.js';
import type { ServerState } from './types.js';

const METHOD_TO_CAPABILITY: Record<string, string> = {
  'textDocument/completion': 'completionProvider',
  'textDocument/signatureHelp': 'signatureHelpProvider',
  'textDocument/codeAction': 'codeActionProvider',
  'textDocument/inlayHint': 'inlayHintProvider',
  'textDocument/semanticTokens': 'semanticTokensProvider',
  'textDocument/prepareCallHierarchy': 'callHierarchyProvider',
  'textDocument/prepareTypeHierarchy': 'typeHierarchyProvider',
  'textDocument/hover': 'hoverProvider',
  'textDocument/definition': 'definitionProvider',
  'textDocument/typeDefinition': 'typeDefinitionProvider',
  'textDocument/implementation': 'implementationProvider',
  'textDocument/references': 'referencesProvider',
  'textDocument/rename': 'renameProvider',
  'textDocument/documentSymbol': 'documentSymbolProvider',
  'textDocument/formatting': 'documentFormattingProvider',
  'textDocument/diagnostic': 'diagnosticProvider',
  'workspace/symbol': 'workspaceSymbolProvider',
  'workspace/executeCommand': 'executeCommandProvider',
};

type CapabilityState = Pick<ServerState, 'capabilities' | 'dynamicCapabilities'>;

export function getSemanticTokensLegend(
  capabilities: Record<string, unknown>
): SemanticTokensLegend | null {
  const provider = capabilities.semanticTokensProvider;
  if (!isRecord(provider) || !isRecord(provider.legend)) {
    return null;
  }
  const tokenTypes = Array.isArray(provider.legend.tokenTypes)
    ? provider.legend.tokenTypes.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const tokenModifiers = Array.isArray(provider.legend.tokenModifiers)
    ? provider.legend.tokenModifiers.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return { tokenTypes, tokenModifiers };
}

export function serverSupports(state: CapabilityState, capability: string): boolean {
  const staticValue = state.capabilities?.[capability];
  if (staticValue !== undefined && staticValue !== null && staticValue !== false) {
    return true;
  }
  if (state.dynamicCapabilities) {
    for (const [method, key] of Object.entries(METHOD_TO_CAPABILITY)) {
      if (key === capability && state.dynamicCapabilities.has(method)) {
        return true;
      }
    }
  }
  return false;
}

export function getMergedCapabilities(state: CapabilityState): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...state.capabilities };
  if (state.dynamicCapabilities) {
    for (const [method, options] of state.dynamicCapabilities) {
      const key = METHOD_TO_CAPABILITY[method];
      if (key && merged[key] === undefined) {
        merged[key] = options ?? true;
      }
    }
  }
  return merged;
}
