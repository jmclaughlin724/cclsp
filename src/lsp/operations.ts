import { readFileSync } from 'node:fs';

import { logger } from '../logger.js';
import { isRecord, pathToUri } from '../utils.js';
import type {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  CodeAction,
  Command,
  CompletionItem,
  DecodedSemanticToken,
  Diagnostic,
  DocumentSymbol,
  InlayHint,
  LSPLocation,
  Location,
  Position,
  Range,
  SemanticTokens,
  SemanticTokensLegend,
  ServerState,
  SignatureHelp,
  SymbolInformation,
  SymbolMatch,
  TextEdit,
  TypeHierarchyItem,
} from './types.js';
import { SymbolKind } from './types.js';

function hasStringLabel(value: unknown): value is CompletionItem {
  return isRecord(value) && typeof value.label === 'string';
}

async function prepareOp(
  serverState: ServerState,
  method: string,
  filePath?: string
): Promise<number> {
  await serverState.initializationPromise;
  if (filePath !== undefined) {
    await serverState.documentManager.ensureOpen(filePath);
  }
  return serverState.adapter?.getTimeout?.(method) ?? 30000;
}

function isLocation(value: unknown): value is Location {
  return isRecord(value) && typeof value.uri === 'string' && isRecord(value.range);
}

function isTextEdit(value: unknown): value is TextEdit {
  return isRecord(value) && isRecord(value.range) && typeof value.newText === 'string';
}

function isSymbolInformationLike(value: unknown): value is SymbolInformation {
  return isRecord(value) && typeof value.name === 'string' && isRecord(value.location);
}

function isCallHierarchyItemLike(value: unknown): value is CallHierarchyItem {
  return isRecord(value) && typeof value.name === 'string' && typeof value.uri === 'string';
}

function isIncomingCall(value: unknown): value is CallHierarchyIncomingCall {
  return isRecord(value) && isRecord(value.from);
}

function isOutgoingCall(value: unknown): value is CallHierarchyOutgoingCall {
  return isRecord(value) && isRecord(value.to);
}

function isDiagnostic(value: unknown): value is Diagnostic {
  return isRecord(value) && isRecord(value.range) && typeof value.message === 'string';
}

type HoverResult = {
  contents: string | { kind: string; value: string };
  range?: { start: Position; end: Position };
};

function isHoverResult(value: unknown): value is HoverResult {
  return isRecord(value) && 'contents' in value;
}

function parseChangesRecord(value: unknown): Record<string, TextEdit[]> {
  const out: Record<string, TextEdit[]> = {};
  if (!isRecord(value)) {
    return out;
  }
  for (const [uri, edits] of Object.entries(value)) {
    out[uri] = Array.isArray(edits) ? edits.filter(isTextEdit) : [];
  }
  return out;
}

function parseDocumentChanges(value: unknown): Record<string, TextEdit[]> {
  const changes: Record<string, TextEdit[]> = {};
  if (!Array.isArray(value)) {
    return changes;
  }
  for (const change of value) {
    if (
      isRecord(change) &&
      isRecord(change.textDocument) &&
      typeof change.textDocument.uri === 'string' &&
      Array.isArray(change.edits)
    ) {
      const uri = change.textDocument.uri;
      const edits = change.edits.filter(isTextEdit);
      changes[uri] = [...(changes[uri] ?? []), ...edits];
    }
  }
  return changes;
}

function hasStringTitle(value: unknown): boolean {
  return isRecord(value) && typeof value.title === 'string';
}

export function parseCompletionItems(result: unknown): CompletionItem[] {
  if (Array.isArray(result)) {
    return result.filter(hasStringLabel);
  }
  if (isRecord(result) && Array.isArray(result.items)) {
    return result.items.filter(hasStringLabel);
  }
  return [];
}

function isSignatureHelpResult(result: unknown): result is SignatureHelp {
  return isRecord(result) && Array.isArray(result.signatures);
}

function isCodeActionOrCommand(value: unknown): value is Command | CodeAction {
  return hasStringTitle(value);
}

function isCodeActionResult(result: unknown): result is CodeAction {
  return hasStringTitle(result);
}

function parseInlayHintList(result: unknown): InlayHint[] {
  if (!Array.isArray(result)) {
    return [];
  }
  return result.filter((entry): entry is InlayHint => isRecord(entry) && isRecord(entry.position));
}

function isSemanticTokensResult(result: unknown): result is SemanticTokens {
  return isRecord(result) && Array.isArray(result.data);
}

