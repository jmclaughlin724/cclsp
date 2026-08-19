import { readFile, readdir, stat } from 'node:fs/promises';
import { constants, access } from 'node:fs/promises';
import { extname, join } from 'node:path';

import ignore from 'ignore';

import type { LanguageServerConfig } from './language-servers.js';
import { logger } from './logger.js';

const DEFAULT_IGNORE_PATTERNS = [
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  'out',
  'target',
  'bin',
  'obj',
  '.next',
  '.nuxt',
  'coverage',
  '.nyc_output',
  'temp',
  'cache',
  '.cache',
  '.vscode',
  '.idea',
  '*.log',
  '.DS_Store',
  'Thumbs.db',
];

export interface FileScanResult {
  extensions: Set<string>;
  recommendedServers: string[];
}

export async function loadGitignore(projectPath: string): Promise<ReturnType<typeof ignore>> {
  const ig = ignore();

  ig.add(DEFAULT_IGNORE_PATTERNS);

  const gitignorePath = join(projectPath, '.gitignore');
  try {
    await access(gitignorePath, constants.F_OK);
    const gitignoreContent = await readFile(gitignorePath, 'utf-8');
    ig.add(gitignoreContent);
  } catch {}

  return ig;
}

export async function scanDirectoryForExtensions(
  dirPath: string,
  maxDepth = 3,
  ignoreFilter?: ReturnType<typeof ignore>,
  debug = false
): Promise<Set<string>> {
  const extensions = new Set<string>();

  async function scanDirectory(
    currentPath: string,
    currentDepth: number,
    relativePath = ''
  ): Promise<void> {
    if (currentDepth > maxDepth) return;

    try {
      const entries = await readdir(currentPath);
      if (debug) {
        logger.debug(
          `Scanning directory ${currentPath} (depth: ${currentDepth}), found ${entries.length} entries: ${entries.join(', ')}\n`
        );
      }

      for (const entry of entries) {
        const fullPath = join(currentPath, entry);
        const entryRelativePath = relativePath ? join(relativePath, entry) : entry;

        const normalizedPath = entryRelativePath.replace(/\\/g, '/');
        if (ignoreFilter?.ignores(normalizedPath)) {
          if (debug) {
            logger.debug(`Skipping ignored entry: ${entryRelativePath}\n`);
          }
          continue;
        }

        try {
          const fileStat = await stat(fullPath);

          if (fileStat.isDirectory()) {
            if (debug) {
              logger.debug(`Recursing into directory: ${entryRelativePath}\n`);
            }
            await scanDirectory(fullPath, currentDepth + 1, entryRelativePath);
          } else if (fileStat.isFile()) {
            const ext = extname(entry).toLowerCase().slice(1);
            if (debug) {
              logger.debug(`Found file: ${entry}, extension: "${ext}"\n`);
            }
            if (ext) {
              extensions.add(ext);
              if (debug) {
                logger.debug(`Added extension: ${ext}\n`);
              }
            }
          }
        } catch (error) {
          logger.error(`Error processing ${fullPath}: ${error}\n`);
        }
      }
    } catch (error) {
      logger.error(`Error reading directory ${currentPath}: ${error}\n`);
      return;
    }
  }

  await scanDirectory(dirPath, 0);
  return extensions;
}

export function getRecommendedLanguageServers(
  extensions: Set<string>,
  languageServers: LanguageServerConfig[]
): string[] {
  const recommended: string[] = [];

  for (const server of languageServers) {
    const hasMatchingExtension = server.extensions.some((ext) => extensions.has(ext));
    if (hasMatchingExtension) {
      recommended.push(server.name);
    }
  }

  return recommended;
}

export async function scanProjectFiles(
  projectPath: string,
  languageServers: LanguageServerConfig[],
  maxDepth = 3,
  debug = false
): Promise<FileScanResult> {
  const ignoreFilter = await loadGitignore(projectPath);
  const extensions = await scanDirectoryForExtensions(projectPath, maxDepth, ignoreFilter, debug);
  const recommendedServers = getRecommendedLanguageServers(extensions, languageServers);

  return {
    extensions,
    recommendedServers,
  };
}
