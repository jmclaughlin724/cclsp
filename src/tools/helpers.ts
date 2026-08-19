import { resolve } from 'node:path';

import type { Location } from '../lsp/types.js';
import { isRecord, uriToPath } from '../utils.js';
import type { ToolClient, ToolResult } from './registry.js';

export function resolvePath(filePath: string): string {
  return resolve(filePath);
}

export function formatLocations(locations: Location[]): string {
  return locations
    .map((loc) => {
      const filePath = uriToPath(loc.uri);
      const { start } = loc.range;
      return `${filePath}:${start.line + 1}:${start.character + 1}`;
    })
    .join('\n');
}

export function textResult(text: string): ToolResult {
  return {
    content: [{ type: 'text', text }],
  };
}

export function withWarning(warning: string | undefined, text: string): string {
  return warning ? `${warning}\n\n${text}` : text;
}

/**
 * Capability gate for feature tools: returns the degradation message when the
 * file's server lacks the capability, or null when it is supported.
 */
export async function requireCapability(
  client: ToolClient,
  absolutePath: string,
  provider: string,
  feature: string
): Promise<ToolResult | null> {
  if (await client.serverSupportsCapability(absolutePath, provider)) {
    return null;
  }
  const server = await client.describeServerForFile(absolutePath);
  return textResult(`${server} does not support ${feature} (missing ${provider}).`);
}

export function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') {
    throw new Error(`Invalid arguments: "${key}" must be a string`);
  }
  return value;
}

export function requireNumber(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid arguments: "${key}" must be a number`);
  }
  return value;
}

export function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' ? value : undefined;
}

export function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === 'boolean' ? value : undefined;
}

export interface LineRangeArgs {
  file_path: string;
  start_line?: number;
  end_line?: number;
  limit?: number;
}

export function parseLineRangeArgs(args: unknown): LineRangeArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  const start_line = optionalNumber(args, 'start_line');
  const end_line = optionalNumber(args, 'end_line');
  const limit = optionalNumber(args, 'limit');
  return {
    file_path: requireString(args, 'file_path'),
    ...(start_line !== undefined ? { start_line } : {}),
    ...(end_line !== undefined ? { end_line } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

export function optionalStringArray(
  args: Record<string, unknown>,
  key: string
): string[] | undefined {
  const value = args[key];
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? value
    : undefined;
}

export function parseToolArgs(
  args: unknown,
  parser: (record: Record<string, unknown>) => void
): Record<string, unknown> {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  parser(args);
  return args;
}
