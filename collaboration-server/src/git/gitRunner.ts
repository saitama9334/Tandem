import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { GitCommandError, GitInputError } from './errors.js';

/**
 * Safe Git command runner.
 *
 * Git is executed directly with an argument array and `shell: false`. User
 * input never becomes part of a shell command, so shell metacharacters cannot
 * be interpreted. The environment is sanitized so ambient `GIT_*` variables
 * cannot redirect Git to another repository or change its configuration.
 */

const execFileAsync = promisify(execFile);

export interface GitRunOptions {
  cwd: string;
  timeoutMs?: number;
  maxBuffer?: number;
  /** Extra environment variables for this command only. Never log them. */
  env?: Record<string, string>;
}

export interface GitRunResult {
  stdout: string;
  stderr: string;
}

function sanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase().startsWith('GIT_')) continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  // Point the global config at the OS null device on POSIX only. Windows Git
  // rejects the `\\.\nul` form returned by os.devNull.
  if (process.platform !== 'win32') {
    env.GIT_CONFIG_GLOBAL = os.devNull;
    env.GIT_CONFIG_SYSTEM = os.devNull;
  }
  env.LC_ALL = 'C';
  return env;
}

export async function runGit(
  args: readonly string[],
  options: GitRunOptions,
): Promise<GitRunResult> {
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.includes('\0')) {
      throw new GitInputError('Invalid Git argument');
    }
  }

  const env = sanitizedEnv();
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new GitInputError('Invalid Git environment variable');
    }
    if (typeof value !== 'string' || value.includes('\0')) {
      throw new GitInputError('Invalid Git environment value');
    }
    env[key] = value;
  }

  try {
    const { stdout, stderr } = await execFileAsync('git', args as string[], {
      cwd: options.cwd,
      env,
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      windowsHide: true,
      // Arguments are passed directly to git; no shell is involved.
      shell: false,
    });
    return { stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const err = error as { code?: number | string; stderr?: string; message?: string };
    const exitCode = typeof err.code === 'number' ? err.code : null;
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : '';
    throw new GitCommandError(
      stderr || err.message || 'Git command failed',
      exitCode,
      stderr,
    );
  }
}
