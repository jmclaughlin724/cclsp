import { readFileSync } from 'node:fs';

import { parseLineRangeArgs, requireCapability, resolvePath, textResult } from './helpers.js';
import type { ToolDefinition } from './registry.js';

const INLAY_HINT_KINDS: Record<number, string> = {
  1: 'type',
  2: 'parameter',
};

export const getInlayHintsTool: ToolDefinition = {
  name: 'get_inlay_hints',
  description:
    'Get inlay hints (inferred types, parameter names) for a file or line range within it.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'The path to the file' },
      start_line: {
        type: 'number',
        description: 'First line to include (1-indexed); defaults to file start',
      },
      end_line: {
        type: 'number',
        description: 'Last line to include (1-indexed); defaults to file end',
      },
      limit: { type: 'number', description: 'Maximum hints to return (default 100)' },
    },
    required: ['file_path'],
  },
  handler: async (args, client) => {
    const { file_path, start_line: startLine, end_line: endLine, limit } = parseLineRangeArgs(args);
    const absolutePath = resolvePath(file_path);

    try {
      const unsupported = await requireCapability(
        client,
        absolutePath,
        'inlayHintProvider',
        'inlay hints'
      );
      if (unsupported) {
        return unsupported;
      }

      const content = readFileSync(absolutePath, 'utf-8');
      const contentLines = content.split('\n');
      const first = Math.max(0, (startLine ?? 1) - 1);
      const last = Math.min(contentLines.length - 1, (endLine ?? contentLines.length) - 1);

      const hints = await client.getInlayHints(absolutePath, {
        start: { line: first, character: 0 },
        end: { line: last, character: contentLines[last]?.length ?? 0 },
      });

      if (hints.length === 0) {
        return textResult(`No inlay hints in ${file_path} (lines ${first + 1}-${last + 1})`);
      }

      const max = limit ?? 100;
      const shown = hints.slice(0, max);
      const lines = shown.map((hint) => {
        const label = Array.isArray(hint.label)
          ? hint.label.map((part: { value: string }) => part.value).join('')
          : hint.label;
        const kind = hint.kind ? ` [${INLAY_HINT_KINDS[hint.kind] ?? hint.kind}]` : '';
        return `${hint.position.line + 1}:${hint.position.character + 1} ${label}${kind}`;
      });
      const remaining =
        hints.length > shown.length ? `\n… ${hints.length - shown.length} more` : '';

      return textResult(
        `Inlay hints in ${file_path} (lines ${first + 1}-${last + 1}):\n\n${lines.join('\n')}${remaining}`
      );
    } catch (error) {
      return textResult(
        `Error getting inlay hints: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const inlayHintTools: ToolDefinition[] = [getInlayHintsTool];
