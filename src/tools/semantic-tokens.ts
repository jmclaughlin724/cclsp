import { readFileSync } from 'node:fs';

import { parseLineRangeArgs, requireCapability, resolvePath, textResult } from './helpers.js';
import type { ToolDefinition } from './registry.js';

export const getSemanticTokensTool: ToolDefinition = {
  name: 'get_semantic_tokens',
  description:
    'Get semantic tokens (decoded symbol classifications: types, modifiers) for a file or line range within it.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'The path to the file' },
      start_line: {
        type: 'number',
        description: 'First line to include (1-indexed); whole file when omitted',
      },
      end_line: {
        type: 'number',
        description: 'Last line to include (1-indexed); requires start_line',
      },
      limit: { type: 'number', description: 'Maximum tokens to return (default 100)' },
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
        'semanticTokensProvider',
        'semantic tokens'
      );
      if (unsupported) {
        return unsupported;
      }

      let range;
      if (startLine !== undefined) {
        const contentLines = readFileSync(absolutePath, 'utf-8').split('\n');
        const first = Math.max(0, startLine - 1);
        const last = Math.min(contentLines.length - 1, (endLine ?? contentLines.length) - 1);
        range = {
          start: { line: first, character: 0 },
          end: { line: last, character: contentLines[last]?.length ?? 0 },
        };
      }

      const tokens = await client.getSemanticTokens(absolutePath, range);
      if (!tokens || tokens.length === 0) {
        return textResult(`No semantic tokens for ${file_path}`);
      }

      const max = limit ?? 100;
      const shown = tokens.slice(0, max);
      const lines = shown.map((token) => {
        const modifiers = token.modifiers.length > 0 ? ` [${token.modifiers.join(', ')}]` : '';
        return `${token.line + 1}:${token.character + 1} len:${token.length} ${token.type}${modifiers}`;
      });
      const remaining =
        tokens.length > shown.length ? `\n… ${tokens.length - shown.length} more` : '';

      return textResult(`Semantic tokens for ${file_path}:\n\n${lines.join('\n')}${remaining}`);
    } catch (error) {
      return textResult(
        `Error getting semantic tokens: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const semanticTokenTools: ToolDefinition[] = [getSemanticTokensTool];