function parseTypeHierarchyItems(result: unknown): TypeHierarchyItem[] {
  if (!Array.isArray(result)) {
    return [];
  }
  return result.filter(
    (entry): entry is TypeHierarchyItem =>
      isRecord(entry) && typeof entry.name === 'string' && typeof entry.uri === 'string'
  );
}

function getErrorCode(error: unknown): number | undefined {
  return isRecord(error) && typeof error.code === 'number' ? error.code : undefined;
}

export function symbolKindToString(kind: SymbolKind): string {
  const kindMap: Record<SymbolKind, string> = {
    [SymbolKind.File]: 'file',
    [SymbolKind.Module]: 'module',
    [SymbolKind.Namespace]: 'namespace',
    [SymbolKind.Package]: 'package',
    [SymbolKind.Class]: 'class',
    [SymbolKind.Method]: 'method',
    [SymbolKind.Property]: 'property',
    [SymbolKind.Field]: 'field',
    [SymbolKind.Constructor]: 'constructor',
    [SymbolKind.Enum]: 'enum',
    [SymbolKind.Interface]: 'interface',
    [SymbolKind.Function]: 'function',
    [SymbolKind.Variable]: 'variable',
    [SymbolKind.Constant]: 'constant',
    [SymbolKind.String]: 'string',
    [SymbolKind.Number]: 'number',
    [SymbolKind.Boolean]: 'boolean',
    [SymbolKind.Array]: 'array',
    [SymbolKind.Object]: 'object',
    [SymbolKind.Key]: 'key',
    [SymbolKind.Null]: 'null',
    [SymbolKind.EnumMember]: 'enum_member',
    [SymbolKind.Struct]: 'struct',
    [SymbolKind.Event]: 'event',
    [SymbolKind.Operator]: 'operator',
    [SymbolKind.TypeParameter]: 'type_parameter',
  };
  return kindMap[kind] || 'unknown';
}

export function getValidSymbolKinds(): string[] {
  return [
    'file',
    'module',
    'namespace',
    'package',
    'class',
    'method',
    'property',
    'field',
    'constructor',
    'enum',
    'interface',
    'function',
    'variable',
    'constant',
    'string',
    'number',
    'boolean',
    'array',
    'object',
    'key',
    'null',
    'enum_member',
    'struct',
    'event',
    'operator',
    'type_parameter',
  ];
}

export function stringToSymbolKind(kindStr: string): SymbolKind | null {
  const kindMap: Record<string, SymbolKind> = {
    file: SymbolKind.File,
    module: SymbolKind.Module,
    namespace: SymbolKind.Namespace,
    package: SymbolKind.Package,
    class: SymbolKind.Class,
    method: SymbolKind.Method,
    property: SymbolKind.Property,
    field: SymbolKind.Field,
    constructor: SymbolKind.Constructor,
    enum: SymbolKind.Enum,
    interface: SymbolKind.Interface,
    function: SymbolKind.Function,
    variable: SymbolKind.Variable,
    constant: SymbolKind.Constant,
    string: SymbolKind.String,
    number: SymbolKind.Number,
    boolean: SymbolKind.Boolean,
    array: SymbolKind.Array,
    object: SymbolKind.Object,
    key: SymbolKind.Key,
    null: SymbolKind.Null,
    enum_member: SymbolKind.EnumMember,
    struct: SymbolKind.Struct,
    event: SymbolKind.Event,
    operator: SymbolKind.Operator,
    type_parameter: SymbolKind.TypeParameter,
  };
  return kindMap[kindStr.toLowerCase()] || null;
}

export function flattenDocumentSymbols(symbols: DocumentSymbol[]): DocumentSymbol[] {
  const flattened: DocumentSymbol[] = [];
  for (const symbol of symbols) {
    flattened.push(symbol);
    if (symbol.children) {
      flattened.push(...flattenDocumentSymbols(symbol.children));
    }
  }
  return flattened;
}

export function isDocumentSymbolArray(symbols: unknown): symbols is DocumentSymbol[] {
  if (!Array.isArray(symbols)) return false;
  if (symbols.length === 0) return true;
  const firstSymbol = symbols[0];
  if (!isRecord(firstSymbol)) return false;
  return 'range' in firstSymbol && 'selectionRange' in firstSymbol;
}

