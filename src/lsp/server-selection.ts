import { join, normalize, relative, win32 } from 'node:path';

import type { LSPServerConfig } from '../types.js';

export interface SelectedServers {
  primary: LSPServerConfig | null;
  lint: LSPServerConfig[];
}

function toAbsolute(path: string): string {
  const isAbsolutePath = win32.isAbsolute(path);
  return normalize(isAbsolutePath ? path : join(process.cwd(), path));
}

function serverRootAbsolute(server: LSPServerConfig): string {
  const root = server.rootDir ? normalize(server.rootDir) : '.';
  const isAbsolute = win32.isAbsolute(root);
  return normalize(isAbsolute ? root : join(process.cwd(), root));
}

export function serverContainsFile(server: LSPServerConfig, absoluteFilePath: string): boolean {
  return !relative(serverRootAbsolute(server), absoluteFilePath).startsWith('..');
}

export function selectServersForFile(
  servers: LSPServerConfig[],
  filePath: string
): SelectedServers {
  const extension = filePath.split('.').pop();
  if (!extension) {
    return { primary: null, lint: [] };
  }

  const absoluteFilePath = toAbsolute(filePath);

  const primaries = servers.filter(
    (server) => server.extensions.includes(extension) && (server.role ?? 'primary') === 'primary'
  );

  let primary: LSPServerConfig | null = primaries[0] ?? null;
  let longestRootLength = -1;
  for (const server of primaries) {
    if (serverContainsFile(server, absoluteFilePath)) {
      const length = serverRootAbsolute(server).length;
      if (length > longestRootLength) {
        longestRootLength = length;
        primary = server;
      }
    }
  }

  const lint = servers.filter(
    (server) =>
      server.role === 'lint' &&
      server.extensions.includes(extension) &&
      serverContainsFile(server, absoluteFilePath)
  );

  return { primary, lint };
}
