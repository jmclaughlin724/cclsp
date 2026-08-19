import { uriToPath } from '../utils.js';
import { isRecord } from '../utils.js';
import {
  requireCapability,
  requireNumber,
  requireString,
  resolvePath,
  textResult,
} from './helpers.js';
import type { ToolDefinition } from './registry.js';

type Direction = 'supertypes' | 'subtypes' | 'both';

function isDirection(value: unknown): value is Direction {
  return value === 'supertypes' || value === 'subtypes' || value === 'both';
}

interface TypeHierarchyArgs {
  file_path: string;
  line: number;
  character: number;
  direction: Direction;
}

function parseTypeHierarchyArgs(args: unknown): TypeHierarchyArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  const direction = isDirection(args.direction) ? args.direction : 'both';
  return {
    file_path: requireString(args, 'file_path'),
    line: requireNumber(args, 'line'),
    character: requireNumber(args, 'character'),
    direction,
  };
}

export const getTypeHierarchyTool: ToolDefinition = {
  name: 'get_type_hierarchy',
  description:
    'Get the type hierarchy (supertypes and/or subtypes) for a symbol at a specific position.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'The path to the file' },
      line: { type: 'number', description: 'The line number (1-indexed)' },
      character: { type: 'number', description: 'The character position in the line (1-indexed)' },
      direction: {
        type: 'string',
        enum: ['supertypes', 'subtypes', 'both'],
        description: 'Which direction to resolve (default both)',
      },
    },
    required: ['file_path', 'line', 'character'],
  },
  handler: async (args, client) => {
    const { file_path, line, character, direction } = parseTypeHierarchyArgs(args);
    const absolutePath = resolvePath(file_path);

    try {
      const unsupported = await requireCapability(
        client,
        absolutePath,
        'typeHierarchyProvider',
        'type hierarchy'
      );
      if (unsupported) {
        return unsupported;
      }

      const items = await client.prepareTypeHierarchy(absolutePath, {
        line: line - 1,
        character: character - 1,
      });

      if (items.length === 0) {
        return textResult(`No type hierarchy available at ${file_path}:${line}:${character}`);
      }

      const item = items[0];
      if (!item) {
        return textResult(`No type hierarchy available at ${file_path}:${line}:${character}`);
      }

      const formatItem = (entry: typeof item) =>
        `  ${entry.name} — ${uriToPath(entry.uri)}:${entry.selectionRange.start.line + 1}`;

      const sections: string[] = [
        `Type hierarchy for ${item.name}${item.detail ? ` (${item.detail})` : ''}:`,
      ];

      if (direction === 'supertypes' || direction === 'both') {
        const supertypes = await client.typeHierarchySupertypes(item);
        sections.push(
          supertypes.length > 0
            ? `Supertypes:\n${supertypes.map(formatItem).join('\n')}`
            : 'Supertypes: (none)'
        );
      }

      if (direction === 'subtypes' || direction === 'both') {
        const subtypes = await client.typeHierarchySubtypes(item);
        sections.push(
          subtypes.length > 0
            ? `Subtypes:\n${subtypes.map(formatItem).join('\n')}`
            : 'Subtypes: (none)'
        );
      }

      return textResult(sections.join('\n'));
    } catch (error) {
      return textResult(
        `Error getting type hierarchy: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const typeHierarchyTools: ToolDefinition[] = [getTypeHierarchyTool];