export function findSymbolPositionInFile(filePath: string, symbol: SymbolInformation): Position {
  try {
    const fileContent = readFileSync(filePath, 'utf-8');
    const lines = fileContent.split('\n');

    const range = symbol.location.range;
    const startLine = range.start.line;
    const endLine = range.end.line;

    logger.debug(
      `[DEBUG findSymbolPositionInFile] Searching for "${symbol.name}" in lines ${startLine}-${endLine}\n`
    );

    for (let lineNum = startLine; lineNum <= endLine && lineNum < lines.length; lineNum++) {
      const line = lines[lineNum];
      if (!line) continue;

      let searchStart = 0;
      if (lineNum === startLine) {
        searchStart = range.start.character;
      }

      let searchEnd = line.length;
      if (lineNum === endLine) {
        searchEnd = range.end.character;
      }

      const searchText = line.substring(searchStart, searchEnd);
      const symbolIndex = searchText.indexOf(symbol.name);

      if (symbolIndex !== -1) {
        const actualCharacter = searchStart + symbolIndex;
        logger.debug(
          `[DEBUG findSymbolPositionInFile] Found "${symbol.name}" at line ${lineNum}, character ${actualCharacter}\n`
        );
        return { line: lineNum, character: actualCharacter };
      }
    }

    logger.debug(
      `[DEBUG findSymbolPositionInFile] Symbol "${symbol.name}" not found in range, using range start\n`
    );
    return range.start;
  } catch (error) {
    logger.debug(
      `[DEBUG findSymbolPositionInFile] Error reading file: ${error}, using range start\n`
    );
    return symbol.location.range.start;
  }
}

export async function findDefinition(
  serverState: ServerState,
  filePath: string,
  position: Position
): Promise<Location[]> {
  logger.debug(
    `[DEBUG findDefinition] Requesting definition for ${filePath} at ${position.line}:${position.character}\n`
  );

  const wasJustOpened = await serverState.documentManager.ensureOpen(filePath);
  if (wasJustOpened) {
    logger.debug(
      '[DEBUG findDefinition] File was just opened, waiting for server to index project...\n'
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  logger.debug('[DEBUG findDefinition] Sending textDocument/definition request\n');
  const method = 'textDocument/definition';
  const timeout = await prepareOp(serverState, method);
  const result = await serverState.transport.sendRequest(
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
    },
    timeout
  );

  logger.debug(
    `[DEBUG findDefinition] Result type: ${typeof result}, isArray: ${Array.isArray(result)}\n`
  );

  if (Array.isArray(result)) {
    logger.debug(`[DEBUG findDefinition] Array result with ${result.length} locations\n`);
    if (result.length > 0) {
      logger.debug(
        `[DEBUG findDefinition] First location: ${JSON.stringify(result[0], null, 2)}\n`
      );
    }
    return result.filter(isLocation).map((loc) => ({
      uri: loc.uri,
      range: loc.range,
    }));
  }
  if (isLocation(result)) {
    logger.debug(
      `[DEBUG findDefinition] Single location result: ${JSON.stringify(result, null, 2)}\n`
    );
    return [{ uri: result.uri, range: result.range }];
  }

  logger.debug('[DEBUG findDefinition] No definition found or unexpected result format\n');
  return [];
}

export async function findReferences(
  serverState: ServerState,
  filePath: string,
  position: Position,
  includeDeclaration = true
): Promise<Location[]> {
  logger.debug(
    `[DEBUG] findReferences for ${filePath} at ${position.line}:${position.character}, includeDeclaration: ${includeDeclaration}\n`
  );

  const wasJustOpened = await serverState.documentManager.ensureOpen(filePath);
  if (wasJustOpened) {
    logger.debug(
      '[DEBUG findReferences] File was just opened, waiting for server to index project...\n'
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const method = 'textDocument/references';
  const timeout = await prepareOp(serverState, method);
  const result = await serverState.transport.sendRequest(
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
      context: { includeDeclaration },
    },
    timeout
  );

  logger.debug(
    `[DEBUG] findReferences result type: ${typeof result}, isArray: ${Array.isArray(result)}, length: ${Array.isArray(result) ? result.length : 'N/A'}\n`
  );

  if (result && Array.isArray(result) && result.length > 0) {
    logger.debug(`[DEBUG] First reference: ${JSON.stringify(result[0], null, 2)}\n`);
  } else if (result === null || result === undefined) {
    logger.debug('[DEBUG] findReferences returned null/undefined\n');
  } else {
    logger.debug(`[DEBUG] findReferences returned unexpected result: ${JSON.stringify(result)}\n`);
  }

  if (Array.isArray(result)) {
    return result.map((loc: LSPLocation) => ({
      uri: loc.uri,
      range: loc.range,
    }));
  }

  return [];
}

export async function renameSymbol(
  serverState: ServerState,
  filePath: string,
  position: Position,
  newName: string
): Promise<{
  changes?: Record<string, Array<{ range: { start: Position; end: Position }; newText: string }>>;
}> {
  logger.debug(
    `[DEBUG renameSymbol] Requesting rename for ${filePath} at ${position.line}:${position.character} to "${newName}"\n`
  );

  logger.debug('[DEBUG renameSymbol] Sending textDocument/rename request\n');
  const method = 'textDocument/rename';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await serverState.transport.sendRequest(
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
      newName,
    },
    timeout
  );

  logger.debug(
    `[DEBUG renameSymbol] Result type: ${typeof result}, hasChanges: ${result && typeof result === 'object' && 'changes' in result}, hasDocumentChanges: ${result && typeof result === 'object' && 'documentChanges' in result}\n`
  );

  if (isRecord(result)) {
    if (result.changes !== undefined) {
      return { changes: parseChangesRecord(result.changes) };
    }
    if (result.documentChanges !== undefined && Array.isArray(result.documentChanges)) {
      return { changes: parseDocumentChanges(result.documentChanges) };
    }
  }

  logger.debug('[DEBUG renameSymbol] No rename changes available\n');
  return {};
}

export async function getDocumentSymbols(
  serverState: ServerState,
  filePath: string
): Promise<DocumentSymbol[] | SymbolInformation[]> {
  logger.debug(`[DEBUG] Requesting documentSymbol for: ${filePath}\n`);

  const method = 'textDocument/documentSymbol';
  const timeout = await prepareOp(serverState, method, filePath);

  const result = await serverState.transport.sendRequest(
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
    },
    timeout
  );

  logger.debug(
    `[DEBUG] documentSymbol result type: ${typeof result}, isArray: ${Array.isArray(result)}, length: ${Array.isArray(result) ? result.length : 'N/A'}\n`
  );

  if (result && Array.isArray(result) && result.length > 0) {
    logger.debug(`[DEBUG] First symbol: ${JSON.stringify(result[0], null, 2)}\n`);
  } else if (result === null || result === undefined) {
    logger.debug('[DEBUG] documentSymbol returned null/undefined\n');
  } else {
    logger.debug(`[DEBUG] documentSymbol returned unexpected result: ${JSON.stringify(result)}\n`);
  }

  if (isDocumentSymbolArray(result)) {
    return result;
  }
  if (Array.isArray(result)) {
    return result.filter(isSymbolInformationLike);
  }

  return [];
}

