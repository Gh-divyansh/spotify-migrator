import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Resolves a filename safely inside baseDir, rejecting path separators and traversal.
 */
export function resolveSafeFilePath(baseDir: string, filename: string): string {
  const sanitized = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    throw new Error('Invalid output filename.');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, sanitized);
  if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new Error('Output path escapes allowed directory.');
  }
  return resolvedTarget;
}

export function writeJsonSafely(
  baseDir: string,
  filename: string,
  payload: unknown,
): string {
  const resolvedBase = path.resolve(baseDir);
  mkdirSync(resolvedBase, { recursive: true });
  const targetPath = resolveSafeFilePath(resolvedBase, filename);
  writeFileSync(targetPath, JSON.stringify(payload, null, 2), 'utf8');
  return targetPath;
}
