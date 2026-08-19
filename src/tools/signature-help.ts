import { isRecord } from '../utils.js';
import { requireCapability, resolvePath, textResult } from './helpers.js';
import { requireNumber, requireString } from './helpers.js';
import type { ToolDefinition } from './registry.js';

interface SignatureHelpArgs {
  file_path: string;
  line: number;
  character: number;
}

function parseSignatureHelpArgs(args: unknown): SignatureHelpArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  return {
    file_path: requireString(args, 'file_path'),
    line: requireNumber(args, 'line'),
    character: requireNumber(args, 'character'),
  };
}

export const getSignatureHelpTool: ToolDefinition = {
  name: 'get_signature_help',
  description: 'Get function signature help (parameters, overloads) at a specific position.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'The path to the file' },
      line: { type: 'number', description: 'The line number (1-indexed)' },
      character: { type: 'number', description: 'The character position in the line (1-indexed)' },
    },
    required: ['file_path', 'line', 'character'],
  },
  handler: async (args, client) => {
    const { file_path, line, character } = parseSignatureHelpArgs(args);
    const absolutePath = resolvePath(file_path);

    try {
      const unsupported = await requireCapability(
        client,
        absolutePath,
        'signatureHelpProvider',
        'signature help'
      );
      if (unsupported) {
        return unsupported;
      }

      const result = await client.getSignatureHelp(absolutePath, {
        line: line - 1,
        character: character - 1,
      });

      if (!result || result.signatures.length === 0) {
        return textResult(`No signature help available at ${file_path}:${line}:${character}`);
      }

      const activeIndex = Math.min(result.activeSignature ?? 0, result.signatures.length - 1);
      const lines = result.signatures.map((signature, index) => {
        const marker = index === activeIndex ? '→ ' : '  ';
        return `${marker}${signature.label}`;
      });

      const active = result.signatures[activeIndex];
      const activeParameter = active?.activeParameter ?? result.activeParameter;
      let parameterNote = '';
      if (active && activeParameter !== undefined && active.parameters?.[activeParameter]) {
        const parameter = active.parameters[activeParameter];
        const label = Array.isArray(parameter?.label)
          ? active.label.slice(parameter?.label[0], parameter?.label[1])
          : parameter?.label;
        if (label) {
          parameterNote = `\n\nActive parameter: ${label}`;
        }
      }

      return textResult(
        `Signature help at ${file_path}:${line}:${character}:\n\n${lines.join('\n')}${parameterNote}`
      );
    } catch (error) {
      return textResult(
        `Error getting signature help: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const signatureHelpTools: ToolDefinition[] = [getSignatureHelpTool];