export async function findSymbolsByName(
  serverState: ServerState,
  filePath: string,
  symbolName: string,
  symbolKind?: string
): Promise<{ matches: SymbolMatch[]; warning?: string }> {
  logger.debug(
    `[DEBUG findSymbolsByName] Searching for symbol "${symbolName}" with kind "${symbolKind || 'any'}" in ${filePath}\n`
  );

  let validationWarning: string | undefined;
  let effectiveSymbolKind = symbolKind;
  if (symbolKind && stringToSymbolKind(symbolKind) === null) {
    const validKinds = getValidSymbolKinds();
    validationWarning = `⚠️ Invalid symbol kind "${symbolKind}". Valid kinds are: ${validKinds.join(', ')}. Searching all symbol types instead.`;
    effectiveSymbolKind = undefined;
  }

  const symbols = await getDocumentSymbols(serverState, filePath);
  const matches: SymbolMatch[] = [];

  logger.debug(`[DEBUG findSymbolsByName] Got ${symbols.length} symbols from documentSymbols\n`);

  if (isDocumentSymbolArray(symbols)) {
    logger.debug('[DEBUG findSymbolsByName] Processing DocumentSymbol[] (hierarchical format)\n');
    const flatSymbols = flattenDocumentSymbols(symbols);
    logger.debug(`[DEBUG findSymbolsByName] Flattened to ${flatSymbols.length} symbols\n`);

    for (const symbol of flatSymbols) {
      const nameMatches = symbol.name === symbolName || symbol.name.includes(symbolName);
      const kindMatches =
        !effectiveSymbolKind ||
        symbolKindToString(symbol.kind) === effectiveSymbolKind.toLowerCase();

      logger.debug(
        `[DEBUG findSymbolsByName] Checking DocumentSymbol: ${symbol.name} (${symbolKindToString(symbol.kind)}) - nameMatch: ${nameMatches}, kindMatch: ${kindMatches}\n`
      );

      if (nameMatches && kindMatches) {
        logger.debug(
          `[DEBUG findSymbolsByName] DocumentSymbol match: ${symbol.name} (kind=${symbol.kind}) using selectionRange ${symbol.selectionRange.start.line}:${symbol.selectionRange.start.character}\n`
        );
        matches.push({
          name: symbol.name,
          kind: symbol.kind,
          position: symbol.selectionRange.start,
          range: symbol.range,
          detail: symbol.detail,
        });
      }
    }
  } else {
    logger.debug('[DEBUG findSymbolsByName] Processing SymbolInformation[] (flat format)\n');
    for (const symbol of symbols) {
      const nameMatches = symbol.name === symbolName || symbol.name.includes(symbolName);
      const kindMatches =
        !effectiveSymbolKind ||
        symbolKindToString(symbol.kind) === effectiveSymbolKind.toLowerCase();

      logger.debug(
        `[DEBUG findSymbolsByName] Checking SymbolInformation: ${symbol.name} (${symbolKindToString(symbol.kind)}) - nameMatch: ${nameMatches}, kindMatch: ${kindMatches}\n`
      );

      if (nameMatches && kindMatches) {
        logger.debug(
          `[DEBUG findSymbolsByName] SymbolInformation match: ${symbol.name} (kind=${symbol.kind}) at ${symbol.location.range.start.line}:${symbol.location.range.start.character} to ${symbol.location.range.end.line}:${symbol.location.range.end.character}\n`
        );
        const position = findSymbolPositionInFile(filePath, symbol);
        logger.debug(
          `[DEBUG findSymbolsByName] Found symbol position in file: ${position.line}:${position.character}\n`
        );
        matches.push({
          name: symbol.name,
          kind: symbol.kind,
          position: position,
          range: symbol.location.range,
          detail: undefined,
        });
      }
    }
  }

  logger.debug(`[DEBUG findSymbolsByName] Found ${matches.length} matching symbols\n`);

  let fallbackWarning: string | undefined;
  if (effectiveSymbolKind && matches.length === 0) {
    logger.debug(
      `[DEBUG findSymbolsByName] No matches found for kind "${effectiveSymbolKind}", trying fallback search for all kinds\n`
    );

    const fallbackMatches: SymbolMatch[] = [];

    if (isDocumentSymbolArray(symbols)) {
      const flatSymbols = flattenDocumentSymbols(symbols);
      for (const symbol of flatSymbols) {
        const nameMatches = symbol.name === symbolName || symbol.name.includes(symbolName);
        if (nameMatches) {
          fallbackMatches.push({
            name: symbol.name,
            kind: symbol.kind,
            position: symbol.selectionRange.start,
            range: symbol.range,
            detail: symbol.detail,
          });
        }
      }
    } else {
      for (const symbol of symbols) {
        const nameMatches = symbol.name === symbolName || symbol.name.includes(symbolName);
        if (nameMatches) {
          const position = findSymbolPositionInFile(filePath, symbol);
          fallbackMatches.push({
            name: symbol.name,
            kind: symbol.kind,
            position: position,
            range: symbol.location.range,
            detail: undefined,
          });
        }
      }
    }

    if (fallbackMatches.length > 0) {
      const foundKinds = [...new Set(fallbackMatches.map((m) => symbolKindToString(m.kind)))];
      fallbackWarning = `⚠️ No symbols found with kind "${effectiveSymbolKind}". Found ${fallbackMatches.length} symbol(s) with name "${symbolName}" of other kinds: ${foundKinds.join(', ')}.`;
      matches.push(...fallbackMatches);
      logger.debug(
        `[DEBUG findSymbolsByName] Fallback search found ${fallbackMatches.length} additional matches\n`
      );
    }
  }

  const combinedWarning = [validationWarning, fallbackWarning].filter(Boolean).join(' ');
  return { matches, warning: combinedWarning || undefined };
}

