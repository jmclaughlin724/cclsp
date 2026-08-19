import { isRecord } from '../utils.js';
import { optionalNumber, requireCapability, requireNumber, requireString } from './helpers.js';
import { resolvePath, textResult } from './helpers.js';
import type { ToolDefinition } from './registry.js';

interface CompletionsArgs {
  file_path: string;
  line: number;
  character: number;
  limit?: number;
}

function parseCompletionsArgs(args: unknown): CompletionsArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  const limit = optionalNumber(args, 'limit');
  return {
    file_path: requireString(args, 'file_path'),
    line: requireNumber(args, 'line'),
    character: requireNumber(args, 'character'),
    ...(limit !== undefined ? { limit } : {}),
  };
}

const COMPLETION_ITEM_KINDS: Record<number, string> = {
  1: 'text',
  2: 'method',
  3: 'function',
  4: 'constructor',
  5: 'field',
  6: 'variable',
  7: 'class',
  8: 'interface',
  9: 'module',
  10: 'property',
  11: 'unit',
  12: 'value',
  13: 'enum',
  14: 'keyword',
  15: 'snippet',
  16: 'color',
  17: 'file',
  18: 'reference',
  19: 'folder',
  20: 'enumMember',
  21: 'constant',
  22: 'struct',
  23: 'event',
  24: 'operator',
  25: 'typeParameter',
};

export const getCompletionsTool: ToolDefinition = {
  name: 'get_completions',
  description: 'Get code completion suggestions at a specific position in a file.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'The path to the file' },
      line: { type: 'number', description: 'The line number (1-indexed)' },
      character: { type: 'number', description: 'The character position in the line (1-indexed)' },
      limit: { type: 'number', description: 'Maximum completions to return (default 20)' },
    },
    required: ['file_path', 'line', 'character'],
  },
  handler: async (args, client) => {
    const { file_path, line, character, limit } = parseCompletionsArgs(args);
    const absolutePath = resolvePath(file_path);

    try {
      const unsupported = await requireCapability(
        client,
        absolutePath,
        'completionProvider',
        'completion'
      );
      if (unsupported) {
        return unsupported;
      }

      const items = await client.getCompletions(absolutePath, {
        line: line - 1,
        character: character - 1,
      });

      if (items.length === 0) {
        return textResult(`No completions available at ${file_path}:${line}:${character}`);
      }

      const max = limit ?? 20;
      const shown = items.slice(0, max);
      const lines = shown.map((item, index) => {
        const kind = item.kind
          ? (COMPLETION_ITEM_KINDS[item.kind] ?? `kind:${item.kind}`)
          : 'unknown';
        const detail = item.detail ? ` — ${item.detail}` : '';
        return `${index + 1}. ${item.label} [${kind}]${detail}`;
      });
      const remaining =
        items.length > shown.length
          ? `\n… ${items.length - shown.length} more (increase limit to see them)`
          : '';

      return textResult(
        `Completions at ${file_path}:${line}:${character}:\n\n${lines.join('\n')}${remaining}`
      );
    } catch (error) {
      return textResult(
        `Error getting completions: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const completionTools: ToolDefinition[] = [getCompletionsTool];