export async function getDiagnostics(
  serverState: ServerState,
  filePath: string
): Promise<Diagnostic[]> {
  logger.debug(`[DEBUG getDiagnostics] Requesting diagnostics for ${filePath}\n`);

  await serverState.initializationPromise;
  await serverState.documentManager.ensureOpen(filePath);

  const fileUri = pathToUri(filePath);
  const cachedDiagnostics = serverState.diagnosticsCache.get(fileUri);

  if (cachedDiagnostics !== undefined) {
    logger.debug(
      `[DEBUG getDiagnostics] Returning ${cachedDiagnostics.length} cached diagnostics from publishDiagnostics\n`
    );
    return cachedDiagnostics;
  }

  logger.debug(
    '[DEBUG getDiagnostics] No cached diagnostics, trying textDocument/diagnostic request\n'
  );

  try {
    const result = await serverState.transport.sendRequest('textDocument/diagnostic', {
      textDocument: { uri: fileUri },
    });

    logger.debug(
      `[DEBUG getDiagnostics] Result type: ${typeof result}, has kind: ${result && typeof result === 'object' && 'kind' in result}\n`
    );

    if (isRecord(result) && typeof result.kind === 'string') {
      if (result.kind === 'full' && Array.isArray(result.items)) {
        logger.debug(
          `[DEBUG getDiagnostics] Full report with ${result.items.length} diagnostics\n`
        );
        return result.items.filter(isDiagnostic);
      }
      if (result.kind === 'unchanged') {
        logger.debug('[DEBUG getDiagnostics] Unchanged report (no new diagnostics)\n');
        return [];
      }
    }

    logger.debug('[DEBUG getDiagnostics] Unexpected response format, returning empty array\n');
    return [];
  } catch (error) {
    logger.debug(
      `[DEBUG getDiagnostics] textDocument/diagnostic not supported or failed: ${error}. Waiting for publishDiagnostics...\n`
    );

    await serverState.diagnosticsCache.waitForIdle(fileUri, {
      maxWaitTime: 5000,
      idleTime: 300,
    });

    const diagnosticsAfterWait = serverState.diagnosticsCache.get(fileUri);
    if (diagnosticsAfterWait !== undefined) {
      logger.debug(
        `[DEBUG getDiagnostics] Returning ${diagnosticsAfterWait.length} diagnostics after waiting for idle state\n`
      );
      return diagnosticsAfterWait;
    }

    logger.debug(
      '[DEBUG getDiagnostics] No diagnostics yet, triggering publishDiagnostics with no-op change\n'
    );

    try {
      const fileContent = readFileSync(filePath, 'utf-8');
      serverState.documentManager.sendChange(filePath, `${fileContent} `);
      serverState.documentManager.sendChange(filePath, fileContent);

      await serverState.diagnosticsCache.waitForIdle(fileUri, {
        maxWaitTime: 3000,
        idleTime: 300,
      });

      const diagnosticsAfterTrigger = serverState.diagnosticsCache.get(fileUri);
      if (diagnosticsAfterTrigger !== undefined) {
        logger.debug(
          `[DEBUG getDiagnostics] Returning ${diagnosticsAfterTrigger.length} diagnostics after triggering publishDiagnostics\n`
        );
        return diagnosticsAfterTrigger;
      }
    } catch (triggerError) {
      logger.debug(
        `[DEBUG getDiagnostics] Failed to trigger publishDiagnostics: ${triggerError}\n`
      );
    }

    return [];
  }
}

export async function hover(
  serverState: ServerState,
  filePath: string,
  position: Position
): Promise<{
  contents: string | { kind: string; value: string };
  range?: { start: Position; end: Position };
} | null> {
  logger.debug(
    `[DEBUG hover] Requesting hover for ${filePath} at ${position.line}:${position.character}\n`
  );

  const method = 'textDocument/hover';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await sendRequestWithRetry(
    serverState,
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
    },
    timeout
  );

  if (isHoverResult(result)) {
    return result;
  }

  return null;
}

export async function workspaceSymbol(
  serverState: ServerState,
  query: string
): Promise<SymbolInformation[]> {
  logger.debug(`[DEBUG workspaceSymbol] Searching for "${query}"\n`);

  const method = 'workspace/symbol';
  const timeout = await prepareOp(serverState, method);
  const result = await serverState.transport.sendRequest(method, { query }, timeout);

  if (Array.isArray(result)) {
    return result.filter(isSymbolInformationLike);
  }

  return [];
}

export async function findImplementation(
  serverState: ServerState,
  filePath: string,
  position: Position
): Promise<Location[]> {
  logger.debug(
    `[DEBUG findImplementation] Requesting implementation for ${filePath} at ${position.line}:${position.character}\n`
  );

  const method = 'textDocument/implementation';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await serverState.transport.sendRequest(
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
    },
    timeout
  );

  if (Array.isArray(result)) {
    return result.filter(isLocation).map((loc) => ({
      uri: loc.uri,
      range: loc.range,
    }));
  }
  if (isLocation(result)) {
    return [{ uri: result.uri, range: result.range }];
  }

  return [];
}

export async function prepareCallHierarchy(
  serverState: ServerState,
  filePath: string,
  position: Position
): Promise<CallHierarchyItem[]> {
  logger.debug(
    `[DEBUG prepareCallHierarchy] Requesting call hierarchy for ${filePath} at ${position.line}:${position.character}\n`
  );

  const method = 'textDocument/prepareCallHierarchy';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await serverState.transport.sendRequest(
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
    },
    timeout
  );

  if (Array.isArray(result)) {
    return result.filter(isCallHierarchyItemLike);
  }

  return [];
}

export async function incomingCalls(
  serverState: ServerState,
  item: CallHierarchyItem
): Promise<CallHierarchyIncomingCall[]> {
  logger.debug(`[DEBUG incomingCalls] Requesting incoming calls for ${item.name}\n`);

  const method = 'callHierarchy/incomingCalls';
  const timeout = await prepareOp(serverState, method);
  const result = await serverState.transport.sendRequest(method, { item }, timeout);

  if (Array.isArray(result)) {
    return result.filter(isIncomingCall);
  }

  return [];
}

export async function outgoingCalls(
  serverState: ServerState,
  item: CallHierarchyItem
): Promise<CallHierarchyOutgoingCall[]> {
  logger.debug(`[DEBUG outgoingCalls] Requesting outgoing calls for ${item.name}\n`);

  const method = 'callHierarchy/outgoingCalls';
  const timeout = await prepareOp(serverState, method);
  const result = await serverState.transport.sendRequest(method, { item }, timeout);

  if (Array.isArray(result)) {
    return result.filter(isOutgoingCall);
  }

  return [];
}

export async function sendRequestWithRetry(
  serverState: ServerState,
  method: string,
  params: unknown,
  timeout: number
): Promise<unknown> {
  try {
    return await serverState.transport.sendRequest(method, params, timeout);
  } catch (error) {
    const code = getErrorCode(error);
    const message = error instanceof Error ? error.message.toLowerCase() : '';
    const contentModified = code === -32801 || message.includes('content modified');
    if (!contentModified) {
      throw error;
    }
    logger.debug(
      `[DEBUG sendRequestWithRetry] Retrying ${method} after content-modified cancellation\n`
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    return serverState.transport.sendRequest(method, params, timeout);
  }
}

export async function getCompletions(
  serverState: ServerState,
  filePath: string,
  position: Position
): Promise<CompletionItem[]> {
  logger.debug(
    `[DEBUG getCompletions] Requesting completions for ${filePath} at ${position.line}:${position.character}\n`
  );

  const method = 'textDocument/completion';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await sendRequestWithRetry(
    serverState,
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
    },
    timeout
  );

  return parseCompletionItems(result);
}

export async function getSignatureHelp(
  serverState: ServerState,
  filePath: string,
  position: Position
): Promise<SignatureHelp | null> {
  logger.debug(
    `[DEBUG getSignatureHelp] Requesting signature help for ${filePath} at ${position.line}:${position.character}\n`
  );

  const method = 'textDocument/signatureHelp';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await sendRequestWithRetry(
    serverState,
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
    },
    timeout
  );

  if (isSignatureHelpResult(result)) {
    return result;
  }
  return null;
}

export async function getCodeActions(
  serverState: ServerState,
  filePath: string,
  range: Range
): Promise<Array<Command | CodeAction>> {
  logger.debug(
    `[DEBUG getCodeActions] Requesting code actions for ${filePath} at ${range.start.line}:${range.start.character}\n`
  );

  const uri = pathToUri(filePath);

  const allDiagnostics = await getDiagnostics(serverState, filePath);
  const diagnostics = allDiagnostics.filter((diagnostic) => {
    const { start, end } = diagnostic.range;
    return (
      start.line <= range.end.line &&
      end.line >= range.start.line &&
      (end.line > range.start.line || end.character >= range.start.character) &&
      (start.line < range.end.line || start.character <= range.end.character)
    );
  });

  const method = 'textDocument/codeAction';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await sendRequestWithRetry(
    serverState,
    method,
    {
      textDocument: { uri },
      range,
      context: { diagnostics },
    },
    timeout
  );

  if (Array.isArray(result)) {
    return result.filter(isCodeActionOrCommand);
  }
  return [];
}

export async function resolveCodeAction(
  serverState: ServerState,
  action: CodeAction
): Promise<CodeAction> {
  logger.debug(`[DEBUG resolveCodeAction] Resolving code action "${action.title}"\n`);

  const method = 'codeAction/resolve';
  const timeout = await prepareOp(serverState, method);
  const result = await sendRequestWithRetry(serverState, method, action, timeout);

  if (isCodeActionResult(result)) {
    return result;
  }
  return action;
}

export async function executeCommand(
  serverState: ServerState,
  command: string,
  args?: unknown[]
): Promise<unknown> {
  logger.debug(`[DEBUG executeCommand] Executing "${command}"\n`);

  if (serverState.adapter?.isCommandAllowed) {
    if (!serverState.adapter.isCommandAllowed(command)) {
      throw new Error(`Command "${command}" is not allowed for this server`);
    }
  }

  const method = 'workspace/executeCommand';
  const timeout = await prepareOp(serverState, method);
  return serverState.transport.sendRequest(method, { command, arguments: args }, timeout);
}

export async function getInlayHints(
  serverState: ServerState,
  filePath: string,
  range: Range
): Promise<InlayHint[]> {
  logger.debug(`[DEBUG getInlayHints] Requesting inlay hints for ${filePath}\n`);

  const method = 'textDocument/inlayHint';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await sendRequestWithRetry(
    serverState,
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      range,
    },
    timeout
  );

  if (Array.isArray(result)) {
    return parseInlayHintList(result);
  }
  return [];
}

export async function getSemanticTokens(
  serverState: ServerState,
  filePath: string,
  range?: Range
): Promise<SemanticTokens | null> {
  logger.debug(
    `[DEBUG getSemanticTokens] Requesting semantic tokens for ${filePath}${range ? ' (range)' : ' (full)'}\n`
  );

  const method = range ? 'textDocument/semanticTokens/range' : 'textDocument/semanticTokens/full';
  const timeout = await prepareOp(serverState, method, filePath);
  const params: Record<string, unknown> = { textDocument: { uri: pathToUri(filePath) } };
  if (range) {
    params.range = range;
  }
  const result = await sendRequestWithRetry(serverState, method, params, timeout);

  if (isSemanticTokensResult(result)) {
    return result;
  }
  return null;
}

export function decodeSemanticTokens(
  data: number[],
  legend: SemanticTokensLegend
): DecodedSemanticToken[] {
  const tokens: DecodedSemanticToken[] = [];
  let line = 0;
  let character = 0;

  for (let i = 0; i + 4 < data.length; i += 5) {
    const deltaLine = data[i] ?? 0;
    const deltaStart = data[i + 1] ?? 0;
    const length = data[i + 2] ?? 0;
    const typeIndex = data[i + 3] ?? 0;
    const modifierBitset = data[i + 4] ?? 0;

    line += deltaLine;
    character = deltaLine === 0 ? character + deltaStart : deltaStart;

    const modifiers: string[] = [];
    for (let bit = 0; bit < legend.tokenModifiers.length; bit++) {
      if ((modifierBitset & (1 << bit)) !== 0) {
        const modifier = legend.tokenModifiers[bit];
        if (modifier) {
          modifiers.push(modifier);
        }
      }
    }

    tokens.push({
      line,
      character,
      length,
      type: legend.tokenTypes[typeIndex] ?? `unknown(${typeIndex})`,
      modifiers,
    });
  }

  return tokens;
}

export async function prepareTypeHierarchy(
  serverState: ServerState,
  filePath: string,
  position: Position
): Promise<TypeHierarchyItem[]> {
  logger.debug(
    `[DEBUG prepareTypeHierarchy] Requesting type hierarchy for ${filePath} at ${position.line}:${position.character}\n`
  );

  const method = 'textDocument/prepareTypeHierarchy';
  const timeout = await prepareOp(serverState, method, filePath);
  const result = await sendRequestWithRetry(
    serverState,
    method,
    {
      textDocument: { uri: pathToUri(filePath) },
      position,
    },
    timeout
  );

  if (Array.isArray(result)) {
    return parseTypeHierarchyItems(result);
  }
  return [];
}

export async function typeHierarchySupertypes(
  serverState: ServerState,
  item: TypeHierarchyItem
): Promise<TypeHierarchyItem[]> {
  const method = 'typeHierarchy/supertypes';
  const timeout = await prepareOp(serverState, method);
  const result = await sendRequestWithRetry(serverState, method, { item }, timeout);

  if (Array.isArray(result)) {
    return parseTypeHierarchyItems(result);
  }
  return [];
}

export async function typeHierarchySubtypes(
  serverState: ServerState,
  item: TypeHierarchyItem
): Promise<TypeHierarchyItem[]> {
  const method = 'typeHierarchy/subtypes';
  const timeout = await prepareOp(serverState, method);
  const result = await sendRequestWithRetry(serverState, method, { item }, timeout);

  if (Array.isArray(result)) {
    return parseTypeHierarchyItems(result);
  }
  return [];
}
